import type { EnvironmentId, ProjectId } from "@weave/contracts";
import { MessageCircle, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  PullRequestMarkdownTextarea,
  type PullRequestCompletionScope,
} from "~/components/pullRequest/PullRequestMarkdownTextarea";
import {
  SpeechTextField,
  TextFieldSpeechControls,
  type TextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { textDirection } from "~/textDirection";

import { isCommentSubmitShortcut } from "./commentSubmitShortcut";

export interface DiffCommentSecondaryAction {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly allowEmpty?: boolean;
  readonly onAction: (text: string) => void;
  /** Shown on hover; defaults to the label. */
  readonly hint?: string;
  /** Why the action is unavailable; it shows disabled with this on hover. */
  readonly disabledReason?: string;
}

interface DiffCommentAnnotationProps {
  /** With an environment, the draft can be dictated; its project supplies vocabulary. */
  environmentId?: EnvironmentId | undefined;
  projectId?: ProjectId | null | undefined;
  ownerKey?: string;
  kind: "draft" | "comment";
  rangeLabel: string;
  text: string;
  onTextChange?: (text: string) => void;
  onCancel: () => void;
  onComment: (text: string) => void;
  onDelete?: () => void;
  placeholder?: string;
  submitLabel?: string;
  pending?: boolean;
  secondaryActions?: ReadonlyArray<DiffCommentSecondaryAction>;
  focusOnMount?: boolean;
  /** Set only for pull request comments, where `@` completes the repository's users. */
  completionScope?: PullRequestCompletionScope | null;
}

/** File and diff comments ride along with the composer draft rather than posting anywhere. */
export const ADD_TO_MESSAGE_LABEL = "Add to message";
export const ADD_TO_MESSAGE_PLACEHOLDER = "Note for the agent…";

export function DiffCommentAnnotation({
  environmentId,
  projectId,
  ownerKey,
  kind,
  rangeLabel,
  text,
  onTextChange,
  onCancel,
  onComment,
  onDelete,
  placeholder = "Add a comment…",
  submitLabel = "Comment",
  pending = false,
  secondaryActions = [],
  focusOnMount = true,
  completionScope = null,
}: DiffCommentAnnotationProps) {
  const [localDraftText, setLocalDraftText] = useState("");
  const displayedText = kind === "draft" && !onTextChange ? localDraftText : text;
  const trimmedText = displayedText.trim();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- focuses the draft textarea on the next animation frame after mount
  useLayoutEffect(() => {
    if (kind !== "draft" || !focusOnMount) return;
    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusOnMount, kind]);

  if (kind === "comment") {
    return (
      <div
        data-diff-comment-annotation
        className="group/comment flex min-w-0 items-start gap-2.5 border-s-2 border-primary/55 bg-primary/[0.045] px-3 py-2.5 font-sans text-foreground selection:bg-primary selection:text-primary-foreground"
        contentEditable={false}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <MessageCircle className="size-3.5 h-5 shrink-0 text-primary/70" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="whitespace-pre-wrap text-sm leading-5" dir={textDirection(displayedText)}>
            {displayedText}
          </p>
          <p className="text-3xs text-muted-foreground/70">In your next message</p>
        </div>
        {onDelete ? (
          <span className="-my-1 -mr-1 flex shrink-0 opacity-0 transition-opacity group-hover/comment:opacity-100 focus-within:opacity-100 max-sm:opacity-100">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label="Remove from message"
                    onClick={onDelete}
                  />
                }
              >
                <Trash2 className="size-3" />
              </TooltipTrigger>
              <TooltipPopup side="top">Remove from message</TooltipPopup>
            </Tooltip>
          </span>
        ) : null}
      </div>
    );
  }

  const submit = (
    speech: TextFieldSpeech | undefined,
    action: (text: string) => void,
    allowEmpty = false,
  ) => {
    const finish = (value: string) => {
      if (!pending && (allowEmpty || value.trim())) action(value.trim());
    };
    if (speech) speech.submitAfterDictation(finish);
    else finish(displayedText);
  };

  // Pierre hides native carets and selection; textarea comments need their own visible feedback.
  const renderDraft = (speech?: TextFieldSpeech) => (
    <div
      data-diff-comment-annotation
      className="px-3 py-2 font-sans text-foreground caret-foreground selection:bg-primary selection:text-primary-foreground"
      contentEditable={false}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <PullRequestMarkdownTextarea
        ref={textareaRef}
        completionScope={completionScope}
        readOnly={speech?.freezesEditor}
        autoFocus={focusOnMount}
        size="sm"
        value={displayedText}
        dir={textDirection(displayedText)}
        placeholder={placeholder}
        aria-label={`Comment on lines ${rangeLabel}`}
        onValueChange={onTextChange ?? setLocalDraftText}
        onFocus={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (speech && speech.state.phase !== "idle") speech.cancel();
            else onCancel();
          }
          if (isCommentSubmitShortcut(event, trimmedText, pending, speech?.blocksSubmission)) {
            event.preventDefault();
            submit(speech, onComment);
          }
        }}
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <span className="mr-auto text-3xs text-muted-foreground/70">
          ⌘/Ctrl Enter to {submitLabel.toLowerCase()}
        </span>
        {speech ? <TextFieldSpeechControls speech={speech} disabled={pending} /> : null}
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost-muted" size="xs" onClick={onCancel} />}>
            Cancel
          </TooltipTrigger>
          <TooltipPopup side="top">Discard this comment (Esc)</TooltipPopup>
        </Tooltip>
        {secondaryActions.map((secondaryAction) => (
          <Tooltip key={secondaryAction.label}>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Button
                size="xs"
                variant="outline"
                disabled={
                  secondaryAction.disabledReason !== undefined ||
                  speech?.preparing ||
                  pending ||
                  (!speech?.blocksSubmission && !secondaryAction.allowEmpty && !trimmedText)
                }
                onClick={() => submit(speech, secondaryAction.onAction, secondaryAction.allowEmpty)}
              >
                {secondaryAction.icon}
                {secondaryAction.label}
              </Button>
            </TooltipTrigger>
            <TooltipPopup side="top">
              {secondaryAction.disabledReason ?? secondaryAction.hint ?? secondaryAction.label}
            </TooltipPopup>
          </Tooltip>
        ))}
        <Tooltip>
          {/* A disabled button gets no pointer events, so the wrapper keeps the hint reachable. */}
          <TooltipTrigger render={<span className="inline-flex" />}>
            <Button
              size="xs"
              disabled={speech?.preparing || pending || (!speech?.blocksSubmission && !trimmedText)}
              onClick={() => submit(speech, onComment)}
            >
              {submitLabel}
            </Button>
          </TooltipTrigger>
          <TooltipPopup side="top">{`${submitLabel} (⌘/Ctrl Enter)`}</TooltipPopup>
        </Tooltip>
      </div>
    </div>
  );

  return environmentId ? (
    <SpeechTextField
      environmentId={environmentId}
      projectId={projectId}
      ownerKey={ownerKey ?? rangeLabel}
      text={displayedText}
      textareaRef={textareaRef}
      onTextChange={onTextChange ?? setLocalDraftText}
      disabled={pending}
    >
      {renderDraft}
    </SpeechTextField>
  ) : (
    renderDraft()
  );
}
