import type { FileDiffMetadata } from "@pierre/diffs";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  diffCommentViews,
  isUnseenRevision,
  type DiffCommentView,
} from "@weave/client-runtime/comments";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { CommentId, DiffCommentAnchor, ScopedThreadRef } from "@weave/contracts";
import { MessageSquareWarningIcon } from "lucide-react";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { CommentCard } from "~/components/chat/comments/CommentCard";
import { useCommentPopOut } from "~/components/chat/comments/useCommentPopOut";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { resolveFileDiffPath } from "~/lib/diffRendering";
import {
  markRevisionSeen,
  openCommentAtom,
  seenRevisionsAtom,
  useCanComment,
  useCommentCommand,
  useThreadCommentViews,
  useWarmComments,
  whenThreadComments,
  type DiffCommentSurfaceKind,
} from "~/state/comments";
import type { DiffCommentSecondaryAction } from "./DiffCommentAnnotation";

import {
  DIFF_COMMENT_CSS,
  clickedDiffComments,
  findDiffCommentRow,
  markDiffCommentRows,
  placeDiffComments,
  type DiffCommentPlacements,
} from "./diffCommentMarks";

/** What a code view wires in to show its comments. */
export interface DiffCommentSurface {
  /** Comments can be shown and made here. */
  readonly enabled: boolean;
  /** Goes into the code view's shadow-root CSS. */
  readonly css: string;
  /** Call from the code view's `onPostRender`. */
  readonly onPostRender: (container: HTMLElement, instance: object) => void;
  /** Put on the element that wraps the code view; opens the comment under a click. */
  readonly onClick: (event: MouseEvent) => void;
  /** Render inside a `relative` element around the code view. */
  readonly layer: ReactNode;
  readonly openComment: (commentId: CommentId) => void;
}

/**
 * The Comment action of a line-selection composer: posts a comment on the selected lines and
 * opens its card once the server has it. Disabled, with the reason, where comments cannot go.
 */
export function useDiffCommentAction(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly surface: DiffCommentSurfaceKind;
  /** Why comments cannot be made here, when `threadRef` is null. */
  readonly unavailableReason: string;
}) {
  const send = useCommentCommand();
  const warm = useWarmComments();
  const setOpen = useAtomSet(openCommentAtom);
  const canOperate = useCanComment(input.threadRef?.environmentId ?? null);
  const { threadRef, surface } = input;
  const views = useThreadCommentViews(threadRef);
  return {
    /** Gets a quick-answer session ready while the person writes. */
    warm: () => {
      if (threadRef !== null && canOperate) warm(threadRef);
    },
    action: (anchor: () => DiffCommentAnchor | null): DiffCommentSecondaryAction => ({
      label: "Comment",
      ...(threadRef === null || !canOperate
        ? {
            disabledReason:
              threadRef === null
                ? input.unavailableReason
                : "You can read comments here but not add them.",
          }
        : {}),
      hint: "Ask about these lines on the side; a quick answer appears beside them",
      onAction: (text: string) => {
        const built = anchor();
        if (threadRef === null || built === null) return;
        const highest = views.reduce((max, view) => Math.max(max, view.number), 0);
        void send(threadRef, { type: "comment.create", anchor: built, text }).then((result) => {
          if (result._tag !== "Success") return;
          // The card opens once the server's event for the new comment arrives.
          whenThreadComments(
            threadRef,
            (current) =>
              current.findLast(
                (view) =>
                  view.number > highest &&
                  view.comment.anchor.kind === "diff" &&
                  view.comment.anchor.path === built.path &&
                  view.comment.anchor.start === built.start,
              ),
            (view) =>
              setOpen({
                threadKey: scopedThreadKey(threadRef),
                commentId: view.comment.id,
                surface,
              }),
          );
        });
      },
    }),
  };
}

const NO_FILES: ReadonlyArray<FileDiffMetadata> = [];
const EMPTY_PLACEMENTS: DiffCommentPlacements = { byPath: new Map(), outdated: [] };

/**
 * Comments on the diff a code view shows: highlighted rows, a marker on each comment's first
 * line, and one floating card that opens over the code without moving it.
 */
export function useDiffCommentSurface(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly surface: DiffCommentSurfaceKind;
  readonly matches: (anchor: DiffCommentAnchor) => boolean;
  readonly files: ReadonlyArray<FileDiffMetadata>;
  /** The view holds every file of the diff, so a comment whose file is missing is outdated. */
  readonly complete: boolean;
}): DiffCommentSurface {
  const { threadRef, surface } = input;
  const enabled = threadRef !== null;
  const views = diffCommentViews(useThreadCommentViews(threadRef)).filter((view) =>
    input.matches(view.anchor),
  );
  const threadKey = threadRef === null ? "" : scopedThreadKey(threadRef);
  const open = useAtomValue(openCommentAtom);
  const setOpen = useAtomSet(openCommentAtom);
  const seen = useAtomValue(seenRevisionsAtom);
  const setSeen = useAtomSet(seenRevisionsAtom);
  const placements = enabled
    ? placeDiffComments(views, input.files.length === 0 ? NO_FILES : input.files, input.complete)
    : EMPTY_PLACEMENTS;
  const openId = open?.threadKey === threadKey && open.surface === surface ? open.commentId : null;
  const unseen = new Set(
    views.filter((view) => isUnseenRevision(view.comment, seen)).map((view) => view.comment.id),
  );
  const containers = useRef(new Map<HTMLElement, FileDiffMetadata>());
  const latest = useRef({ placements, openId, unseen });
  const markedKey = useRef<string | null>(null);

  const markContainer = (container: HTMLElement, fileDiff: FileDiffMetadata) => {
    const { placements: current, openId: active, unseen: updated } = latest.current;
    markDiffCommentRows(container, current.byPath.get(resolveFileDiffPath(fileDiff)) ?? [], {
      activeId: active,
      unseen: updated,
    });
  };

  const markKey = [
    openId ?? "",
    [...unseen].join(","),
    ...[...placements.byPath.values()].flatMap((placed) =>
      placed.map(
        (item) =>
          `${item.view.comment.id}:${item.view.comment.state}:${item.side}:${item.start}:${item.end}`,
      ),
    ),
  ].join("|");
  // markKey changes only when what is painted changes, not on every answer token.
  const markAll = useEffectEvent((key: string) => {
    if (key === markedKey.current) return;
    markedKey.current = key;
    latest.current = { placements, openId, unseen };
    for (const [container, fileDiff] of containers.current) {
      if (!container.isConnected) containers.current.delete(container);
      else markContainer(container, fileDiff);
    }
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- marks commented rows inside the diff's shadow roots, which React does not render
  useLayoutEffect(() => {
    markAll(markKey);
  }, [markKey]);

  const openComment = (commentId: CommentId) => {
    const view = views.find((candidate) => candidate.comment.id === commentId);
    if (view === undefined || threadRef === null) return;
    setOpen({ threadKey, commentId, surface });
    markRevisionSeen(setSeen, seen, view.comment);
  };

  return {
    enabled,
    css: enabled ? DIFF_COMMENT_CSS : "",
    onPostRender: (container, instance) => {
      if (!enabled || !("fileDiff" in instance)) return;
      const fileDiff = instance.fileDiff as FileDiffMetadata;
      // Containers are reused across files as the view scrolls.
      containers.current.set(container, fileDiff);
      markContainer(container, fileDiff);
    },
    onClick: (event) => {
      if (!enabled) return;
      const ids = clickedDiffComments(event.nativeEvent);
      if (ids.length === 0) return;
      const next = openId !== null && ids.includes(openId) ? null : ids[0]!;
      if (next === null) setOpen(null);
      else openComment(next);
    },
    layer:
      threadRef === null ? null : (
        <DiffCommentLayer
          threadRef={threadRef}
          views={views}
          outdated={placements.outdated}
          openId={openId}
          containers={containers}
          unseen={unseen}
          onOpen={openComment}
          onClose={() => setOpen(null)}
        />
      ),
    openComment,
  };
}

function DiffCommentLayer({
  threadRef,
  views,
  outdated,
  openId,
  containers,
  unseen,
  onOpen,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  views: ReadonlyArray<DiffCommentView>;
  outdated: ReadonlyArray<DiffCommentView>;
  openId: CommentId | null;
  containers: RefObject<Map<HTMLElement, FileDiffMetadata>>;
  unseen: ReadonlySet<CommentId>;
  onOpen: (commentId: CommentId) => void;
  onClose: () => void;
}) {
  const canOperate = useCanComment(threadRef.environmentId);
  const popOut = useCommentPopOut(threadRef);
  const outdatedRef = useRef<HTMLButtonElement | null>(null);
  const lastRect = useRef<DOMRect | null>(null);
  const openView = views.find((view) => view.comment.id === openId) ?? null;
  const isOutdated = openView !== null && outdated.some((view) => view.comment.id === openId);
  const anchoredId = isOutdated ? null : openId;
  // Read when the popover measures, so the card follows its line as the code scrolls.
  const anchor = {
    getBoundingClientRect: () => {
      const row =
        anchoredId === null ? null : findDiffCommentRow(containers.current.keys(), anchoredId);
      // A row the view scrolled away or folded keeps the card where it last was.
      const target = row ?? (anchoredId === null ? outdatedRef.current : null);
      if (target !== null) lastRect.current = target.getBoundingClientRect();
      return lastRect.current ?? new DOMRect();
    },
  };

  // Comments that start on the same line step through one card.
  const siblings =
    openView === null
      ? []
      : isOutdated
        ? outdated
        : views.filter(
            (view) =>
              view.anchor.path === openView.anchor.path &&
              view.anchor.side === openView.anchor.side &&
              view.anchor.start === openView.anchor.start,
          );
  const index = openView === null ? -1 : siblings.indexOf(openView);

  return (
    <>
      {outdated.length > 0 ? (
        <div className="pointer-events-none absolute top-2 right-4 z-10">
          <Menu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <MenuTrigger
                    ref={outdatedRef}
                    render={<Button size="xs" variant="outline" className="pointer-events-auto" />}
                  />
                }
              >
                <MessageSquareWarningIcon />
                {outdated.length} outdated
              </TooltipTrigger>
              <TooltipPopup>Comments whose lines changed since they were made</TooltipPopup>
            </Tooltip>
            <MenuPopup align="end">
              {outdated.map((view) => (
                <MenuItem key={view.comment.id} onClick={() => onOpen(view.comment.id)}>
                  <span className="text-muted-foreground tabular-nums">#{view.number}</span>
                  <span className="min-w-0 truncate">
                    {view.anchor.path} L{view.anchor.start}
                  </span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
      {openView !== null ? (
        <Popover
          open
          onOpenChange={(next, details) => {
            if (next) return;
            // A click on a commented line toggles its own card.
            const event = details.event;
            if (event !== undefined && clickedDiffComments(event).length > 0) return;
            onClose();
          }}
        >
          <PopoverPopup
            aria-label={`Comment #${openView.number}`}
            padding="none"
            side="bottom"
            align="end"
            sideOffset={4}
            collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "end" }}
            anchor={anchor}
            // The card grows while open; the positioner follows it so it stays on screen.
            keepMounted
            initialFocus={false}
          >
            <CommentCard
              key={openView.comment.id}
              view={openView}
              threadRef={threadRef}
              canOperate={canOperate}
              detached={isOutdated}
              updated={unseen.has(openView.comment.id)}
              position={{ index, count: siblings.length }}
              onStep={(offset) => {
                const next = siblings[index + offset];
                if (next) onOpen(next.comment.id);
              }}
              onClose={onClose}
              onPopOut={() => void popOut(openView, onClose)}
            />
          </PopoverPopup>
        </Popover>
      ) : null}
    </>
  );
}
