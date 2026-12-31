import type { LegendListRef } from "@legendapp/list/react";
import type {
  AssistantCitation,
  MessageFollowUp,
  MessageId,
  ScopedThreadRef,
} from "@weave/contracts";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  resolveAssistantCitationRange,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { markdownQuoteSelector } from "~/lib/markdownQuoteSelector";
import { toastManager } from "../ui/toast";
import { observeResize } from "~/lib/observeResize";
import { useMessageBookmarks } from "../reviews/FollowUps";
import { BookmarkPassageHover, type PlacedPassage } from "./BookmarkPassageHover";
import { MessageComments } from "./comments/MessageComments";

const CITATION_PULSE_DURATION_MS = 650;
const CITATION_HIGHLIGHT_HOLD_MS = 1575;
const CITATION_HIGHLIGHT_FADE_MS = 450;
const CITATION_HIGHLIGHT_TOTAL_MS =
  1.5 * CITATION_PULSE_DURATION_MS + CITATION_HIGHLIGHT_HOLD_MS + CITATION_HIGHLIGHT_FADE_MS;
const CITATION_HIGHLIGHT_OPACITY = "--assistant-citation-highlight-opacity";
const CITATION_HIGHLIGHT_PEAK = 0.45;
/**
 * Finds a quote in a message's rendered text. A quote saved against the message's Markdown, as a
 * flagged passage is, is read through that Markdown first, since its text and context keep the
 * markup the rendering drops.
 */
function messageQuote(
  anchor: Parameters<typeof resolveAssistantCitationRange>[1],
  markdown: string | undefined,
) {
  const rendered = markdown === undefined ? null : markdownQuoteSelector(markdown, anchor);
  return (root: HTMLElement) =>
    (rendered && resolveAssistantCitationRange(root, rendered)) ??
    resolveAssistantCitationRange(root, anchor);
}

const COMMENT_HIGHLIGHT_NAME = "weave-assistant-citation-comment";
const BOOKMARK_HIGHLIGHT_NAME = "weave-bookmark";

/**
 * Marks bookmarked passages in one message, finding them again as its text re-renders. Rows
 * mount and unmount in any order, so each change reads the registered highlight afresh rather
 * than holding one another row may have unregistered. `onPlace` receives where each passage now
 * sits, so hovering its text can find its bookmark.
 */
function observeBookmarkedPassages(
  root: HTMLElement,
  bookmarks: ReadonlyArray<MessageFollowUp>,
  markdown: string | undefined,
  onPlace: (placed: ReadonlyArray<PlacedPassage>) => void,
) {
  const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
  if (typeof Highlight === "undefined" || !registry) return () => {};
  const anchored = bookmarks.flatMap((bookmark) =>
    bookmark.anchor ? [{ bookmark, quote: messageQuote(bookmark.anchor, markdown) }] : [],
  );
  let placed: PlacedPassage[] = [];
  const unmark = () => {
    const highlight = registry.get(BOOKMARK_HIGHLIGHT_NAME);
    for (const { range } of placed) highlight?.delete(range);
    if (highlight?.size === 0) registry.delete(BOOKMARK_HIGHLIGHT_NAME);
    placed = [];
  };
  const place = () => {
    unmark();
    placed = anchored.flatMap(({ bookmark, quote }) => {
      const range = quote(root);
      return range ? [{ bookmark, range }] : [];
    });
    onPlace(placed);
    if (placed.length === 0) return;
    const highlight = registry.get(BOOKMARK_HIGHLIGHT_NAME) ?? new Highlight();
    for (const { range } of placed) highlight.add(range);
    registry.set(BOOKMARK_HIGHLIGHT_NAME, highlight);
  };
  place();
  const observer = new MutationObserver(place);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  return () => {
    observer.disconnect();
    unmark();
    onPlace([]);
  };
}

export function observeAssistantCitationCommentSource({
  anchor,
  citation,
  onUnavailable,
}: {
  anchor: AssistantCitationSourceAnchor;
  citation: AssistantCitation;
  onUnavailable: () => void;
}): () => void {
  const { source, range, viewport } = anchor;
  const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
  let highlight: Highlight | null = null;
  let stopped = false;
  const observer = new MutationObserver((records) => {
    if (stopped) return;
    const sourceChanged = records.some((record) => source.contains(record.target));
    validate(sourceChanged);
  });
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    if (!highlight) return;
    highlight.delete(range);
    if (highlight.size === 0 && registry?.get(COMMENT_HIGHLIGHT_NAME) === highlight) {
      registry.delete(COMMENT_HIGHLIGHT_NAME);
    }
  };
  const unavailable = () => {
    if (stopped) return;
    dispose();
    onUnavailable();
  };
  const validate = (sourceChanged: boolean): boolean => {
    if (!source.isConnected || !viewport.contains(source)) {
      unavailable();
      return false;
    }
    if (
      sourceChanged ||
      range.collapsed ||
      !source.contains(range.startContainer) ||
      !source.contains(range.endContainer)
    ) {
      const repaired = resolveAssistantCitationRange(source, citation);
      if (!repaired) {
        unavailable();
        return false;
      }
      range.setStart(repaired.startContainer, repaired.startOffset);
      range.setEnd(repaired.endContainer, repaired.endOffset);
    }
    return true;
  };

  if (!validate(false)) return dispose;
  if (typeof Highlight !== "undefined" && registry) {
    const existing = registry.get(COMMENT_HIGHLIGHT_NAME);
    highlight = existing ?? new Highlight();
    highlight.add(range);
    if (!existing) registry.set(COMMENT_HIGHLIGHT_NAME, highlight);
  }
  observer.observe(viewport, { childList: true, subtree: true, characterData: true });
  return dispose;
}

/** A follow-up jump: the whole message, user or assistant, with no quoted range. */
export type MessageReveal = Pick<AssistantCitation, "environmentId" | "threadId" | "messageId">;

export const isMessageReveal = (
  citation: AssistantCitation | MessageReveal,
): citation is MessageReveal => !("text" in citation);

export interface AssistantCitationRequest {
  citation: AssistantCitation | MessageReveal;
  key: string;
}

/** Navigation owns activation state across virtual row remounts. */
export interface AssistantCitationTarget extends AssistantCitationRequest {
  activationRef: RefObject<{
    scrolled: boolean;
    dismissed: boolean;
    cancelScroll?: () => void;
    pulse?: { startedAt: number; reducedMotion: boolean };
  }>;
  onComplete: () => void;
}

function wholeMessageRange(root: HTMLElement) {
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(root);
  return range;
}

// A longer way crosses rows with no measured height yet, and the glide would swing past its goal
// and back.
const GLIDE_SCREENS = 3;

function observeAssistantCitationSource({
  root,
  itemKey,
  request,
  list,
  markdown,
}: {
  root: HTMLElement;
  itemKey: string;
  request: AssistantCitationTarget;
  list: LegendListRef | null;
  markdown: string | undefined;
}) {
  const activation = request.activationRef.current;
  const quote = isMessageReveal(request.citation) ? null : messageQuote(request.citation, markdown);
  if (activation.dismissed) return;
  const scrollNode = list?.getScrollableNode() ?? root.closest(".messages-timeline-scroll");
  if (!(scrollNode instanceof HTMLElement)) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let highlighted: Highlight | null = null;
  let ownedRange: Range | null = null;
  let selected: { range: Range; snapshot: Range } | null = null;
  let frame: number | null = null;
  let scrolling = false;
  let stopped = false;
  let pulseAnimation: Animation | null = null;
  let canReplaceSelection = !activation.scrolled;
  const ownsSelection = (selection: Selection | null) =>
    selected !== null &&
    selection?.rangeCount === 1 &&
    selection.getRangeAt(0) === selected.range &&
    selected.range.startContainer === selected.snapshot.startContainer &&
    selected.range.startOffset === selected.snapshot.startOffset &&
    selected.range.endContainer === selected.snapshot.endContainer &&
    selected.range.endOffset === selected.snapshot.endOffset;
  const clear = () => {
    if (highlighted && CSS.highlights.get("weave-assistant-citation") === highlighted) {
      CSS.highlights.delete("weave-assistant-citation");
    }
    highlighted = null;
    ownedRange = null;
    const selection = selected ? root.ownerDocument.getSelection() : null;
    if (selected && ownsSelection(selection)) selection?.removeRange(selected.range);
    selected = null;
    delete root.dataset.citationHighlighted;
  };
  const finishHighlight = () => {
    if (stopped) return;
    activation.dismissed = true;
    dispose();
  };
  const highlight = () => {
    frame = null;
    if (stopped || activation.dismissed || !root.isConnected || !scrollNode.contains(root)) {
      clear();
      return;
    }
    if (
      activation.pulse &&
      performance.now() - activation.pulse.startedAt >= CITATION_HIGHLIGHT_TOTAL_MS
    ) {
      finishHighlight();
      return;
    }
    const state = list?.getState();
    if (state) {
      const index = state.indexByKey(itemKey);
      if (index === undefined || !(state.sizeAtIndex(index) > 0)) return;
    }
    const range = quote ? quote(root) : wholeMessageRange(root);
    const rect = (range ?? root).getBoundingClientRect();
    if (rect.height <= 0 || scrollNode.clientHeight <= 0) {
      clear();
      return;
    }
    if (!activation.scrolled) {
      if (!list || !state) {
        const viewport = scrollNode.getBoundingClientRect();
        scrollNode.scrollTop +=
          rect.top - viewport.top - Math.min(120, scrollNode.clientHeight / 3);
      } else {
        if (scrolling) return;
        const scrollRect = scrollNode.getBoundingClientRect();
        const offset = Math.max(
          0,
          Math.min(
            scrollNode.scrollHeight - scrollNode.clientHeight,
            state.scroll + rect.top - scrollRect.top - Math.min(120, scrollNode.clientHeight / 3),
          ),
        );
        if (Math.abs(offset - state.scroll) > 1) {
          scrolling = true;
          const glides =
            !reducedMotion &&
            Math.abs(offset - state.scroll) <= GLIDE_SCREENS * scrollNode.clientHeight;
          void list.scrollToOffset({ offset, animated: glides }).then(
            () => {
              scrolling = false;
              if (!stopped && !activation.dismissed) schedule();
            },
            () => {
              scrolling = false;
              if (stopped || activation.dismissed) return;
              activation.dismissed = true;
              clear();
              request.onComplete();
              toastManager.add({
                type: "warning",
                title: "Could not open the cited response",
                description: "Click the citation to try again.",
              });
            },
          );
          return;
        }
        if (rect.bottom <= scrollRect.top || rect.top >= scrollRect.bottom) return;
      }
      activation.scrolled = true;
      request.onComplete();
      // Rows above can still fill in, such as question cards; the list would hold its first
      // visible row and push this one away. The reader's own scrolling lets go of it.
      list?.anchorVisibleContent({ key: itemKey });
      if (!range) {
        toastManager.add({
          type: "warning",
          title: "The quoted text has changed",
          description: "Showing the source response. The saved quote is unchanged.",
        });
      }
    }
    if (!range) {
      finishHighlight();
      return;
    }
    if (typeof Highlight !== "undefined" && typeof CSS !== "undefined" && CSS.highlights) {
      highlighted = new Highlight(range);
      CSS.highlights.set("weave-assistant-citation", highlighted);
      ownedRange = range;
      root.dataset.citationHighlighted = "true";
    } else {
      const selection = root.ownerDocument.getSelection();
      if (selection && (canReplaceSelection || ownsSelection(selection))) {
        selection.removeAllRanges();
        selection.addRange(range);
        selected = { range: selection.getRangeAt(0), snapshot: range.cloneRange() };
        canReplaceSelection = false;
        ownedRange = range;
        root.dataset.citationHighlighted = "true";
      } else {
        finishHighlight();
        return;
      }
    }
    if (!pulseAnimation) {
      const pulse = (activation.pulse ??= {
        startedAt: performance.now(),
        reducedMotion,
      });
      const at = (milliseconds: number) => milliseconds / CITATION_HIGHLIGHT_TOTAL_MS;
      const holdEnd = at(CITATION_HIGHLIGHT_TOTAL_MS - CITATION_HIGHLIGHT_FADE_MS);
      pulseAnimation = root.animate(
        pulse.reducedMotion
          ? [
              { offset: 0, [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK },
              { offset: holdEnd, [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK },
              { offset: 1, [CITATION_HIGHLIGHT_OPACITY]: 0 },
            ]
          : [
              { offset: 0, [CITATION_HIGHLIGHT_OPACITY]: 0 },
              {
                offset: at(CITATION_PULSE_DURATION_MS * 0.5),
                [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK,
              },
              { offset: at(CITATION_PULSE_DURATION_MS), [CITATION_HIGHLIGHT_OPACITY]: 0 },
              {
                offset: at(CITATION_PULSE_DURATION_MS * 1.5),
                [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK,
              },
              { offset: holdEnd, [CITATION_HIGHLIGHT_OPACITY]: CITATION_HIGHLIGHT_PEAK },
              { offset: 1, [CITATION_HIGHLIGHT_OPACITY]: 0 },
            ],
        { duration: CITATION_HIGHLIGHT_TOTAL_MS, easing: "ease-in-out" },
      );
      pulseAnimation.id = "weave-assistant-citation-pulse";
      pulseAnimation.currentTime = Math.max(0, performance.now() - pulse.startedAt);
      void pulseAnimation.finished.then(finishHighlight, () => {});
    }
  };
  const schedule = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(highlight);
  };
  const observer = new MutationObserver((records) => {
    const rangeMoved =
      ownedRange !== null &&
      (ownedRange.collapsed ||
        !root.contains(ownedRange.startContainer) ||
        !root.contains(ownedRange.endContainer));
    if (rangeMoved) {
      canReplaceSelection ||= selected !== null && ownsSelection(root.ownerDocument.getSelection());
      clear();
    }
    if (
      rangeMoved ||
      records.some(
        (record) =>
          root.contains(record.target) ||
          [...record.addedNodes, ...record.removedNodes].some((node) => node.contains(root)),
      )
    ) {
      schedule();
    }
  });
  observer.observe(scrollNode, { childList: true, characterData: true, subtree: true });
  const stopObservingResize = observeResize([root, scrollNode], schedule);
  const state = list?.getState();
  const unsubscribe = state
    ? [
        state.listenToPosition(itemKey, schedule),
        state.listen("totalSize", schedule),
        state.listen("headerSize", schedule),
      ]
    : [];
  const cancelScroll = () => {
    if (list && scrolling) {
      scrolling = false;
      void list.scrollToOffset({
        // Legend may defer reading the offset until after the user scrolls.
        get offset() {
          return scrollNode.scrollTop;
        },
        animated: false,
      });
    }
  };
  activation.cancelScroll = cancelScroll;
  schedule();
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    cancelScroll();
    pulseAnimation?.cancel();
    if (frame !== null) cancelAnimationFrame(frame);
    observer.disconnect();
    stopObservingResize();
    for (const stop of unsubscribe) stop();
    if (activation.cancelScroll === cancelScroll) delete activation.cancelScroll;
    clear();
  };
  return dispose;
}

export function AssistantCitationSource({
  messageId,
  threadRef,
  itemKey,
  request,
  listRef,
  citable = true,
  bookmarkable = false,
  sideChatSource = false,
  commentable = false,
  markdown,
  children,
}: {
  messageId: MessageId;
  /**
   * The message's Markdown as stored, which flagged passages quote; their offsets and context
   * count its markup.
   */
  markdown?: string;
  /** False for user messages: bookmarks can reveal them, but their text is not quotable. */
  citable?: boolean;
  /** A message the server stores, so it and its passages can be bookmarked. */
  bookmarkable?: boolean;
  sideChatSource?: boolean;
  /** A completed message in a main thread, so its passages take comments. */
  commentable?: boolean;
  threadRef?: ScopedThreadRef;
  itemKey: string;
  request: AssistantCitationTarget | null;
  listRef: RefObject<LegendListRef | null>;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const placedRef = useRef<ReadonlyArray<PlacedPassage>>([]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- observes this message's DOM for a citation reveal request and scrolls the LegendList to it
  useEffect(() => {
    const root = rootRef.current;
    const list = listRef.current;
    if (!root || !request || request.citation.messageId !== messageId) return;
    return observeAssistantCitationSource({ root, itemKey, request, list, markdown });
  }, [itemKey, listRef, markdown, messageId, request]);
  const bookmarks = useMessageBookmarks(bookmarkable ? (threadRef ?? null) : null, messageId);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers this message's bookmarked passages with the CSS highlight registry while it is mounted
  useEffect(() => {
    const root = rootRef.current;
    const passages = bookmarks.filter((bookmark) => bookmark.anchor !== undefined);
    if (!root || passages.length === 0) return;
    return observeBookmarkedPassages(root, passages, markdown, (placed) => {
      placedRef.current = placed;
    });
  }, [bookmarks, markdown]);
  const hasPassages = bookmarks.some((bookmark) => bookmark.anchor !== undefined);

  return (
    <div
      ref={rootRef}
      // The chat lane clips sideways, so the comment gutter lives inside the message's padding.
      className={commentable ? "relative pr-6" : undefined}
      data-side-chat-source={sideChatSource || undefined}
      data-comment-source={commentable ? messageId : undefined}
      data-assistant-citation-source={citable ? messageId : undefined}
      data-bookmark-source={bookmarkable ? messageId : undefined}
      data-assistant-citation-environment={citable ? threadRef?.environmentId : undefined}
      data-assistant-citation-thread={citable ? threadRef?.threadId : undefined}
    >
      {children}
      {threadRef && commentable ? (
        <MessageComments rootRef={rootRef} threadRef={threadRef} messageId={messageId} />
      ) : null}
      {threadRef && hasPassages ? (
        <BookmarkPassageHover
          environmentId={threadRef.environmentId}
          rootRef={rootRef}
          placedRef={placedRef}
          bookmarks={bookmarks}
        />
      ) : null}
    </div>
  );
}
