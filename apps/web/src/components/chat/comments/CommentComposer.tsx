import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { COMMENT_TEXT_MAX_LENGTH, type ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import {
  commentDraftAtom,
  openCommentAtom,
  useCommentCommand,
  useThreadCommentViews,
  useWarmComments,
  whenThreadComments,
} from "~/state/comments";
import { Button } from "../../ui/button";
import { Kbd } from "../../ui/kbd";
import { Popover, PopoverPopup } from "../../ui/popover";
import { Textarea } from "../../ui/textarea";

import {
  commentPopoverPosition,
  observeCommentPosition,
  type CommentPosition,
} from "./commentPosition";

const DRAFT_WIDTH_REM = 20;

/** Writes a new comment on the selected passage; Enter sends, Shift+Enter adds a line. */
export function CommentComposer({ threadRef }: { threadRef: ScopedThreadRef }) {
  const threadKey = scopedThreadKey(threadRef);
  const draft = useAtomValue(commentDraftAtom);
  const setDraft = useAtomSet(commentDraftAtom);
  const setOpen = useAtomSet(openCommentAtom);
  const views = useThreadCommentViews(threadRef);
  const send = useCommentCommand();
  const warm = useWarmComments();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const active = draft?.threadKey === threadKey ? draft : null;
  const [placement, setPlacement] = useState<{
    readonly draft: NonNullable<typeof active>;
    readonly position: CommentPosition;
  } | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tracks the selected passage and its tile as the layout resizes
  useLayoutEffect(() => {
    if (!active) return;
    const initial = active.range.getBoundingClientRect();
    return observeCommentPosition(
      active.source,
      DRAFT_WIDTH_REM,
      () => {
        const rect = active.range.getBoundingClientRect();
        return rect.height ? rect : initial;
      },
      () => undefined,
      (position) => setPlacement({ draft: active, position }),
    );
  }, [active]);

  const opened = active !== null;
  const warmThread = useEffectEvent(() => warm(threadRef));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks the server to warm a quick-answer session while the person types
  useEffect(() => {
    if (opened) warmThread();
  }, [opened]);

  if (active === null && placement !== null) setPlacement(null);
  if (active === null || placement?.draft !== active) return null;
  const cancel = () => {
    setDraft(null);
    setText("");
  };
  const submit = async () => {
    const trimmed = text.trim();
    if (trimmed === "" || sending) return;
    setSending(true);
    const highest = views.reduce((max, view) => Math.max(max, view.number), 0);
    const result = await send(threadRef, {
      type: "comment.create",
      anchor: active.anchor,
      text: trimmed,
    });
    setSending(false);
    if (result._tag !== "Success") return;
    const { anchor } = active;
    // The card opens once the server's event for the new comment arrives.
    whenThreadComments(
      threadRef,
      (current) =>
        current.findLast(
          (view) =>
            view.number > highest &&
            view.comment.anchor.kind === "message" &&
            view.comment.anchor.messageId === anchor.messageId &&
            view.comment.anchor.start === anchor.start &&
            view.comment.anchor.end === anchor.end,
        ),
      (view) => setOpen({ threadKey, commentId: view.comment.id }),
    );
    cancel();
  };

  return (
    <Popover open onOpenChange={(next) => (next ? undefined : cancel())}>
      <PopoverPopup
        aria-label="New comment"
        padding="none"
        {...commentPopoverPosition(placement.position)}
        keepMounted
      >
        <form
          className="flex max-w-[calc(var(--available-width)-2px)] flex-col gap-2 p-3"
          style={{ width: `min(${DRAFT_WIDTH_REM}rem, calc(100vw - 2rem))` }}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <p className="line-clamp-2 border-l-2 border-primary/60 pl-2 text-xs text-muted-foreground">
            {active.anchor.text}
          </p>
          <Textarea
            size="sm"
            rows={2}
            autoFocus
            value={text}
            maxLength={COMMENT_TEXT_MAX_LENGTH}
            placeholder="Ask about this passage…"
            aria-label="Comment"
            disabled={sending}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                cancel();
                return;
              }
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void submit();
            }}
          />
          <div className="flex items-center gap-2">
            <span className="text-2xs text-muted-foreground">
              <Kbd>Enter</Kbd> to send
            </span>
            <Button type="button" size="xs" variant="ghost" className="ml-auto" onClick={cancel}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={sending || text.trim() === ""}>
              Comment
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}
