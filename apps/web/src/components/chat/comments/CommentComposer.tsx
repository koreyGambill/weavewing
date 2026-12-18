import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { COMMENT_TEXT_MAX_LENGTH, type ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { useEffect, useEffectEvent, useState } from "react";

import {
  commentDraftAtom,
  openCommentAtom,
  useCommentCommand,
  useThreadCommentViews,
  useWarmComments,
  whenThreadComments,
} from "~/state/comments";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { Button } from "../../ui/button";
import { Kbd } from "../../ui/kbd";
import { Popover, PopoverPopup } from "../../ui/popover";
import { Textarea } from "../../ui/textarea";

// Read when the popover measures, so the anchor object never changes between renders.
const draftAnchor = {
  getBoundingClientRect: () => {
    const rect = appAtomRegistry.get(commentDraftAtom)?.rect;
    return rect === undefined
      ? new DOMRect()
      : new DOMRect(rect.x, rect.y, rect.width, rect.height);
  },
};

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

  const opened = active !== null;
  const warmThread = useEffectEvent(() => warm(threadRef));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks the server to warm a quick-answer session while the person types
  useEffect(() => {
    if (opened) warmThread();
  }, [opened]);

  if (active === null) return null;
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
        side="right"
        align="start"
        sideOffset={12}
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "end" }}
        anchor={draftAnchor}
      >
        <form
          className="flex w-[min(20rem,calc(100vw-2rem))] flex-col gap-2 p-3"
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
