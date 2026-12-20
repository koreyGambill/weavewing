import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  isUnseenRevision,
  revisedCommentExchange,
  type CommentView,
} from "@weave/client-runtime/comments";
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
import { RelativeTime } from "../../RelativeTime";
import { Button } from "../../ui/button";
import { AnswerText } from "./CommentCard";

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

/** What the comment was made on, so the reader recognizes it without opening it. */
function CommentContext({ update }: { readonly update: CommentView }) {
  const { anchor } = update.comment;
  if (anchor.kind === "message")
    return (
      <p className="max-h-10 overflow-y-auto whitespace-pre-wrap text-muted-foreground wrap-anywhere">
        “{anchor.text}”
      </p>
    );
  const lines =
    anchor.start === anchor.end ? `line ${anchor.start}` : `lines ${anchor.start}–${anchor.end}`;
  return (
    <p className="text-muted-foreground wrap-anywhere">
      <span className="font-mono text-2xs">{anchor.path}</span> · {lines}
    </p>
  );
}

/**
 * Each revision shows its checked answer here, because the original may not load. Go to original
 * and opening the list leave the marker; only Mark read clears it.
 */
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
  function acknowledge(button: HTMLButtonElement, update: CommentView) {
    const row = button.closest("li");
    const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
    const target =
      neighbor?.querySelector<HTMLElement>("[data-mark-update-read]") ??
      button
        .closest("[data-chat-composer-stack]")
        ?.querySelector<HTMLElement>(
          '[data-slot="composer-shell"] [role="textbox"], [data-slot="composer-shell"] textarea',
        );
    target?.focus();
    markRevisionSeen(setSeen, seen, update.comment);
  }
  const goToOriginal = (update: CommentView) => {
    const { anchor } = update.comment;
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
    <ul className="flex flex-col divide-y divide-border">
      {updates.map((update) => {
        const revised = revisedCommentExchange(update);
        return (
          <li
            key={update.comment.id}
            className="flex min-w-0 flex-col gap-1.5 px-2 py-2 text-xs first:pt-1 last:pb-1"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="font-medium">Comment #{update.number}</span>{" "}
                <span className="text-muted-foreground">
                  revised{" "}
                  <RelativeTime timestamp={update.comment.revisedAt ?? update.comment.updatedAt} />
                </span>
              </span>
              <Button
                size="xs"
                variant="outline"
                aria-label={`Go to the original of comment #${update.number}`}
                onClick={() => goToOriginal(update)}
              >
                Go to original
              </Button>
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Mark comment #${update.number} read`}
                data-mark-update-read
                onClick={(event) => acknowledge(event.currentTarget, update)}
              >
                Mark read
              </Button>
            </div>
            <CommentContext update={update} />
            {revised === null ? (
              <p className="text-muted-foreground">
                The revised answer hasn’t arrived yet. Go to original to read it in the comment.
              </p>
            ) : (
              <>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">
                    {revised.asked.author.kind === "agent"
                      ? "Agent"
                      : revised.asked.kind === "reply"
                        ? "Your reply"
                        : "Your question"}
                  </span>
                  <p className="max-h-16 overflow-y-auto text-sm whitespace-pre-wrap text-foreground wrap-anywhere">
                    {revised.asked.text}
                  </p>
                </div>
                <div className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
                  <span className="font-medium">Checked answer</span>
                  <AnswerText text={revised.answer.text} threadRef={threadRef} streaming={false} />
                </div>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
