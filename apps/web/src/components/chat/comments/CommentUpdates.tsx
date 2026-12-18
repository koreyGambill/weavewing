import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { isUnseenRevision, type CommentView } from "@weave/client-runtime/comments";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";

import { assistantCitationNavigation } from "~/lib/assistantCitationNavigation";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  markRevisionSeen,
  openCommentAtom,
  seenRevisionsAtom,
  useThreadCommentViews,
} from "~/state/comments";
import { Button } from "../../ui/button";

/** Unseen comment revisions, newest first. Reading the list leaves their markers intact. */
export function useCommentUpdates(threadRef: ScopedThreadRef | null) {
  const views = useThreadCommentViews(threadRef);
  const seen = useAtomValue(seenRevisionsAtom);
  return views
    .filter((view) => isUnseenRevision(view.comment, seen))
    .toSorted((left, right) =>
      (right.comment.revisedAt ?? "").localeCompare(left.comment.revisedAt ?? ""),
    );
}

/** Each revision can open its source or clear just its own marker. */
export function CommentUpdates({
  threadRef,
  updates,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly updates: ReadonlyArray<CommentView>;
}) {
  const seen = useAtomValue(seenRevisionsAtom);
  const setSeen = useAtomSet(seenRevisionsAtom);
  const setOpen = useAtomSet(openCommentAtom);
  const navigate = useNavigate();
  const acknowledge = (update: CommentView) => markRevisionSeen(setSeen, seen, update.comment);
  const view = (update: CommentView) => {
    const { anchor } = update.comment;
    acknowledge(update);
    if (anchor.kind === "message")
      void navigate(
        assistantCitationNavigation(
          {
            version: 1,
            environmentId: threadRef.environmentId,
            threadId: threadRef.threadId,
            messageId: anchor.messageId,
            text: anchor.text,
            start: anchor.start,
            end: anchor.end,
            prefix: anchor.prefix,
            suffix: anchor.suffix,
          },
          null,
        ),
      );
    else if (anchor.target.type === "pullRequest")
      useRightPanelStore.getState().openPullRequest(threadRef, {
        projectId: anchor.target.projectId,
        ...(anchor.target.host === undefined ? {} : { host: anchor.target.host }),
        repository: anchor.target.repository,
        number: anchor.target.number,
        detailTab: "code",
      });
    else useRightPanelStore.getState().open(threadRef, "diff");
    setOpen({
      threadKey: scopedThreadKey(threadRef),
      commentId: update.comment.id,
      ...(anchor.kind === "diff"
        ? {
            surface:
              anchor.target.type === "pullRequest"
                ? ("pull-request-code" as const)
                : ("diff-panel" as const),
          }
        : {}),
    });
  };
  return (
    <ul className="flex flex-col gap-0.5">
      {updates.map((update) => (
        <li
          key={update.comment.id}
          className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-xs"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="font-medium">Updated comment #{update.number}</span>{" "}
            <span className="text-muted-foreground">
              A check against the code revised its answer.
            </span>
          </span>
          <Button
            size="xs"
            variant="outline"
            aria-label={`View updated comment #${update.number}`}
            onClick={() => view(update)}
          >
            View
          </Button>
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Dismiss updated comment #${update.number}`}
            onClick={() => acknowledge(update)}
          >
            Dismiss
          </Button>
        </li>
      ))}
    </ul>
  );
}
