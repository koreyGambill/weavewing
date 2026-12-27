import { useAtomValue } from "@effect/atom-react";
import {
  restartHoldText,
  takeBackBlockedReason,
  type ThreadQueueWorkflowState,
} from "@weave/client-runtime/state/thread-workflows";
import type { ScopedThreadRef } from "@weave/contracts";
import { stripAttachmentOnlyBootstrapPrompt } from "@weave/shared/composerContextReferences";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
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

const holdsMessageWithoutFiles = (workflow: ThreadQueueWorkflowState | null) =>
  heldMessage(workflow)?.attachments.length === 0;

/**
 * Whether the notice shows the only waiting message, so that a queue button would repeat it. A
 * message with files needs that button, because only the queue can edit or remove it.
 */
export function useNoticeShowsWholeQueue(threadRef: ScopedThreadRef | null, queuedCount: number) {
  const showsMessage = useAtomValue(
    threadRef === null ? NO_QUEUE : environmentThreadDetails.queueWorkflowAtom(threadRef),
    holdsMessageWithoutFiles,
  );
  return queuedCount === 1 && showsMessage;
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
  const { run, text, attachments, context } = held;
  const blocked = takeBackBlockedReason({
    attachments,
    composerBlockedReason:
      props.composerBlockedReason ??
      (hasContent(draft) ? "Send or clear your draft first to take this message back." : null),
  });
  const { displayText } = resolveThreadQueueRowControls({
    busy,
    canPromoteToSteer: false,
    canSendNow: workflow.canSendNow,
    text,
  });
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action().finally(() => setBusy(false));
  };
  const takeBack = async () => {
    const result = await cancel(
      buildCancelQueuedRunCommand({ environmentId, threadId, runId: run.id }),
    );
    if (result._tag !== "Success") return;
    // Merging keeps whatever was typed meanwhile.
    await mergeComposerDraftContent(props.threadKey, {
      text: stripAttachmentOnlyBootstrapPrompt(text),
      attachments: [],
      ...(context ? { context } : {}),
    });
  };
  return (
    <View className="px-4 pb-3">
      <View className="gap-2 rounded-2xl border border-border bg-card p-4">
        <AppText textRole="footnote" className="text-warning-foreground">
          {restartHoldText(run)}
        </AppText>
        <AppText numberOfLines={2} className="text-foreground">
          {displayText || "Attachments"}
        </AppText>
        <View className="flex-row flex-wrap gap-2 pt-1">
          {workflow.canSendNow ? (
            <Button
              label="Send now"
              tone="primary"
              size="compact"
              disabled={busy}
              onPress={() =>
                void act(() => send({ environmentId, input: { threadId, runId: run.id } }))
              }
            />
          ) : null}
          <Button
            label="Take back"
            size="compact"
            disabled={busy || blocked !== null}
            accessibilityHint={blocked ?? "Moves this message back to the composer"}
            onPress={() => void act(takeBack)}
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
