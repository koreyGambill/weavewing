import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  OFFLINE_SWITCH_REVIEW_MESSAGE,
  offlineSendNeedsSwitchReview,
} from "../components/chat/providerSwitchConsent";
import { composerDraftContentChanged } from "../components/chat/composerSend.logic";
import { readThreadShell } from "./entities";
import { environmentServerConfigsAtom } from "./server";
import { createOfflineOutbox, type OfflineSubmission } from "@weave/client-runtime/state/threads";
import { EnvironmentRpcUnavailableError, isRpcClientError } from "@weave/client-runtime/rpc";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type CommandId,
  type EnvironmentId,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";
import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { waitsForSignInAtom } from "../environments/primary/earlyStart";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { environmentSession, sessionHasScope } from "./session";
import { environmentShell } from "./shell";
import { threadEnvironment } from "./threads";
import { markAnswersSent } from "../components/questions/sentAnswers";
import {
  clearSentTrackedAnswer,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../composerDraftStore";

export const offlineOutbox = createOfflineOutbox();
const isEnvironmentRpcUnavailableError = Schema.is(EnvironmentRpcUnavailableError);
const drafts = new Map<
  CommandId,
  {
    target: ComposerThreadTarget;
    snapshot: ReturnType<ReturnType<typeof useComposerDraftStore.getState>["getComposerDraft"]>;
  }
>();

/**
 * Whether a thread takes a message now or once its machine is connected. The grants of a local
 * machine that has not answered yet are unknown; the server checks them when the waiting message
 * goes out. Once it has answered, only what it granted counts.
 */
export const canSendOrQueueAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    if (get(waitsForSignInAtom(environmentId))) return false;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (sessionHasScope(session, AuthOrchestrationOperateScope)) return true;
    const { generation } = get(environmentShell.stateValueAtom(environmentId));
    if (session._tag !== "Initial" || generation > 0) return false;
    const environment = get(environmentPresentations.presentationsAtom).get(environmentId);
    return (
      environment !== undefined &&
      environment.connection.phase !== "connected" &&
      isDesktopLocalConnectionTarget(environment.entry.target)
    );
  }).pipe(Atom.withLabel(`web-can-send-or-queue:${environmentId}`)),
);

export function enqueueOfflineSubmission(
  submission: OfflineSubmission,
  target: ComposerThreadTarget,
) {
  drafts.set(submission.input.commandId, {
    target,
    snapshot: useComposerDraftStore.getState().getComposerDraft(target),
  });
  if (offlineOutbox.enqueue(submission)) return true;
  drafts.delete(submission.input.commandId);
  return false;
}

const connectionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => ({
    state: AsyncResult.getOrElse(get(environmentCatalog.stateAtom(environmentId)), () => null),
    generation: get(environmentCatalog.sessionGenerationAtom(environmentId)),
    shellStatus: get(environmentShell.statusAtom(environmentId)),
    prepared: Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(environmentId))),
  })),
);

const send = async (submission: OfflineSubmission) => {
  // Queued while the thread was on one provider, a message for a thread that moved to another
  // meanwhile would switch it back unreviewed; the draft stays for the user to send and review.
  const thread = readThreadShell(
    scopeThreadRef(submission.environmentId, submission.input.threadId),
  );
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(submission.environmentId);
  if (
    offlineSendNeedsSwitchReview({
      serverPreviewsSwitches: config?.environment.capabilities.providerSwitchConsent === true,
      threadHasRun: thread?.latestRun != null,
      threadProviderInstanceId: thread?.providerInstanceId,
      queuedProviderInstanceId: submission.input.modelSelection?.instanceId,
    })
  ) {
    return { error: OFFLINE_SWITCH_REVIEW_MESSAGE };
  }
  const result = await threadEnvironment.startTurn.run(appAtomRegistry, {
    environmentId: submission.environmentId,
    input: { ...submission.input, expectedEnvironmentId: submission.serverId },
  });
  if (result._tag === "Success") {
    settleSentDraft(submission);
    return "sent" as const;
  }
  const error = squashAtomCommandFailure(result);
  if (isRpcClientError(error) || isEnvironmentRpcUnavailableError(error)) {
    return "disconnected" as const;
  }
  return {
    error: error instanceof Error ? error.message : "The server refused the queued message.",
  };
};

/**
 * A delivered submission takes its prompt and carry choice from a draft whose content is as it was
 * queued; a draft edited while waiting is the user's next message, so it stays.
 */
export function settleSentDraft(submission: OfflineSubmission) {
  const draft = drafts.get(submission.input.commandId);
  const store = useComposerDraftStore.getState();
  const current = draft && store.getComposerDraft(draft.target);
  // Another model or access chosen meanwhile is for the next message; the text was still sent.
  if (draft && !composerDraftContentChanged(draft.snapshot, current ?? null)) {
    if (draft.snapshot)
      markAnswersSent(
        scopeThreadRef(submission.environmentId, submission.input.threadId),
        submission.input.message.messageId,
        draft.snapshot,
      );
    store.clearComposerContent(draft.target, { retainTrackedAnswer: true });
    if (
      submission.input.contextCarry !== undefined &&
      current?.contextCarry === draft.snapshot?.contextCarry
    )
      store.setContextCarry(draft.target, null);
  }
  const sentContext = submission.input.message.context;
  if (
    draft?.snapshot?.trackedAnswer &&
    (sentContext?.trackedAsk || sentContext?.discussAnswers?.length)
  ) {
    clearSentTrackedAnswer(draft.target, draft.snapshot.trackedAnswer);
  }
}

const subscriptions = new Map<EnvironmentId, () => void>();
offlineOutbox.subscribe(() => {
  const commands = new Set(offlineOutbox.getSnapshot().map((entry) => entry.input.commandId));
  for (const id of drafts.keys()) if (!commands.has(id)) drafts.delete(id);
  const pending = new Set(offlineOutbox.getSnapshot().map((entry) => entry.environmentId));
  for (const [environmentId, unsubscribe] of subscriptions) {
    if (pending.has(environmentId)) continue;
    unsubscribe();
    subscriptions.delete(environmentId);
  }
  for (const environmentId of pending) {
    if (subscriptions.has(environmentId)) continue;
    const onConnection = ({
      state,
      prepared,
      generation,
      shellStatus,
    }: Atom.Type<ReturnType<typeof connectionAtom>>) => {
      if (state?.phase !== "connected" || prepared === null || shellStatus !== "live") return;
      void offlineOutbox.reconnect(environmentId, prepared.environmentId, generation, send);
    };
    const unsubscribe = appAtomRegistry.subscribe(connectionAtom(environmentId), onConnection);
    subscriptions.set(environmentId, unsubscribe);
    onConnection(appAtomRegistry.get(connectionAtom(environmentId)));
  }
});

export function useOfflineOutbox() {
  return useSyncExternalStore(offlineOutbox.subscribe, offlineOutbox.getSnapshot);
}
