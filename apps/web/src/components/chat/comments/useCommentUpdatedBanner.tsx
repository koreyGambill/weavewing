import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { isUnseenRevision } from "@weave/client-runtime/comments";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";

import { assistantCitationNavigation } from "~/lib/assistantCitationNavigation";
import {
  markRevisionSeen,
  openCommentAtom,
  seenRevisionsAtom,
  useThreadCommentViews,
} from "~/state/comments";
import { Button } from "../../ui/button";
import type { ComposerBannerStackItem } from "../ComposerBannerStack";

/**
 * The newest comment a check revised since this browser last opened it. View scrolls to its
 * passage and opens its card; dismissing marks it seen.
 */
export function useCommentUpdatedBanner(
  threadRef: ScopedThreadRef | null,
): ComposerBannerStackItem | null {
  const views = useThreadCommentViews(threadRef);
  const seen = useAtomValue(seenRevisionsAtom);
  const setSeen = useAtomSet(seenRevisionsAtom);
  const setOpen = useAtomSet(openCommentAtom);
  const navigate = useNavigate();
  if (threadRef === null) return null;
  const updated = views
    .filter((view) => isUnseenRevision(view.comment, seen))
    .toSorted((left, right) =>
      (right.comment.revisedAt ?? "").localeCompare(left.comment.revisedAt ?? ""),
    )[0];
  if (updated === undefined) return null;
  const { anchor } = updated.comment;
  const view = () => {
    markRevisionSeen(setSeen, seen, updated.comment);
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
    setOpen({ threadKey: scopedThreadKey(threadRef), commentId: updated.comment.id });
  };
  return {
    id: `comment-updated:${updated.comment.id}`,
    variant: "info",
    icon: <RefreshCwIcon />,
    title: `Updated comment #${updated.number}`,
    description: "A check against the code revised its answer.",
    actions: (
      <Button size="xs" variant="outline" onClick={view}>
        View
      </Button>
    ),
    dismissLabel: "Dismiss",
    onDismiss: () => markRevisionSeen(setSeen, seen, updated.comment),
  };
}
