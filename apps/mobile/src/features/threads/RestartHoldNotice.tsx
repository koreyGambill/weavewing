import { useAtomValue } from "@effect/atom-react";
import {
  queuedMessageFailure,
  refusedByServer,
  restartHoldText,
  takeBackBlockedReason,
  type ThreadQueueWorkflowState,
} from "@weave/client-runtime/state/thread-workflows";
import type { ScopedThreadRef } from "@weave/contracts";
import { stripAttachmentOnlyBootstrapPrompt } from "@weave/shared/composerContextReferences";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  sameComposerDraftState,
  undoComposerDraftMerge,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import {
  buildCancelQueuedRunCommand,
  resolveThreadQueueRowControls,
} from "./threadQueueControlPresentation";

const NO_QUEUE = Atom.make<ThreadQueueWorkflowState | null>(null).pipe(
  Atom.withLabel("mobile-restart-hold:no-queue"),
);

const heldMessage = (workflow: ThreadQueueWorkflowState | null) =>
  workflow?.queuedRuns.find(
    ({ run, message }) => message?.createdBy === "user" && restartHoldText(run) !== null,
  );

const showsMessage = (workflow: ThreadQueueWorkflowState | null) =>
  heldMessage(workflow) !== undefined;

/**
 * Whether the notice stands in for the queue button: over an open keyboard there is no room for
 * both, and the button would only repeat the one message the notice shows.
 */
export function useNoticeReplacesQueueButton(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly queuedCount: number;
  readonly keyboardVisible: boolean;
}) {
  const shown = useAtomValue(
    input.threadRef === null
      ? NO_QUEUE
      : environmentThreadDetails.queueWorkflowAtom(input.threadRef),
    showsMessage,
  );
  return input.keyboardVisible && input.queuedCount === 1 && shown;
}

const hasContent = (draft: ReturnType<typeof getComposerDraftSnapshot>) =>
  draft.text.trim().length > 0 || draft.attachments.length > 0;

/** Says in the thread that a restart kept the user's message, and lets them send it or have it back. */
export function RestartHoldNotice(props: {
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  /** Set while something else holds the composer, such as an open question. */
  readonly composerBlockedReason: string | null;
}) {
  const { environmentId, threadId } = props.threadRef;
  const workflow = useAtomValue(environmentThreadDetails.queueWorkflowAtom(props.threadRef));
  const draft = useComposerDraft(props.threadKey);
  const send = useAtomCommand(threadEnvironment.resumeThreadQueue, "send held message");
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, "take back held message");
  const [busy, setBusy] = useState(false);
  const held = heldMessage(workflow);
  if (workflow == null || held === undefined) return null;
  const { run, text, attachments, context, message } = held;
  const blocked = takeBackBlockedReason(
    held,
    props.composerBlockedReason ??
      (hasContent(draft) ? "Send or clear your draft first to take this message back." : null),
  );
  const { displayText } = resolveThreadQueueRowControls({
    busy,
    canPromoteToSteer: false,
    canSendNow: workflow.canSendNow,
    text,
  });
  const act = async (failureTitle: string, action: () => ReturnType<typeof cancel>) => {
    setBusy(true);
    const result = await action().finally(() => setBusy(false));
    const failure = queuedMessageFailure(result);
    if (failure !== null) Dialog.alert(failureTitle, failure);
  };
  // The draft is stored first, so closing the app in between cannot lose the message.
  const takeBack = async () => {
    const before = getComposerDraftSnapshot(props.threadKey);
    await mergeComposerDraftContent(props.threadKey, {
      text: stripAttachmentOnlyBootstrapPrompt(text),
      attachments: [],
      ...(context ? { context } : {}),
    });
    const saved = getComposerDraftSnapshot(props.threadKey);
    const result = await cancel(
      buildCancelQueuedRunCommand({ environmentId, threadId, runId: run.id, message }),
    );
    if (
      refusedByServer(result) &&
      sameComposerDraftState(getComposerDraftSnapshot(props.threadKey), saved)
    )
      await undoComposerDraftMerge(props.threadKey, before, saved);
    return result;
  };
  return (
    <View className="px-4 pb-3">
      <View className="gap-2 rounded-2xl border border-border bg-card p-4">
        <AppText textRole="footnote" className="text-warning-foreground">
          {restartHoldText(run)}
        </AppText>
        <ScrollView nestedScrollEnabled className="max-h-24 grow-0">
          {displayText ? <AppText className="text-foreground">{displayText}</AppText> : null}
          {attachments.length > 0 ? (
            <AppText textRole="footnote" className="text-foreground-muted">
              {attachments.map((attachment) => attachment.name).join(", ")}
            </AppText>
          ) : null}
        </ScrollView>
        <View className="flex-row flex-wrap gap-2 pt-1">
          {workflow.canSendNow ? (
            <Button
              label="Send now"
              tone="primary"
              size="compact"
              disabled={busy}
              onPress={() =>
                void act("Message not sent", () =>
                  send({
                    environmentId,
                    input: {
                      threadId,
                      runId: run.id,
                      expectedMessageUpdatedAt: message?.updatedAt,
                    },
                  }),
                )
              }
            />
          ) : null}
          <Button
            label="Take back"
            size="compact"
            disabled={busy || blocked !== null}
            accessibilityHint={blocked ?? "Moves this message back to the composer"}
            onPress={() => void act("Message not taken back", takeBack)}
          />
        </View>
        {blocked === null ? null : (
          <AppText textRole="footnote" className="text-foreground-muted">
            {blocked}
          </AppText>
        )}
      </View>
    </View>
  );
}
