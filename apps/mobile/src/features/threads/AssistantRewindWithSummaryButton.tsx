import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadHasCaughtUpTo } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type MessageId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { Platform, Pressable, type ColorValue } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { acknowledgedThreadMessagesAtom } from "../../state/acknowledged-thread-messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { threadSubmissionAtom } from "../../state/thread-submission";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { environmentConnectedAtom } from "../../state/use-remote-environment-registry";
import { queuedThreadKeysAtom } from "../../state/use-thread-outbox";
import {
  REWIND_WITH_SUMMARY_CONFIRMATION,
  resolveRewindWithSummaryState,
  runRewindWithSummary,
  type RewindWithSummaryState,
} from "./rewind-with-summary";

interface ReplyKey {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
}

// Reads the quiet structure and returns a fresh object only when the state changes, so streamed
// text elsewhere in the thread never re-renders the reply row.
const stateAtomFamily = Atom.family((key: string) => {
  const reply = JSON.parse(key) as ReplyKey;
  const ref = scopeThreadRef(reply.environmentId, reply.threadId);
  const threadKey = scopedThreadKey(reply.environmentId, reply.threadId);
  let previous: RewindWithSummaryState = { kind: "hidden" };
  return Atom.make((get): RewindWithSummaryState => {
    const submission = get(threadSubmissionAtom(threadKey));
    const acknowledged = get(acknowledgedThreadMessagesAtom).filter(
      (message) =>
        message.environmentId === reply.environmentId && message.threadId === reply.threadId,
    );
    const detail =
      acknowledged.length > 0 ? get(environmentThreadDetails.stateAtom(ref)) : undefined;
    const next = resolveRewindWithSummaryState({
      thread: get(environmentThreadShells.threadShellAtom(ref))?.source ?? null,
      supported:
        get(serverEnvironment.configValueAtom(reply.environmentId))?.environment.capabilities
          .rewindWithSummary === true,
      canOperate: get(
        orchestrationEnvironment.rewindWithSummary.permissionAtom(reply.environmentId),
      ),
      live:
        get(environmentConnectedAtom(reply.environmentId)) &&
        get(environmentThreadDetails.statusAtom(ref)) === "live",
      projection: get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null,
      runId: reply.runId,
      messageId: reply.messageId,
      hasPendingSend:
        submission?.kind === "send" ||
        submission?.kind === "compact" ||
        get(queuedThreadKeysAtom).has(threadKey) ||
        (detail !== undefined &&
          acknowledged.some(
            (message) =>
              !threadHasCaughtUpTo(message, {
                sequence: detail.sequence,
                messages: Option.getOrUndefined(detail.data)?.messages,
              }),
          )),
      inFlightMessageId: submission?.kind === "rewind" ? submission.messageId : null,
    });
    if (JSON.stringify(next) !== JSON.stringify(previous)) previous = next;
    return previous;
  }).pipe(Atom.withLabel("mobile:rewind-with-summary-state"));
});

/** Rewinds the thread to this reply after the agent writes a summary of the later turns. */
export function AssistantRewindWithSummaryButton(
  props: ReplyKey & {
    readonly iconColor: ColorValue;
    readonly buttonSize: number;
    readonly iconSize: number;
  },
) {
  const stateAtom = stateAtomFamily(
    JSON.stringify({
      environmentId: props.environmentId,
      threadId: props.threadId,
      runId: props.runId,
      messageId: props.messageId,
    } satisfies ReplyKey),
  );
  const state = useAtomValue(stateAtom);
  const rewindWithSummary = useAtomCommand(orchestrationEnvironment.rewindWithSummary, {
    reportFailure: false,
  });
  if (state.kind === "hidden") return null;

  const start = () => {
    if (!readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) return;
    void Haptics.selectionAsync();
    void runRewindWithSummary({
      threadKey: scopedThreadKey(props.environmentId, props.threadId),
      messageId: props.messageId,
      ready: () => appAtomRegistry.get(stateAtom).kind === "ready",
      rewind: () =>
        rewindWithSummary({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, runId: props.runId, replyMessageId: props.messageId },
        }),
    }).then((error) => {
      if (error !== null) Dialog.alert("Could not rewind with a summary", error);
    });
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Rewind to here and keep a summary"
      accessibilityState={{
        disabled: state.kind !== "ready",
        busy: state.kind === "running",
      }}
      disabled={state.kind === "running"}
      onPress={() => {
        if (state.kind === "blocked") {
          Dialog.alert("Can't rewind yet", state.reason);
          return;
        }
        if (state.kind !== "ready") return;
        Dialog.confirm({ ...REWIND_WITH_SUMMARY_CONFIRMATION, onConfirm: start });
      }}
      className={
        state.kind === "blocked"
          ? "h-7 w-7 items-center justify-center opacity-40"
          : "h-7 w-7 items-center justify-center"
      }
      style={
        Platform.OS === "android"
          ? { width: props.buttonSize, height: props.buttonSize }
          : undefined
      }
    >
      {state.kind === "running" ? (
        <AppActivityIndicator size="small" />
      ) : (
        <SymbolView
          name="arrow.uturn.backward"
          size={props.iconSize}
          tintColor={props.iconColor}
          type="monochrome"
        />
      )}
    </Pressable>
  );
}
