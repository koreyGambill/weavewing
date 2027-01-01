import { readHtmlRenderContentHeight } from "@weave/shared/htmlRender";

import { isInSideChatPane } from "../../lib/sideChatPane";
import { registerCommands } from "../../shortcuts/dispatcher";
import {
  eventPathContainsSelector,
  TYPE_TO_FOCUS_EDITABLE_SELECTOR,
  TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR,
  TYPE_TO_FOCUS_INTERACTIVE_SELECTOR,
} from "./composerFocusRedirect";
import { resolveTimelineIsAtEnd } from "./MessagesTimeline.logic";
import type { PageScrollKey } from "./pageScrollController";
import { createUpwardScrollDetector, isTimelineScrollTarget } from "./timelineScrollTarget";
import { pageWheelGesture } from "./wheelGesture";

/**
 * Which thread the mounted timeline list opened on. LegendList's
 * initialScrollAtEnd only measures for that thread; once the same list shows
 * another thread the opening no longer applies, even if it later returns.
 */
export type TimelineListOpening =
  | { readonly mounted: false }
  | { readonly mounted: true; readonly identity: string | null };

export function nextListOpening(
  current: TimelineListOpening,
  listMounted: boolean,
  identity: string,
): TimelineListOpening {
  if (!listMounted) return current.mounted ? { mounted: false } : current;
  if (!current.mounted) return { mounted: true, identity };
  if (current.identity !== null && current.identity !== identity) {
    return { mounted: true, identity: null };
  }
  return current;
}

export type TimelineScrollDirection = "up" | "down";

/**
 * One user attempt to move the timeline. Gestures come from the viewport's own
 * listeners; "command" is a UI action that is about to move it (minimap,
 * citation, composer page keys, scroll to end).
 */
export type TimelineNavigation =
  | { readonly source: "wheel"; readonly direction: TimelineScrollDirection }
  | { readonly source: "touch"; readonly direction?: TimelineScrollDirection | undefined }
  | {
      readonly source: "pointer";
      readonly onScrollbar: boolean;
      /** A fold, button or link. Whoever presses text wants to read or select it, so that stays. */
      readonly onControl?: boolean;
    }
  | {
      readonly source: "key";
      readonly key: string;
      readonly direction: TimelineScrollDirection;
      /** The browser's own page step ignores the composer over the last rows; a listener can take it. */
      readonly pageStep?: { readonly key: PageScrollKey; readonly take: () => void };
    }
  | { readonly source: "scroll"; readonly direction?: TimelineScrollDirection | undefined }
  | { readonly source: "selection" }
  | { readonly source: "command"; readonly releasesFollow: boolean };

export interface TimelineViewport {
  readonly scrollNode: HTMLElement;
  /** Every consumer hears the same navigation, in subscription order. */
  readonly subscribe: (listener: (navigation: TimelineNavigation) => void) => () => void;
  readonly navigate: (options: { readonly releasesFollow: boolean }) => void;
  /** Drops input and rebases scroll measurement across thread and layout changes. */
  readonly resetUserScrollIntent: () => void;
  /**
   * Another thread shows. A wheel gesture that began before it, such as trackpad momentum, was not
   * meant for it and does not move it. Other input stays unheard until its first shown frame. That
   * is the first with a row, or, where none is expected, the first with whatever else it holds.
   */
  readonly awaitFirstView: (thread: string, expectsRows: boolean) => void;
  /** Whether the reader can have seen the thread, in whatever place, since `awaitFirstView`. */
  readonly hasBeenSeen: () => boolean;
  /** Whether the reader holds the scrollbar, which reports its press but no movement. */
  readonly scrollbarHeld: () => boolean;
  /**
   * Marks our own scrolling (anchoring a turn, restoring a position) so the
   * upward scroll it causes is not read as the user's. Returns the release.
   */
  readonly holdProgrammaticScroll: () => () => void;
  /** Follow announces letting go, so the list can remember it is reading history. */
  readonly followReleased: () => void;
  readonly onFollowReleased: (listener: () => void) => () => void;
}

const UP_KEYS = new Set(["PageUp", "Home", "ArrowUp"]);
const DOWN_KEYS = new Set(["PageDown", "End", "ArrowDown", " "]);
// Space presses a focused control instead of scrolling.
const SPACE_CONTROL_SELECTOR = `${TYPE_TO_FOCUS_INTERACTIVE_SELECTOR},audio,video`;
// Wide enough for an overlay scrollbar, which takes no layout space (macOS Firefox).
const SCROLLBAR_HIT_PX = 16;
const PRESS_CONTROL_SELECTOR = `${TYPE_TO_FOCUS_INTERACTIVE_SELECTOR},[role="link"]`;
const SCROLLBAR_IDLE_MS = 160;
// A thread in a hidden pane never shows. Past this it hears everything again.
const FIRST_VIEW_MAX_FRAMES = 120;
// With no wheel event for this long, a gesture from before the thread is over, also on a busy page.
const OLD_GESTURE_IDLE_MS = 500;

/** A row can be a button and hold what it opened, which is text to read and not the button. */
function pressesControl(event: PointerEvent): boolean {
  const control = event.target instanceof Element && event.target.closest(PRESS_CONTROL_SELECTOR);
  const opened = event.target instanceof Element && event.target.closest("[data-opened-content]");
  return !!control && !(opened && control.contains(opened));
}

/**
 * Owns the timeline scroll node's input listeners for as long as the node is
 * mounted, and turns them into one navigation signal.
 */
export function attachTimelineViewport(
  scrollNode: HTMLElement,
  onFrameResize?: (frame: HTMLIFrameElement) => void,
  onUserScrollUp?: () => void,
): TimelineViewport & {
  readonly dispose: () => void;
} {
  const listeners = new Set<(navigation: TimelineNavigation) => void>();
  const followReleasedListeners = new Set<() => void>();
  let programmaticHolds = 0;
  let scrollbarIdleTimer: number | undefined;
  let upwardIntent = false;
  let scrollbarPointer: number | undefined;
  // Unlike the intent above, no reset ends it: the reader still holds the scrollbar.
  let heldScrollbarPointer: number | undefined;
  let lastTop = scrollNode.scrollTop;
  let touchY: number | undefined;
  const scrollPosition = () => ({ top: scrollNode.scrollTop, height: scrollNode.scrollHeight });
  const scrolledUp = createUpwardScrollDetector(scrollPosition());
  const resetUserScrollIntent = () => {
    upwardIntent = false;
    scrollbarPointer = undefined;
    touchY = undefined;
    scrolledUp({ ...scrollPosition(), programmatic: true });
  };
  const scheduleScrollIdle = () => {
    window.clearTimeout(scrollbarIdleTimer);
    scrollbarIdleTimer = window.setTimeout(() => {
      scrollNode.removeAttribute("data-timeline-scrolling");
      upwardIntent = false;
    }, SCROLLBAR_IDLE_MS);
  };
  const trackDirection = (direction: TimelineScrollDirection) => {
    if (!onUserScrollUp) return;
    upwardIntent = direction === "up" && programmaticHolds === 0;
    if (upwardIntent) {
      scrolledUp({ ...scrollPosition(), programmatic: true });
      scheduleScrollIdle();
      // Upward input can arrive when the scroll node is already at its top edge.
      onUserScrollUp();
    }
  };
  const emit = (navigation: TimelineNavigation) => {
    for (const listener of listeners) listener(navigation);
  };
  let inputCountsFrom = 0;
  let viewFrame: number | undefined;
  let awaitedThread: string | undefined;
  let rowShownSince = 0;
  let framesAwaited = 0;
  const noteShownRow = () => {
    const row = scrollNode.querySelector("[data-timeline-row-id]");
    const shown = row?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    if (!shown) rowShownSince = Number.POSITIVE_INFINITY;
    else if (rowShownSince === Number.POSITIVE_INFINITY) rowShownSince = performance.now();
  };
  const rowChanges = new MutationObserver(noteShownRow);
  // One for each frame, since a report can come after the next frame is drawn. A frame callback
  // alone is no measure: rows can appear after it, and the next one waits for the costly first paint.
  const frameReports = new Set<IntersectionObserver>();
  const stopAwaitingView = () => {
    if (viewFrame !== undefined) cancelAnimationFrame(viewFrame);
    viewFrame = undefined;
    for (const report of frameReports) report.disconnect();
    frameReports.clear();
    rowChanges.disconnect();
  };
  const noteDrawnFrame = (report: IntersectionObserver, drawn: IntersectionObserverEntry) => {
    report.disconnect();
    // A browser may still deliver the report of a wait that is over.
    if (!frameReports.delete(report)) return;
    // A row can be there by now that this frame did not draw yet.
    if (rowShownSince > drawn.time && framesAwaited < FIRST_VIEW_MAX_FRAMES) return;
    stopAwaitingView();
    inputCountsFrom = drawn.time;
  };
  const awaitFrame = () => {
    framesAwaited += 1;
    // Something around the scroll node can show the row too, which no change in it tells.
    if (rowShownSince > 0) noteShownRow();
    const report = new IntersectionObserver(([drawn]) => {
      if (drawn) noteDrawnFrame(report, drawn);
    });
    report.observe(scrollNode);
    frameReports.add(report);
    viewFrame = requestAnimationFrame(awaitFrame);
  };
  let shownFrom = Number.NEGATIVE_INFINITY;
  let oldGestureTimer: number | undefined;
  const isOldGesture = () => pageWheelGesture.began() < shownFrom;
  // Not passive, which slows scrolling, so it stays only while such a gesture may still go on.
  const holdOldGesture = (event: WheelEvent) => {
    if (event.ctrlKey) return;
    if (!isOldGesture()) {
      stopHoldingOldGesture();
      return;
    }
    if (event.cancelable) event.preventDefault();
    expectOldGesture();
  };
  const stopHoldingOldGesture = () => {
    window.clearTimeout(oldGestureTimer);
    scrollNode.removeEventListener("wheel", holdOldGesture, true);
  };
  const expectOldGesture = () => {
    window.clearTimeout(oldGestureTimer);
    oldGestureTimer = window.setTimeout(stopHoldingOldGesture, OLD_GESTURE_IDLE_MS);
  };
  const awaitFirstView = (thread: string, expectsRows: boolean) => {
    if (thread === awaitedThread) return;
    awaitedThread = thread;
    shownFrom = performance.now();
    if (shownFrom - pageWheelGesture.lastAt() < OLD_GESTURE_IDLE_MS) {
      scrollNode.addEventListener("wheel", holdOldGesture, { capture: true, passive: false });
      expectOldGesture();
    }
    framesAwaited = 0;
    inputCountsFrom = Number.POSITIVE_INFINITY;
    stopAwaitingView();
    rowShownSince = expectsRows ? Number.POSITIVE_INFINITY : 0;
    if (expectsRows) {
      rowChanges.observe(scrollNode, {
        attributeFilter: ["class", "style"],
        childList: true,
        subtree: true,
      });
    }
    awaitFrame();
  };
  const hasBeenSeen = () => {
    // Input can overtake the report of the frame it answers.
    for (const report of frameReports) {
      const [drawn] = report.takeRecords();
      if (drawn) noteDrawnFrame(report, drawn);
    }
    return inputCountsFrom !== Number.POSITIVE_INFINITY;
  };
  const beganBeforeFirstView = (event: Event) =>
    !hasBeenSeen() || event.timeStamp < inputCountsFrom;
  const handleWheel = (event: WheelEvent) => {
    if (beganBeforeFirstView(event) || isOldGesture()) return;
    if (event.ctrlKey || !isTimelineScrollTarget(event.target, scrollNode, event.deltaY, event))
      return;
    const direction = event.deltaY < 0 ? "up" : "down";
    emit({ source: "wheel", direction });
    trackDirection(direction);
  };
  const singleTouchY = (event: TouchEvent) =>
    event.touches.length === 1 ? event.touches[0]?.clientY : undefined;
  const handleTouchStart = (event: TouchEvent) => {
    resetUserScrollIntent();
    touchY = singleTouchY(event);
  };
  const handleTouchMove = (event: TouchEvent) => {
    const previous = touchY;
    touchY = singleTouchY(event);
    if (beganBeforeFirstView(event)) return;
    const delta = previous === undefined || touchY === undefined ? 0 : previous - touchY;
    const scrolls = delta !== 0 && isTimelineScrollTarget(event.target, scrollNode, delta);
    const direction = scrolls ? (delta < 0 ? "up" : "down") : undefined;
    emit({ source: "touch", ...(direction && { direction }) });
    if (direction) trackDirection(direction);
  };
  // Scrollbar drags produce no wheel/touch events. The scroll node's own padding
  // also targets it, so only a press at its trailing edge counts.
  const handlePointerDown = (event: PointerEvent) => {
    const onScrollbar =
      event.target === scrollNode &&
      scrollNode.getBoundingClientRect().right - event.clientX <=
        Math.max(SCROLLBAR_HIT_PX, scrollNode.offsetWidth - scrollNode.clientWidth);
    resetUserScrollIntent();
    if (onScrollbar && event.button === 0) {
      scrollbarPointer = event.pointerId;
      heldScrollbarPointer = event.pointerId;
    }
    emit({ source: "pointer", onScrollbar, ...(pressesControl(event) && { onControl: true }) });
  };
  // Only the reader starts a selection with `selectstart`; one that the app makes comes without it.
  let isSelecting = false;
  const handleSelectStart = () => {
    isSelecting = true;
  };
  const handleSelectionChange = () => {
    const selection = document.getSelection();
    if (!isSelecting || !selection || selection.isCollapsed) return;
    isSelecting = false;
    if (scrollNode.contains(selection.anchorNode)) emit({ source: "selection" });
  };
  // A double-click selects its word before the button is up, and reports that only afterwards.
  const handleSelectEnd = () => {
    handleSelectionChange();
    isSelecting = false;
  };
  let isTabDown = false;
  const handleTabKey = (event: KeyboardEvent) => {
    isTabDown = event.type === "keydown" && event.key === "Tab";
    if (event.type === "keyup") handleSelectEnd();
  };
  // The browser brings what gets the focus into view, without a wheel, touch or scroll key.
  const handleFocusIn = (event: FocusEvent) => {
    if (!isTabDown || !(event.target instanceof Element)) return;
    const { top } = event.target.getBoundingClientRect();
    if (top < scrollNode.getBoundingClientRect().top) emit({ source: "scroll", direction: "up" });
  };
  const handlePointerEnd = (event: PointerEvent) => {
    handleSelectEnd();
    if (scrollbarPointer === event.pointerId) scrollbarPointer = undefined;
    if (heldScrollbarPointer === event.pointerId) heldScrollbarPointer = undefined;
  };
  // Clicking message text can leave DOM focus on body, and keyboard scrolling
  // bypasses wheel and pointer events, so scroll keys are heard app-wide.
  // Body keys belong to the main timeline; a side chat's hears only its own.
  const handleKeyDown = (event: KeyboardEvent, consumed: boolean) => {
    const isSpace = event.key === " ";
    const direction =
      UP_KEYS.has(event.key) || (isSpace && event.shiftKey)
        ? "up"
        : DOWN_KEYS.has(event.key)
          ? "down"
          : null;
    if (
      direction === null ||
      consumed ||
      !(event.target instanceof Node) ||
      (!scrollNode.contains(event.target) &&
        ((event.target !== document.body && event.target !== document.documentElement) ||
          isInSideChatPane(scrollNode))) ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      (event.shiftKey && !isSpace) ||
      eventPathContainsSelector(event, TYPE_TO_FOCUS_EDITABLE_SELECTOR) ||
      (isSpace && eventPathContainsSelector(event, SPACE_CONTROL_SELECTOR)) ||
      document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) ||
      (scrollNode.contains(event.target) &&
        !isTimelineScrollTarget(event.target, scrollNode, direction === "up" ? -1 : 1))
    ) {
      return;
    }
    // With focus on the body, the browser pages whichever area was clicked last.
    const steps =
      scrollNode.contains(event.target) &&
      (isSpace || event.key === "PageUp" || event.key === "PageDown");
    emit({
      source: "key",
      key: event.key,
      direction,
      ...(steps && {
        pageStep: {
          key: direction === "up" ? "PageUp" : "PageDown",
          take: () => event.preventDefault(),
        },
      }),
    });
    trackDirection(direction);
  };
  // Only a frame's input reaches the timeline unseen. Any other unexplained upward move is not
  // the reader's: the browser clamps scrollTop when content briefly shrinks.
  const frameHasInput = () =>
    scrollNode.querySelector("iframe:hover") !== null ||
    (document.activeElement instanceof HTMLIFrameElement &&
      scrollNode.contains(document.activeElement));
  const handleScroll = () => {
    scrollNode.toggleAttribute("data-timeline-scrolling", true);
    scheduleScrollIdle();
    const position = scrollPosition();
    const moved = position.top - lastTop;
    lastTop = position.top;
    if (moved !== 0 && heldScrollbarPointer !== undefined && programmaticHolds === 0)
      emit({ source: "scroll", direction: moved < 0 ? "up" : "down" });
    if (
      scrolledUp({ ...position, programmatic: programmaticHolds > 0 }) &&
      // LegendList updates its scroll state on the next animation frame.
      resolveTimelineIsAtEnd({
        contentLength: position.height,
        scroll: position.top,
        scrollLength: scrollNode.clientHeight,
      }) === false
    ) {
      if (upwardIntent || scrollbarPointer !== undefined) onUserScrollUp?.();
      if (frameHasInput()) emit({ source: "scroll" });
    }
  };
  const handleScrollEnd = () => {
    upwardIntent = false;
  };
  const frameHeights = new WeakMap<HTMLIFrameElement, number>();
  const handleFrameResize = (event: MessageEvent) => {
    const height = readHtmlRenderContentHeight(event.data);
    if (height === undefined) return;
    const frame = [...scrollNode.querySelectorAll("iframe")].find(
      (frame) => frame.contentWindow === event.source,
    );
    if (!frame) return;
    const previous = frameHeights.get(frame);
    frameHeights.set(frame, height);
    if (previous !== undefined && previous !== height && document.activeElement === frame) {
      resetUserScrollIntent();
      emit({ source: "command", releasesFollow: true });
      onFrameResize?.(frame);
    }
  };
  // Run before frame listeners resize rows, so an accordion cannot drag the reader to the end.
  window.addEventListener("message", handleFrameResize, true);
  scrollNode.addEventListener("scroll", handleScroll, { passive: true });
  scrollNode.addEventListener("scrollend", handleScrollEnd, { passive: true });
  scrollNode.addEventListener("wheel", handleWheel, { passive: true });
  scrollNode.addEventListener("touchstart", handleTouchStart, { passive: true });
  scrollNode.addEventListener("touchmove", handleTouchMove, { passive: true });
  scrollNode.addEventListener("pointerdown", handlePointerDown, { passive: true });
  scrollNode.addEventListener("selectstart", handleSelectStart);
  scrollNode.addEventListener("focusin", handleFocusIn);
  document.addEventListener("selectionchange", handleSelectionChange);
  window.addEventListener("keydown", handleTabKey, true);
  window.addEventListener("keyup", handleTabKey, true);
  window.addEventListener("pointerup", handlePointerEnd, true);
  window.addEventListener("pointercancel", handlePointerEnd, true);
  const unregisterKeyDown = registerCommands({}, { observe: handleKeyDown });
  return {
    scrollNode,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    navigate: ({ releasesFollow }) => {
      resetUserScrollIntent();
      emit({ source: "command", releasesFollow });
    },
    resetUserScrollIntent,
    awaitFirstView,
    scrollbarHeld: () => heldScrollbarPointer !== undefined,
    hasBeenSeen,
    holdProgrammaticScroll: () => {
      resetUserScrollIntent();
      programmaticHolds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        programmaticHolds -= 1;
      };
    },
    followReleased: () => {
      for (const listener of followReleasedListeners) listener();
    },
    onFollowReleased: (listener) => {
      followReleasedListeners.add(listener);
      return () => followReleasedListeners.delete(listener);
    },
    dispose: () => {
      stopAwaitingView();
      stopHoldingOldGesture();
      window.removeEventListener("message", handleFrameResize, true);
      scrollNode.removeEventListener("selectstart", handleSelectStart);
      scrollNode.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("selectionchange", handleSelectionChange);
      window.removeEventListener("keydown", handleTabKey, true);
      window.removeEventListener("keyup", handleTabKey, true);
      window.removeEventListener("pointerup", handlePointerEnd, true);
      window.removeEventListener("pointercancel", handlePointerEnd, true);
      listeners.clear();
      followReleasedListeners.clear();
      scrollNode.removeEventListener("scroll", handleScroll);
      scrollNode.removeEventListener("scrollend", handleScrollEnd);
      scrollNode.removeEventListener("wheel", handleWheel);
      scrollNode.removeEventListener("touchstart", handleTouchStart);
      scrollNode.removeEventListener("touchmove", handleTouchMove);
      scrollNode.removeEventListener("pointerdown", handlePointerDown);
      window.clearTimeout(scrollbarIdleTimer);
      scrollNode.removeAttribute("data-timeline-scrolling");
      unregisterKeyDown();
    },
  };
}

/**
 * Whether a navigation can carry the viewport away from the live edge. A spurious
 * release while pinned never re-arms, so streaming stops following. Downward input
 * counts only outside the end band: streaming growth makes isAtEnd flicker false
 * for a frame, and a gesture then must not release follow.
 */
export function navigationReleasesFollow(
  navigation: TimelineNavigation,
  viewport: {
    readonly contentScrollsUp: () => boolean;
    readonly awayFromEnd: () => boolean;
    /** Away by any distance, so not only beyond what still counts as the end. */
    readonly behindEnd: () => boolean;
  },
): boolean {
  switch (navigation.source) {
    case "wheel":
      return navigation.direction === "up" && viewport.contentScrollsUp();
    case "key":
      return navigation.direction === "up" ? viewport.contentScrollsUp() : viewport.awayFromEnd();
    case "pointer":
      if (navigation.onScrollbar) return viewport.contentScrollsUp();
      return !navigation.onControl && viewport.behindEnd();
    case "touch":
      return navigation.direction === "up" ? viewport.contentScrollsUp() : viewport.awayFromEnd();
    case "scroll":
      return navigation.direction !== "down";
    case "selection":
      return true;
    case "command":
      return navigation.releasesFollow;
  }
}

/**
 * Whether the timeline keeps the live end in view; a new turn can be anchored meanwhile. `fold` is
 * the row the list holds since the reader pressed it. If it resumes, the chat followed until then.
 * `atEnd` lasts until the reader heads down to the end. Only then does reaching it follow again.
 */
export type TimelineFollow =
  /** `arrived`: the reader came down to just above the end, where the list does not follow yet. */
  | { readonly mode: "following"; readonly arrived?: true }
  | {
      readonly mode: "released";
      readonly atEnd: boolean;
      readonly fold?: PressedFold & { readonly resumes: boolean };
    };

/** An open fold draws its own row a little lower or higher. Only more than that is the reader. */
const FOLD_MOVED_BEYOND_PX = 40;

/** The row of a fold, as it was drawn when it was pressed. */
interface PressedFold {
  readonly rowId: string;
  readonly top: number;
  readonly height: number;
}

export type TimelineFollowEvent =
  | { readonly type: "foldPressed"; readonly fold: PressedFold; readonly opens: boolean }
  | { readonly type: "navigated" }
  | { readonly type: "followEnd" }
  | { readonly type: "reachedEnd" }
  | { readonly type: "leftEnd" };

export const FOLLOWING: TimelineFollow = { mode: "following" };

export function initialTimelineFollow(followEnd: boolean): TimelineFollow {
  return followEnd ? FOLLOWING : { mode: "released", atEnd: true };
}

export function transitionTimelineFollow(
  state: TimelineFollow,
  event: TimelineFollowEvent,
): TimelineFollow {
  switch (event.type) {
    case "foldPressed": {
      if (state.mode === "following")
        return { mode: "released", atEnd: true, fold: { ...event.fold, resumes: true } };
      // Not every movement sends a signal. Whoever finds the fold elsewhere has moved.
      const { fold } = state;
      const stayed =
        fold?.rowId === event.fold.rowId &&
        Math.abs(fold.top - event.fold.top) <= FOLD_MOVED_BEYOND_PX;
      return {
        mode: "released",
        // A list that still reports the closing before this press has not reached a new end.
        atEnd: state.atEnd || event.opens,
        fold: stayed ? fold : { ...event.fold, resumes: false },
      };
    }
    case "navigated":
      return state.mode === "released" && !state.fold && state.atEnd
        ? state
        : { mode: "released", atEnd: true };
    case "followEnd":
      return FOLLOWING;
    case "reachedEnd":
      return state.mode === "released" && !state.atEnd
        ? { mode: "following", arrived: true }
        : state;
    case "leftEnd":
      return state.mode === "released" && state.atEnd ? { ...state, atEnd: false } : state;
  }
}
