import { useAtomValue } from "@effect/atom-react";
import {
  queuedMessageFailure,
  refusedByServer,
  restartHoldText,
  takeBackBlockedReason,
  type ThreadQueueWorkflowState,
} from "@weave/client-runtime/state/thread-workflows";
import { nonUserMessageOrigin } from "@weave/client-runtime/user-message";
import type { RunId, ScopedThreadRef } from "@weave/contracts";
import { joinsMessages } from "@weave/shared/queuedRunOrder";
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
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import {
  buildCancelQueuedRunCommand,
  messagesHeldForUser,
  resolveThreadQueueRowControls,
} from "./threadQueueControlPresentation";

const NO_QUEUE = Atom.make<ThreadQueueWorkflowState | null>(null).pipe(
  Atom.withLabel("mobile-restart-hold:no-queue"),
);

const showsMessage = (workflow: ThreadQueueWorkflowState | null) =>
  messagesHeldForUser(workflow).length > 0;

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

/** Says in the thread that a restart kept a message, and lets the user send it or have their own back. */
export function RestartHoldNotice(props: {
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  /** Set while something else holds the composer, such as an open question. */
  readonly composerBlockedReason: string | null;
  readonly keyboardVisible: boolean;
  /** The message was sent or removed. Taken back, it goes on in this chat's composer. */
  readonly onAnswered?: ((runId: RunId) => void) | undefined;
}) {
  const { environmentId, threadId } = props.threadRef;
  const workflow = useAtomValue(environmentThreadDetails.queueWorkflowAtom(props.threadRef));
  const draft = useComposerDraft(props.threadKey);
  const send = useAtomCommand(threadEnvironment.resumeThreadQueue, "send held message");
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, "take back held message");
  const [busy, setBusy] = useState(false);
  const [textHeight, setTextHeight] = useState(0);
  const [shownHeight, setShownHeight] = useState(0);
  const [held] = messagesHeldForUser(workflow);
  if (workflow == null || held === undefined) return null;
  const { run, text, attachments, context, message } = held;
  const blocked = takeBackBlockedReason(
    held,
    props.composerBlockedReason ??
      (hasContent(draft) ? "Send or clear your draft first to take this message back." : null),
  );
  // Nothing the user does with the composer makes such a message fit, so Remove takes the place.
  const neverFits = takeBackBlockedReason(held) !== null;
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
    return result._tag === "Success";
  };
  const answer = async (...action: Parameters<typeof act>) => {
    if (await act(...action)) props.onAnswered?.(run.id);
  };
  const remove = () =>
    cancel(buildCancelQueuedRunCommand({ environmentId, threadId, runId: run.id, message }));
  // The draft is stored first, so closing the app in between cannot lose the message.
  const takeBack = async () => {
    const placed = stripAttachmentOnlyBootstrapPrompt(text);
    await mergeComposerDraftContent(props.threadKey, {
      text: placed,
      attachments: [],
      ...(context ? { context } : {}),
    });
    const result = await remove();
    // Only what was put there goes away again. In doubt the text stays, twice rather than never.
    const now = getComposerDraftSnapshot(props.threadKey);
    if (refusedByServer(result) && now.text === placed && now.attachments.length === 0)
      clearComposerDraftContent(props.threadKey);
    return result;
  };
  const origin = message === undefined ? null : nonUserMessageOrigin(message);
  const sender =
    origin !== null && !joinsMessages(run) && "title" in origin ? `${origin.title}: ` : "";
  return (
    <View className="px-4 pb-3">
      <View className="gap-2 rounded-2xl border border-border bg-card p-4">
        <AppText textRole="footnote" className="text-warning-foreground">
          {restartHoldText(run)}
        </AppText>
        {displayText ? (
          <ScrollView
            nestedScrollEnabled
            className={props.keyboardVisible ? "max-h-12 grow-0" : "max-h-64 grow-0"}
            onContentSizeChange={(_width, height) => setTextHeight(height)}
            onLayout={({ nativeEvent }) => setShownHeight(nativeEvent.layout.height)}
          >
            <AppText className="text-foreground">{`${sender}${displayText}`}</AppText>
          </ScrollView>
        ) : null}
        {displayText && textHeight > shownHeight + 1 ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            There is more. Scroll the text to read all of it.
          </AppText>
        ) : null}
        {attachments.length > 0 ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            {`Files: ${attachments.map((attachment) => attachment.name).join(", ")}`}
          </AppText>
        ) : null}
        <View className="flex-row flex-wrap gap-2 pt-1">
          {workflow.canSendNow ? (
            <Button
              label="Send now"
              tone="primary"
              size="compact"
              disabled={busy}
              onPress={() =>
                void answer("Message not sent", () =>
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
          {neverFits ? (
            <Button
              label="Remove"
              size="compact"
              disabled={busy}
              onPress={() =>
                Dialog.confirm({
                  title: "Remove without sending?",
                  message: "Everything shown here is removed. This cannot be undone.",
                  confirmText: "Remove",
                  destructive: true,
                  onConfirm: () => void answer("Message not removed", remove),
                })
              }
            />
          ) : (
            <Button
              label="Take back"
              size="compact"
              disabled={busy || blocked !== null}
              accessibilityHint={blocked ?? "Moves this message back to the composer"}
              onPress={() => void act("Message not taken back", takeBack)}
            />
          )}
        </View>
        {/* Over an open keyboard the card has to stay below the header. Remove needs no reason there. */}
        {blocked === null || (neverFits && props.keyboardVisible) ? null : (
          <AppText textRole="footnote" className="text-foreground-muted">
            {blocked}
          </AppText>
        )}
      </View>
    </View>
  );
}
