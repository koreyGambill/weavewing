import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  groupCommentMarkers,
  isUnseenRevision,
  messageCommentViews,
  type CommentView,
} from "@weave/client-runtime/comments";
import type { CommentId, MessageId, ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { MessageSquareIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { resolveAssistantCitationRange } from "~/lib/assistantTextSelection";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import {
  markRevisionSeen,
  openCommentAtom,
  seenRevisionsAtom,
  useCanComment,
  useThreadCommentViews,
} from "~/state/comments";
import { Popover, PopoverPopup } from "../../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { COMMENT_CARD_WIDTH_REM, CommentCard } from "./CommentCard";
import { useCommentPopOut } from "./useCommentPopOut";

const HIGHLIGHT = {
  open: "weave-comment",
  resolved: "weave-comment-resolved",
  active: "weave-comment-active",
} as const;

interface Placed {
  readonly view: CommentView;
  readonly range: Range;
  /** First line, in pixels from the message's top. */
  readonly top: number;
}

const CARD_GAP = 10;

type CardPosition = {
  boundary: Element;
  side: "right" | "bottom";
  anchor: { contextElement: HTMLElement; getBoundingClientRect: () => DOMRect };
};

function observeCardPosition(
  root: HTMLElement,
  range: RefObject<Range | null>,
  setPosition: (position: CardPosition) => void,
) {
  const viewport = root.ownerDocument.documentElement;
  const boundary =
    root.closest('[data-tile-content], [data-chat-column="pane"], [data-side-chat-pane]') ??
    viewport;
  const markerRect = () =>
    root.querySelector('[data-comment-marker][aria-expanded="true"]')?.getBoundingClientRect();
  const passageRect = () => {
    const rect = range.current?.getBoundingClientRect();
    return rect?.height ? rect : undefined;
  };
  let side: CardPosition["side"] | undefined;
  const measure = () => {
    const tile = boundary.getBoundingClientRect();
    const right = Math.max(markerRect()?.right ?? 0, passageRect()?.right ?? 0);
    const rem = Number.parseFloat(getComputedStyle(viewport).fontSize);
    const width = Math.min(COMMENT_CARD_WIDTH_REM * rem, viewport.clientWidth - 2 * rem);
    // Include Base UI's collision padding and the two popup borders.
    const next =
      Math.min(tile.right, viewport.clientWidth) - right >= width + CARD_GAP + 7
        ? "right"
        : "bottom";
    if (side === next) return;
    side = next;
    setPosition({
      boundary,
      side: next,
      anchor: {
        contextElement: root,
        getBoundingClientRect: () => {
          const marker = markerRect();
          const passage = passageRect() ?? marker ?? root.getBoundingClientRect();
          if (next === "right") {
            return new DOMRect(
              Math.max(marker?.right ?? 0, passage.right),
              marker?.top ?? passage.top,
            );
          }
          const bounds = boundary.getBoundingClientRect();
          const top = Math.max(0, bounds.top);
          const bottom = Math.min(viewport.clientHeight, bounds.bottom);
          const end = marker?.right ?? passage.right;
          // With the whole visible tile covered, place the card at its top edge.
          if (passage.top <= top && passage.bottom >= bottom) return new DOMRect(end, top);
          return new DOMRect(end, passage.top, 0, passage.height);
        },
      },
    });
  };
  measure();
  return observeResize([root, boundary, viewport], measure);
}

/** Adds ranges to the shared named highlights and returns how to take them out again. */
function paint(ranges: ReadonlyArray<{ readonly name: string; readonly range: Range }>) {
  const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
  if (typeof Highlight === "undefined" || !registry) return () => {};
  for (const { name, range } of ranges) {
    const highlight = registry.get(name) ?? new Highlight();
    highlight.add(range);
    registry.set(name, highlight);
  }
  return () => {
    for (const { name, range } of ranges) {
      const highlight = registry.get(name);
      highlight?.delete(range);
      if (highlight?.size === 0) registry.delete(name);
    }
  };
}

/**
 * Finds each comment's passage in the message as its text re-renders, paints it, and reports
 * where its first line sits so the gutter can place a marker level with it.
 */
function observeCommentedPassages(
  root: HTMLElement,
  views: ReadonlyArray<CommentView>,
  activeId: CommentId | null,
  onPlace: (placed: ReadonlyArray<Placed>, detached: ReadonlyArray<CommentView>) => void,
) {
  let unpaint = () => {};
  let frame: number | null = null;
  const place = () => {
    frame = null;
    unpaint();
    const placed: Array<Placed> = [];
    const detached: Array<CommentView> = [];
    const rootTop = root.getBoundingClientRect().top;
    for (const view of views) {
      const anchor = view.comment.anchor;
      if (anchor.kind !== "message") continue;
      const range = resolveAssistantCitationRange(root, anchor);
      const first = range
        ? Array.from(range.getClientRects()).find((rect) => rect.height > 0)
        : undefined;
      if (!range || !first) {
        detached.push(view);
        continue;
      }
      placed.push({ view, range, top: first.top - rootTop });
    }
    unpaint = paint(
      placed.map(({ view, range }) => ({
        name:
          view.comment.id === activeId
            ? HIGHLIGHT.active
            : view.comment.state === "resolved"
              ? HIGHLIGHT.resolved
              : HIGHLIGHT.open,
        range,
      })),
    );
    onPlace(placed, detached);
  };
  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(place);
  };
  place();
  const observer = new MutationObserver(schedule);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  const stopResize = observeResize([root], schedule);
  return () => {
    if (frame !== null) cancelAnimationFrame(frame);
    observer.disconnect();
    stopResize();
    unpaint();
  };
}

/** A message's comments: highlights on its text, markers in a slim gutter, and the open card. */
export function MessageComments({
  rootRef,
  threadRef,
  messageId,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  threadRef: ScopedThreadRef;
  messageId: MessageId;
}) {
  const views = messageCommentViews(useThreadCommentViews(threadRef), messageId);
  const threadKey = scopedThreadKey(threadRef);
  const open = useAtomValue(openCommentAtom);
  const setOpen = useAtomSet(openCommentAtom);
  const seen = useAtomValue(seenRevisionsAtom);
  const setSeen = useAtomSet(seenRevisionsAtom);
  const canOperate = useCanComment(threadRef.environmentId);
  const popOutComment = useCommentPopOut(threadRef);
  const [placement, setPlacement] = useState<{
    readonly placed: ReadonlyArray<Placed>;
    readonly detached: ReadonlyArray<CommentView>;
  }>({ placed: [], detached: [] });
  const openId = open?.threadKey === threadKey ? open.commentId : null;
  const openView = views.find((view) => view.comment.id === openId) ?? null;
  // Changes only when a passage or its paint changes, not on every answer token.
  const paintKey = views
    .map(
      (view) =>
        `${view.comment.id}:${view.comment.state}:${view.comment.anchor.start}:${view.comment.anchor.end}`,
    )
    .join(",");
  const currentViews = useEffectEvent(() => views);
  // The open card's passage, read when the popover measures its anchor.
  const openRangeRef = useRef<Range | null>(null);
  const [cardPosition, setCardPosition] = useState<CardPosition | null>(null);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- paints commented passages with the CSS highlight registry and measures their lines for the gutter
  useEffect(() => {
    const root = rootRef.current;
    if (!root || paintKey === "") return;
    return observeCommentedPassages(root, currentViews(), openId, (placed, detached) => {
      openRangeRef.current = placed.find((item) => item.view.comment.id === openId)?.range ?? null;
      setPlacement({ placed, detached });
    });
  }, [openId, paintKey, rootRef]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- opens a comment when its highlighted text is clicked, which no element wraps
  useEffect(() => {
    const root = rootRef.current;
    if (!root || placement.placed.length === 0) return;
    const onClick = (event: MouseEvent) => {
      if (window.getSelection()?.isCollapsed === false) return;
      const hit = placement.placed.find(({ range }) =>
        Array.from(range.getClientRects()).some(
          (rect) =>
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom,
        ),
      );
      if (hit) {
        openRangeRef.current = hit.range;
        setOpen({ threadKey, commentId: hit.view.comment.id });
      }
    };
    root.addEventListener("click", onClick);
    return () => root.removeEventListener("click", onClick);
  }, [placement, rootRef, setOpen, threadKey]);

  // Placement holds the views it measured; render the newest ones for the same comments.
  const fresh = (view: CommentView) =>
    views.find((candidate) => candidate.comment.id === view.comment.id) ?? view;
  const groups = groupCommentMarkers(
    placement.placed.map((item) => ({ ...item, view: fresh(item.view) })),
  );
  // Text that no longer resolves keeps one marker at the top of the message.
  const markers = [
    ...(placement.detached.length > 0
      ? [{ top: 0, views: placement.detached.map(fresh), detached: true }]
      : []),
    ...groups.map((group) => ({
      top: group.top,
      views: group.items.map((item) => item.view),
      detached: false,
    })),
  ];
  const openMarkerIndex = markers.findIndex((marker) =>
    marker.views.some((view) => view.comment.id === openId),
  );
  const openMarker = openMarkerIndex === -1 ? null : markers[openMarkerIndex]!;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tracks the open card's tile and passage geometry as the layout resizes
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root && openId !== null && openMarkerIndex !== -1)
      return observeCardPosition(root, openRangeRef, setCardPosition);
  }, [openId, openMarkerIndex, rootRef]);

  if (views.length === 0) return null;

  const openComment = (view: CommentView) => {
    openRangeRef.current =
      placement.placed.find(({ view: placed }) => placed.comment.id === view.comment.id)?.range ??
      null;
    setOpen({ threadKey, commentId: view.comment.id });
    markRevisionSeen(setSeen, seen, view.comment);
  };
  const close = () => setOpen(null);
  const popOut = (view: CommentView) => popOutComment(view, close);

  return (
    <>
      <div
        aria-label="Comments"
        className="pointer-events-none absolute inset-y-0 right-0 w-5 select-none"
      >
        {markers.map((marker, index) => {
          const updated = marker.views.some((view) => isUnseenRevision(view.comment, seen));
          const allResolved = marker.views.every((view) => view.comment.state === "resolved");
          const active = index === openMarkerIndex;
          const label =
            marker.views.length === 1
              ? `Comment #${marker.views[0]!.number}${updated ? ", updated" : ""}`
              : `${marker.views.length} comments${updated ? ", one updated" : ""}`;
          return (
            <Tooltip key={marker.detached ? "detached" : marker.top}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-comment-marker=""
                    aria-label={label}
                    aria-expanded={active}
                    className={cn(
                      "pointer-events-auto absolute right-0 flex h-4 min-w-4 items-center justify-center gap-0.5 rounded-sm border px-0.5 text-3xs leading-none font-medium tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                      updated
                        ? "border-primary bg-primary text-primary-foreground"
                        : allResolved
                          ? "border-border bg-background text-muted-foreground/70"
                          : active
                            ? "border-primary bg-primary/15 text-primary"
                            : "border-primary/45 bg-background text-primary hover:bg-primary/10",
                    )}
                    style={{ top: marker.top + 2 }}
                    onClick={() => {
                      if (active) {
                        close();
                        return;
                      }
                      const first =
                        marker.views.find((view) => isUnseenRevision(view.comment, seen)) ??
                        marker.views.find((view) => view.comment.state === "open") ??
                        marker.views[0]!;
                      openComment(first);
                    }}
                  >
                    {marker.views.length > 1 ? (
                      marker.views.length
                    ) : (
                      <MessageSquareIcon aria-hidden className="size-2.5" />
                    )}
                  </button>
                }
              />
              <TooltipPopup>{label}</TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
      {openView !== null && openMarker !== null && cardPosition !== null ? (
        <Popover
          open
          onOpenChange={(next, details) => {
            if (next) return;
            // The marker toggles its own card; an outside press on it must not reopen it.
            const target = details.event?.target;
            if (target instanceof Element && target.closest("[data-comment-marker]")) return;
            close();
          }}
        >
          <PopoverPopup
            aria-label={`Comment #${openView.number}`}
            padding="none"
            side={cardPosition.side}
            align={cardPosition.side === "right" ? "start" : "end"}
            sideOffset={CARD_GAP}
            collisionAvoidance={{
              side: cardPosition.side === "right" ? "none" : "flip",
              align: "shift",
              fallbackAxisSide: "none",
            }}
            collisionBoundary={cardPosition.boundary}
            anchor={cardPosition.anchor}
            // The card grows while open (replies, streamed answers, a long draft). Base UI's viewport
            // fixes the positioner at the size measured on open, so the card would run past the window;
            // without it the positioner follows the card and collision handling keeps it on screen.
            keepMounted
            // Opening a card to read it should not put a focus ring on its first control.
            initialFocus={false}
          >
            <CommentCard
              key={openView.comment.id}
              view={openView}
              threadRef={threadRef}
              canOperate={canOperate}
              detached={openMarker.detached}
              updated={isUnseenRevision(openView.comment, seen)}
              position={{
                index: openMarker.views.indexOf(openView),
                count: openMarker.views.length,
              }}
              onStep={(offset) => {
                const next = openMarker.views[openMarker.views.indexOf(openView) + offset];
                if (next) openComment(next);
              }}
              onClose={close}
              onPopOut={() => void popOut(openView)}
            />
          </PopoverPopup>
        </Popover>
      ) : null}
    </>
  );
}
