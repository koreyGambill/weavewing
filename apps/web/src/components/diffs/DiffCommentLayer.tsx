import type { FileDiffMetadata } from "@pierre/diffs";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  diffCommentViews,
  isUnseenRevision,
  type DiffCommentView,
} from "@weave/client-runtime/comments";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { CommentId, DiffCommentAnchor, ScopedThreadRef } from "@weave/contracts";
import { MessageSquareIcon } from "lucide-react";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { CommentCard } from "~/components/chat/comments/CommentCard";
import { useCommentPopOut } from "~/components/chat/comments/useCommentPopOut";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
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
import { createPortal } from "react-dom";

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
  /** Render inside the element that wraps the code view; the card stays within it. */
  readonly layer: ReactNode;
  /** The view's comments by where they are, for its toolbar; null when it has none. */
  readonly menu: ReactNode;
  /** Where a comment sits in this view, or null when it is outdated or not shown. */
  readonly placedRange: (commentId: CommentId) => {
    readonly path: string;
    readonly side: DiffCommentAnchor["side"];
    readonly start: number;
  } | null;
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
const EMPTY_PLACEMENTS: DiffCommentPlacements = { byPath: new Map(), outdated: [], unshown: [] };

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
  // The comments menu, which anchors cards for comments without a line on screen.
  const menuRef = useRef<HTMLButtonElement | null>(null);
  // A card opened from the menu takes focus, so the keyboard can read it and Escape closes it.
  const [cardTakesFocus, setCardTakesFocus] = useState(false);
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

  const openComment = (commentId: CommentId, fromMenu = false) => {
    const view = views.find((candidate) => candidate.comment.id === commentId);
    if (view === undefined || threadRef === null) return;
    setCardTakesFocus(fromMenu);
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
          offLine={[...placements.outdated, ...placements.unshown]}
          outdated={placements.outdated}
          openId={openId}
          containers={containers}
          menuRef={menuRef}
          takesFocus={cardTakesFocus}
          unseen={unseen}
          // Stepping between comments keeps how the card was opened.
          onOpen={(commentId) => openComment(commentId, cardTakesFocus)}
          onClose={() => setOpen(null)}
        />
      ),
    menu:
      threadRef === null || views.length === 0 ? null : (
        <DiffCommentsMenu
          menuRef={menuRef}
          placed={[...placements.byPath.values()].flat().map((item) => item.view)}
          outdated={placements.outdated}
          unshown={placements.unshown}
          unseen={unseen}
          onOpen={(commentId) => openComment(commentId, true)}
        />
      ),
    placedRange: (commentId) => {
      for (const [path, placed] of placements.byPath) {
        const item = placed.find((candidate) => candidate.view.comment.id === commentId);
        if (item !== undefined) return { path, side: item.side, start: item.start };
      }
      return null;
    },
    openComment,
  };
}

const commentLabel = (view: DiffCommentView) =>
  `#${view.number} ${view.anchor.path.split("/").at(-1)} L${view.anchor.start}`;

/** Every comment of the view by where it is, so each is reachable without the pointer. */
function DiffCommentsMenu({
  menuRef,
  placed,
  outdated,
  unshown,
  unseen,
  onOpen,
}: {
  menuRef: RefObject<HTMLButtonElement | null>;
  placed: ReadonlyArray<DiffCommentView>;
  outdated: ReadonlyArray<DiffCommentView>;
  unshown: ReadonlyArray<DiffCommentView>;
  unseen: ReadonlySet<CommentId>;
  onOpen: (commentId: CommentId) => void;
}) {
  const total = placed.length + outdated.length + unshown.length;
  const groups = [
    { label: "On these lines", views: placed },
    { label: "Outdated: the lines changed", views: outdated },
    { label: "Not shown in this view", views: unshown },
  ].filter((group) => group.views.length > 0);
  const label = `${total} ${total === 1 ? "comment" : "comments"}${outdated.length > 0 ? `, ${outdated.length} outdated` : ""}`;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              ref={menuRef}
              render={<Button size="xs" variant="ghost" aria-label={label} />}
            />
          }
        >
          <MessageSquareIcon />
          <span className="tabular-nums">{total}</span>
          {outdated.length > 0 ? (
            <span className="text-warning-foreground tabular-nums">
              · {outdated.length} outdated
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" className="max-w-[min(24rem,calc(100vw-2rem))]">
        {groups.map((group) => (
          <MenuGroup key={group.label}>
            <MenuGroupLabel>{group.label}</MenuGroupLabel>
            {group.views.map((view) => (
              <MenuItem key={view.comment.id} onClick={() => onOpen(view.comment.id)}>
                <span className="min-w-0 truncate">{commentLabel(view)}</span>
                {unseen.has(view.comment.id) ? (
                  <span className="ml-auto shrink-0 text-2xs text-primary">Updated</span>
                ) : null}
              </MenuItem>
            ))}
          </MenuGroup>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function DiffCommentLayer({
  threadRef,
  views,
  offLine,
  outdated,
  openId,
  containers,
  menuRef,
  takesFocus,
  unseen,
  onOpen,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  views: ReadonlyArray<DiffCommentView>;
  /** Comments without a line on screen: outdated or not shown. */
  offLine: ReadonlyArray<DiffCommentView>;
  outdated: ReadonlyArray<DiffCommentView>;
  openId: CommentId | null;
  containers: RefObject<Map<HTMLElement, FileDiffMetadata>>;
  menuRef: RefObject<HTMLButtonElement | null>;
  /** Move focus into the card, and back to the menu when it closes. */
  takesFocus: boolean;
  unseen: ReadonlySet<CommentId>;
  onOpen: (commentId: CommentId) => void;
  onClose: () => void;
}) {
  const canOperate = useCanComment(threadRef.environmentId);
  const popOut = useCommentPopOut(threadRef);
  const [boundary, setBoundary] = useState<HTMLElement | null>(null);
  const rowShown = useRef<CommentId | null>(null);
  const openView = views.find((view) => view.comment.id === openId) ?? null;
  const offLineOpen = openView !== null && offLine.some((view) => view.comment.id === openId);
  const isOutdated = openView !== null && outdated.some((view) => view.comment.id === openId);
  // Read when the popover measures, which it does as the code scrolls. A card follows its line,
  // closes once that line unmounts (scrolled away or folded), and waits on the comments menu
  // until its line first renders.
  const anchor = {
    getBoundingClientRect: () => {
      const row =
        openId === null || offLineOpen
          ? null
          : findDiffCommentRow(containers.current.keys(), openId);
      if (row !== null) {
        rowShown.current = openId;
        return row.getBoundingClientRect();
      }
      if (rowShown.current !== null && rowShown.current === openId) {
        rowShown.current = null;
        queueMicrotask(onClose);
      }
      return menuRef.current?.getBoundingClientRect() ?? new DOMRect();
    },
  };

  // Comments that start on the same line step through one card.
  const siblings =
    openView === null
      ? []
      : offLineOpen
        ? offLine
        : views.filter(
            (view) =>
              view.anchor.path === openView.anchor.path &&
              view.anchor.side === openView.anchor.side &&
              view.anchor.start === openView.anchor.start,
          );
  const index = openView === null ? -1 : siblings.indexOf(openView);

  return (
    <>
      {/* Marks the pane the card must stay inside. */}
      <span
        aria-hidden
        className="hidden"
        ref={(node) => setBoundary(node?.parentElement ?? null)}
      />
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
            {...(boundary === null ? {} : { collisionBoundary: boundary })}
            anchor={anchor}
            // The card grows while open; the positioner follows it so it stays in its pane.
            keepMounted
            initialFocus={takesFocus}
            finalFocus={takesFocus ? menuRef : false}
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

/**
 * The comments of a diff view that shows no code, such as when its last file left the diff: the
 * menu in the toolbar lists them all as not shown, and their cards open from it.
 */
export function DiffCommentsWithoutCode({
  threadRef,
  surface,
  matches,
  menuTarget,
}: {
  threadRef: ScopedThreadRef;
  surface: DiffCommentSurfaceKind;
  matches: (anchor: DiffCommentAnchor) => boolean;
  menuTarget: HTMLElement | null;
}) {
  const comments = useDiffCommentSurface({
    threadRef,
    surface,
    matches,
    files: [],
    complete: false,
  });
  return (
    <div className="pointer-events-none absolute inset-0">
      {comments.layer}
      {menuTarget === null ? null : createPortal(comments.menu, menuTarget)}
    </div>
  );
}
