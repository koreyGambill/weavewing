import type { LegendListRef } from "@legendapp/list/react";
import { observeResize } from "~/lib/observeResize";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { RememberedTimelinePosition } from "./timelineScrollAnchoring";
import { noteThreadOpening } from "./timelineOpeningNotes";
import type { TimelineNavigation, TimelineViewport } from "./timelineViewport";

// A streaming reply moves the end every frame, so the target may never hold
// still. Past this many frames the list's own end maintenance takes over.
const SETTLE_MAX_FRAMES = 60;

/**
 * Index and end scrolling start from estimated row sizes, so they can stop
 * short of a tall row. Corrects against the DOM until the viewport holds the
 * target for two layout frames, the frame budget runs out, the caller cancels,
 * or the target disappears.
 */
export function settleListScroll(
  list: Pick<LegendListRef, "getScrollableNode" | "scrollToOffset">,
  target: (element: HTMLElement) => number | undefined,
  isCancelled: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    let stableFrames = 0;
    let frames = 0;
    const reconcile = () => {
      if (isCancelled()) return resolve();
      const element = list.getScrollableNode();
      const offset = element ? target(element) : undefined;
      frames += 1;
      if (!element || offset === undefined || frames > SETTLE_MAX_FRAMES) return resolve();
      if (Math.abs(element.scrollTop - offset) > 1) {
        stableFrames = 0;
        void list.scrollToOffset({ offset, animated: false }).then(() => {
          requestAnimationFrame(reconcile);
        });
        return;
      }
      stableFrames += 1;
      if (stableFrames >= 2) resolve();
      else requestAnimationFrame(reconcile);
    };
    requestAnimationFrame(reconcile);
  });
}

const LANDINGS_MAX = 10;

/**
 * Lands on the target again when measured row heights have moved the rows. A resize observer runs
 * once the frame is laid out and before it is painted, so the place the estimates gave is never
 * shown, and the list builds no rows for a place it only passes through.
 */
function landBeforePaint(
  list: Pick<LegendListRef, "scrollToOffset">,
  element: HTMLElement,
  target: (element: HTMLElement) => number | undefined,
): { readonly latest: () => Promise<void> | undefined; readonly stop: () => void } {
  let landings = 0;
  let latest: Promise<void> | undefined;
  let queuedOffset: number | undefined;
  const land = () => {
    const offset = target(element);
    if (offset === undefined || Math.abs(element.scrollTop - offset) <= 1) return;
    // Asking for the same place again would only restart the list's wait.
    if (offset === queuedOffset) return;
    landings += 1;
    if (landings > LANDINGS_MAX) return;
    const from = element.scrollTop;
    const landed = list.scrollToOffset({ offset, animated: false });
    latest = landed;
    if (element.scrollTop !== from) {
      queuedOffset = undefined;
      // Rows this landing mounts are measured by now, still ahead of the paint.
      queueMicrotask(land);
      return;
    }
    // The list holds a landing back while new rows settle.
    queuedOffset = offset;
    void landed.then(() => {
      if (latest === landed) queuedOffset = undefined;
    });
  };
  const content = element.firstElementChild;
  const unobserve = content ? observeResize(content, land) : undefined;
  return {
    latest: () => latest,
    stop: () => {
      landings = LANDINGS_MAX;
      unobserve?.();
    },
  };
}

export const measuredEndOffset = (element: HTMLElement) =>
  element.scrollHeight - element.clientHeight;

// The list's own opening scroll is over by the first look, also on a slow machine by the second.
const OPENING_CHECKS_MS = [500, 2_000];

/** What the timeline knows of a thread's opening, for the note about one that went wrong. */
export type TimelineOpeningState = Pick<
  Parameters<typeof noteThreadOpening>[0],
  | "rows"
  | "listLoaded"
  | "remembered"
  | "rememberedOffset"
  | "rememberedRowFound"
  | "restoring"
  | "following"
  | "find"
  | "citation"
  | "working"
  | "moreHistory"
>;

const inputName = (navigation: TimelineNavigation) =>
  "direction" in navigation ? `${navigation.source} ${navigation.direction}` : navigation.source;

/**
 * Looks after a thread that opens at its end: should the list have stopped more than a screen short
 * of it, whatever the reason, this scrolls there. Any input or command of the reader ends it. Each
 * opening that did not reach the end by itself leaves one note.
 */
export function ensureTimelineOpensAtEnd(
  list: LegendListRef,
  viewport: TimelineViewport,
  followsEnd: () => boolean,
  describe: () => TimelineOpeningState,
): () => void {
  const openedAt = performance.now();
  let cancelled = false;
  let noted = false;
  let input = "none";
  const unsubscribe = viewport.subscribe((navigation) => {
    if (!cancelled) input = inputName(navigation);
    cancelled = true;
  });
  const look = (element: HTMLElement) => ({
    fromEnd: Math.round(measuredEndOffset(element) - element.scrollTop),
    scrollTop: Math.round(element.scrollTop),
    listScroll: Math.round(list.getState().scroll),
    contentHeight: element.scrollHeight,
    viewHeight: element.clientHeight,
    drawnRows: element.querySelectorAll("[data-timeline-row-id]").length,
  });
  const note = (
    outcome: Parameters<typeof noteThreadOpening>[0]["outcome"],
    seen: ReturnType<typeof look>,
    afterMs: number,
    fromEndNow: number,
  ) => {
    if (noted) return;
    noted = true;
    noteThreadOpening({ outcome, afterMs, fromEndNow, input, ...seen, ...describe() });
  };
  const check = (last: boolean) => {
    const element = list.getScrollableNode();
    if (!element) return;
    const seen = look(element);
    if (seen.fromEnd <= seen.viewHeight) return;
    const afterMs = Math.round(performance.now() - openedAt);
    if (cancelled || !followsEnd()) {
      // A place chosen on purpose is seldom the very top.
      if (last && (cancelled || seen.scrollTop <= 1))
        note(cancelled ? "reader-moved" : "other-place", seen, afterMs, seen.fromEnd);
      return;
    }
    void Promise.resolve(list.scrollToEnd({ animated: false }))
      .then(() => settleListScroll(list, measuredEndOffset, () => cancelled || !followsEnd()))
      .then(() => {
        const { fromEnd } = look(element);
        const outcome = fromEnd <= seen.viewHeight ? "corrected" : "still-away";
        note(outcome, seen, afterMs, fromEnd);
      });
  };
  const timers = OPENING_CHECKS_MS.map((ms, index) =>
    setTimeout(() => check(index === OPENING_CHECKS_MS.length - 1), ms),
  );
  return () => {
    cancelled = true;
    unsubscribe();
    for (const timer of timers) clearTimeout(timer);
  };
}

/**
 * Scrolls a newly shown thread back to where the user left it, or to its end,
 * and reports the thread positioned once the saved row settles. Any navigation
 * on the viewport cancels it where it is. Returns the cancel for the
 * operation's owner.
 */
export function startTimelinePositionRestore({
  list,
  viewport,
  listIdentityKey,
  listOpenedOn,
  rememberedPosition: position,
  citationPending,
  releaseForFind,
  onPositioned,
  onAbandoned,
}: {
  readonly list: LegendListRef;
  readonly viewport: TimelineViewport;
  readonly listIdentityKey: string;
  /** The identity the mounted list opened on, until it shows another; see nextListOpening. */
  readonly listOpenedOn: string | null;
  readonly rememberedPosition: RememberedTimelinePosition | undefined;
  readonly citationPending: boolean;
  /**
   * Find was open when the list started showing the thread. Opening find is
   * navigation, so follow lets go; the thread still opens where it was left,
   * and MessagesTimeline holds find's reveal until this reports it positioned.
   */
  readonly releaseForFind: boolean;
  readonly onPositioned: (identity: string) => void;
  /** The reader or a command took over. The thread is positioned wherever it stands. */
  readonly onAbandoned: (identity: string) => void;
}): () => void {
  if (citationPending) {
    // The citation scroll owns positioning once the list has mounted.
    onPositioned(listIdentityKey);
    return () => {};
  }
  let cancelled = false;
  const rows = list.getState().data as ReadonlyArray<MessagesTimelineRow>;
  const index = position ? rows.findIndex((row) => row.id === position.rowId) : -1;
  // A saved row can be gone, such as a step of a turn that has folded since. The old offset would
  // then be any place, also the very top, so the thread opens at its end.
  const restoresRow = position?.atEnd === false && index >= 0;
  // Reading history or finding: follow lets go before the restore claims the viewport.
  if (restoresRow || releaseForFind) viewport.navigate({ releasesFollow: true });
  const releaseScrollHold = viewport.holdProgrammaticScroll();
  const savedRowOffset = (element: HTMLElement) => {
    if (!position) return undefined;
    const state = list.getState();
    const rowIndex = state.indexByKey(position.rowId);
    const row = rowIndex === undefined ? undefined : state.elementAtIndex(rowIndex);
    if (!row) return undefined;
    return Math.max(
      0,
      Math.min(
        element.scrollTop +
          row.getBoundingClientRect().top -
          element.getBoundingClientRect().top +
          position.offsetWithinRow,
        measuredEndOffset(element),
      ),
    );
  };
  const landing = restoresRow
    ? landBeforePaint(list, viewport.scrollNode, savedRowOffset)
    : undefined;
  const stop = () => {
    cancelled = true;
    landing?.stop();
    releaseScrollHold();
    unsubscribe();
  };
  const unsubscribe = viewport.subscribe(() => {
    if (cancelled) return;
    abandon();
    onAbandoned(listIdentityKey);
  });
  const finish = () => {
    stop();
    onPositioned(listIdentityKey);
  };
  // initialScrollAtEnd measured the end when the list opened there; scrollToEnd would replace that
  // with an estimate.
  const openedAtEnd = listOpenedOn === listIdentityKey && position?.atEnd !== false;
  const scrolling = restoresRow
    ? list.scrollToIndex({
        index,
        animated: false,
        viewPosition: 0,
        viewOffset: -position.offsetWithinRow,
      })
    : openedAtEnd
      ? undefined
      : list.scrollToEnd({ animated: false });
  const settlesAtEnd = !restoresRow && scrolling !== undefined;
  // The list can hold a request back, and would carry it out after the reader has moved on or
  // another thread shows. Without a request of this restore, the list's own opening scroll goes on.
  function abandon() {
    if (cancelled) return;
    stop();
    if (scrolling !== undefined) list.cancelScroll();
  }
  void Promise.resolve(scrolling).then(async () => {
    if (cancelled) return;
    if (settlesAtEnd) {
      await settleListScroll(list, measuredEndOffset, () => cancelled);
    } else if (landing) {
      // Keep the saved row mounted until its measured position and the DOM agree. A landing the list
      // still holds back would otherwise pull the reader to an old offset after the restore.
      for (;;) {
        const landed = landing.latest();
        await landed;
        await settleListScroll(list, savedRowOffset, () => cancelled);
        if (cancelled || landing.latest() === landed) break;
      }
    }
    if (!cancelled) finish();
  });
  return abandon;
}
