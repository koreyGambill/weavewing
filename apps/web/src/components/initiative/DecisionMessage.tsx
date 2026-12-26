import type { GoalDecisionMessage } from "@weave/contracts";
import { collectComposerContextReferences } from "@weave/shared/composerContextReferences";
import { useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { cn } from "../../lib/utils";
import { AskedMessagePreview } from "../answers/AskedMessagePreview";
import { MessageReferenceCtx } from "../chat/timelineRowContext";
import { useTallEnoughToFold } from "../chat/useTallEnoughToFold";
import { useRevealFlagSource } from "../flags/threadFlags-web-state";
import { Button } from "../ui/button";

/** What takes at least this much folds, to a height of `max-h-24`. */
const FOLDS_FROM_REM = 8;

/** The user's message behind a decision, drawn as the chat draws it and folded where it is long. */
export function DecisionMessage({ message }: { message: GoalDecisionMessage }) {
  const { thread, messageId, text, context, attachments, answers } = message;
  const { resolvedTheme } = useTheme();
  const openPullRequest = useOpenPrLink(thread);
  const reveal = useRevealFlagSource();
  const [expanded, setExpanded] = useState(false);
  const { ref, tallEnough } = useTallEnoughToFold(true, FOLDS_FROM_REM);
  const showInThread = () => reveal(thread, { messageId });
  const referenced = new Set(
    collectComposerContextReferences(text).flatMap(({ contextId }) => {
      const record = context?.records.find((record) => record.contextId === contextId);
      return record && "attachmentId" in record ? [record.attachmentId] : [];
    }),
  );
  const loose = attachments.filter(({ id }) => !referenced.has(id));
  const draw = (body: Parameters<typeof AskedMessagePreview>[0]["message"]) => (
    <AskedMessagePreview
      message={body}
      threadRef={thread}
      attachments={attachments}
      onOpenAttachment={showInThread}
    />
  );
  return (
    <MessageReferenceCtx
      value={{
        threadRef: thread,
        activeThreadEnvironmentId: thread.environmentId,
        workspaceRoot: undefined,
        resolvedTheme,
        skills: [],
        openPullRequest,
        onImageExpand: showInThread,
      }}
    >
      <div className="group/fold" data-tall-fold="">
        <div
          className={cn(
            "rounded-lg border border-border bg-background px-3 py-2 wrap-anywhere",
            !expanded && "group-data-tall/fold:max-h-24 group-data-tall/fold:overflow-hidden",
          )}
        >
          <div ref={ref} className="space-y-2">
            {text.trim() !== "" && draw({ text, context })}
            {answers.map(({ question, choice, note }) => (
              <div key={JSON.stringify([question, choice, note])} className="space-y-1">
                <p className="text-xs text-muted-foreground">{question}</p>
                {choice !== "" && <p className="text-sm font-medium">{choice}</p>}
                {note.trim() !== "" && draw({ text: note })}
              </div>
            ))}
            {loose.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Attached: {loose.map(({ name }) => name).join(", ")}
              </p>
            )}
          </div>
        </div>
        {tallEnough && (
          <div className="-ms-2 pt-0.5">
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show less" : "Show full message"}
            </Button>
          </div>
        )}
      </div>
    </MessageReferenceCtx>
  );
}
