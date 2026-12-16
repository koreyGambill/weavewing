import type { CommentView } from "@weave/client-runtime/comments";
import type { ScopedThreadRef } from "@weave/contracts";

import { getClientSettings } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { useCommentCommand, whenThreadComments } from "~/state/comments";

/**
 * Opens a comment's check as a side chat. A comment with no fork yet starts its check first, and
 * the side chat opens once the fork exists.
 */
export function useCommentPopOut(threadRef: ScopedThreadRef) {
  const send = useCommentCommand();
  return async (view: CommentView, onOpened: () => void) => {
    const open = (forkThreadId: NonNullable<CommentView["comment"]["check"]["forkThreadId"]>) => {
      useRightPanelStore
        .getState()
        .openSideChat(threadRef, forkThreadId, getClientSettings().linkTileDestination);
      onOpened();
    };
    const forkThreadId = view.comment.check.forkThreadId;
    if (forkThreadId !== null) {
      open(forkThreadId);
      return;
    }
    const result = await send(threadRef, { type: "comment.pop-out", commentId: view.comment.id });
    if (result._tag !== "Success") return;
    whenThreadComments(
      threadRef,
      (current) =>
        current.find((candidate) => candidate.comment.id === view.comment.id)?.comment.check
          .forkThreadId ?? undefined,
      open,
    );
  };
}
