import { useStableCallback } from "../../hooks/useStableCallback";
import { type MessageId, type RunId } from "@weave/contracts";
import { CHAT_LIST_ANCHOR_OFFSET } from "@weave/shared/chatList";
import {
  type SetStateAction,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type LegendListRef } from "@legendapp/list/react";
import {
  CHAT_TIMELINE_ANCHOR_OFFSET,
  timelineContentOverflowsViewport,
  readTimelinePosition,
  observeTimelineRun,
  type TimelineRunObservation,
} from "./timelineScrollAnchoring";
import { createPageScrollController, type PageScrollKey } from "./pageScrollController";
import {
  FOLLOWING,
  initialTimelineFollow,
  navigationReleasesFollow,
  transitionTimelineFollow,
  type TimelineFollow,
  type TimelineFollowEvent,
  type TimelineNavigation,
  type TimelineViewport,
} from "./timelineViewport";
import { resolveTimelineIsAtEnd, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import { measuredEndOffset, settleListScroll } from "./useTimelinePositionRestore";
import {
  releaseChatTimelineAnchor,
  shouldReleaseTimelineAnchorForToolActivity,
} from "../ChatView.logic";
import type { Dispatch, RefObject } from "react";
import type { ThreadStructure } from "@weave/client-runtime/state/shell";
import type { deriveThreadActivityRun } from "@weave/client-runtime/state/thread-execution";
import type { EnvironmentThreadStatus } from "@weave/client-runtime/state/threads";
import type { TimelineEntry } from "../../session-logic";

/** A list that stands still away from its end for one look has stopped. While the chat follows, it
 * takes eight: on a slow computer the list stands still for a while and then goes on. */
const LOOKS_WHILE_FOLLOWING = 8;
const END_WATCH_MS = 250;
/** The list measures a changed row within a few frames. Past this, it measures something else. */
const SETTLE_FRAMES = 30;
/** How far a list at rest can stand from its end, on a zoomed page. */
const REST_OFF_END_PX = 2;

interface TimelineAnchor {
  readonly threadKey: string | null;
  readonly messageId: MessageId | null;
}

/** One visit to a thread; a switch starts a new one from the remembered position. */
interface TimelineFollowVisit {
  readonly threadKey: string | null;
  readonly followEnd: boolean;
}

/**
 * Scroll bookkeeping that belongs to one visit. Handlers fetch it for the
 * current visit, so a thread switch leaves the old one behind instead of
 * resetting it.
 */
function createVisitScrollState(visit: TimelineFollowVisit) {
  return {
    visit,
    endWatch: null as number | null,
    foldFrame: null as number | null,
    positionedAnchor: null as MessageId | null,
    settledAnchor: null as MessageId | null,
    releaseAnchorScrollHold: null as (() => void) | null,
    pendingAnchorScrollRestore: null as {
      readonly messageId: MessageId;
      readonly offset: number;
    } | null,
    anchorScrollRestoreFrame: null as number | null,
  };
}
type VisitScrollState = ReturnType<typeof createVisitScrollState>;

const pressedFold = (follow: TimelineFollow) =>
  follow.mode === "released" ? follow.fold : undefined;

function stopAnchorPositioning(scroll: VisitScrollState) {
  scroll.positionedAnchor = null;
  scroll.settledAnchor = null;
  scroll.releaseAnchorScrollHold?.();
  scroll.releaseAnchorScrollHold = null;
}

/** Whether the list still shows the anchored message; a thread switch replaces its data. */
function listShowsMessage(list: LegendListRef | null, messageId: MessageId): boolean {
  const rows = list?.getState().data as ReadonlyArray<MessagesTimelineRow> | undefined;
  return rows?.some((row) => row.kind === "message" && row.message.id === messageId) === true;
}

/**
 * The follow mode, read by scroll listeners at event time and by render
 * through useSyncExternalStore. State recorded for an earlier visit is
 * discarded, so a thread switch needs no reset step.
 */
function createTimelineFollowStore() {
  let snapshot: { readonly visit: TimelineFollowVisit | null; readonly follow: TimelineFollow } = {
    visit: null,
    follow: FOLLOWING,
  };
  const listeners = new Set<() => void>();
  // Page keys read the overlay at keypress time; it changes no rendered state.
  let composerOverlay: HTMLElement | null = null;
  const read = (visit: TimelineFollowVisit) =>
    snapshot.visit === visit ? snapshot.follow : initialTimelineFollow(visit.followEnd);
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => snapshot,
    read,
    /** Ref callback for the composer overlay. */
    attachComposerOverlay: (element: HTMLElement | null) => {
      composerOverlay = element;
    },
    readComposerOverlayHeight: () => composerOverlay?.getBoundingClientRect().height ?? 0,
    dispatch: (visit: TimelineFollowVisit, event: TimelineFollowEvent) => {
      const before = read(visit);
      const after = transitionTimelineFollow(before, event);
      if (snapshot.visit !== visit || after !== snapshot.follow) {
        snapshot = { visit, follow: after };
        for (const listener of listeners) listener();
      }
      return { before, after };
    },
  };
}

function sameRunObservation(
  next: TimelineRunObservation,
  previous: TimelineRunObservation | null,
): boolean {
  return (
    previous !== null &&
    next.threadKey === previous.threadKey &&
    next.hydrated === previous.hydrated &&
    next.runId === previous.runId
  );
}

interface TimelineFollowInput {
  readonly legendListRef: RefObject<LegendListRef | null>;
  readonly composerTimelineInset: number;
  readonly routeThreadKey: string;
  readonly scrollPositionKey?: string | undefined;
  readonly activeThreadKey: string | null;
  readonly isServerThread: boolean;
  readonly serverProjection: ThreadStructure | null;
  readonly threadStatus: EnvironmentThreadStatus;
  readonly activeActivityRun: ReturnType<typeof deriveThreadActivityRun>;
  readonly activeRunningTurnId: RunId | null;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly timelineAnchorMessageId: MessageId | null;
  readonly setTimelineAnchor: Dispatch<SetStateAction<TimelineAnchor>>;
}

/**
 * Keeps the timeline following the live end, anchoring a newly sent turn near
 * the top, and letting the user scroll away. Follow lives in a store the
 * viewport's navigation signal writes, so a scroll gesture does not re-render
 * ChatView unless the follow mode flips.
 */
export function useTimelineFollow(input: TimelineFollowInput) {
  const {
    legendListRef,
    composerTimelineInset,
    routeThreadKey,
    scrollPositionKey,
    activeThreadKey,
    isServerThread,
    serverProjection,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    setTimelineAnchor,
  } = input;
  const [visitState, setVisit] = useState<TimelineFollowVisit>({
    threadKey: activeThreadKey,
    followEnd:
      scrollPositionKey === undefined || readTimelinePosition(scrollPositionKey)?.atEnd !== false,
  });
  let visit = visitState;
  if (visit.threadKey !== activeThreadKey) {
    visit = {
      threadKey: activeThreadKey,
      followEnd: readTimelinePosition(scrollPositionKey ?? routeThreadKey)?.atEnd !== false,
    };
    setVisit(visit);
  }
  // Keyed by visit, so a pill decision from the previous thread (a pending
  // debounce) never shows here.
  const [pill, setPill] = useState<{ readonly visit: TimelineFollowVisit; readonly show: boolean }>(
    { visit, show: false },
  );
  const showScrollToBottom = pill.visit === visit ? pill.show : !visit.followEnd;
  // Called on every streamed chunk while following; an unchanged pill must
  // bail out instead of re-rendering ChatView.
  const setShowScrollToBottom = (show: boolean) =>
    setPill((current) =>
      current.visit === visit && current.show === show ? current : { visit, show },
    );
  const [followStore] = useState(createTimelineFollowStore);
  const followSnapshot = useSyncExternalStore(followStore.subscribe, followStore.snapshot);
  const follow =
    followSnapshot.visit === visit ? followSnapshot.follow : initialTimelineFollow(visit.followEnd);
  const timelineLiveFollowEnabled = follow.mode === "following";
  const readFollow = () => followStore.read(visit);
  // Async settles outlive their render; this reads the visit shown now.
  const readCurrentFollow = useStableCallback(readFollow);
  const isTimelineAtLogicalEnd = () => {
    const current = readFollow();
    return (
      resolveTimelineIsAtEnd(legendListRef.current?.getState()) ??
      (current.mode === "following" || current.atEnd)
    );
  };
  const visitScrollRef = useRef<VisitScrollState | null>(null);
  /** Only from handlers: the bookkeeping of the visit they run in. */
  const visitScroll = () => {
    if (visitScrollRef.current?.visit !== visit) {
      visitScrollRef.current = createVisitScrollState(visit);
    }
    return visitScrollRef.current;
  };
  const hideScrollToBottom = () => {
    const scroll = visitScroll();
    window.clearTimeout(scroll.endWatch ?? undefined);
    scroll.endWatch = null;
    setShowScrollToBottom(false);
  };
  /**
   * Shows the way to the end unless the list gets there or is on its way, whatever the chat believes:
   * a fault in following must not leave the reader behind without a word.
   */
  const watchEnd = (looks = 1) => {
    const scroll = visitScroll();
    if (scroll.endWatch !== null) return;
    const from = legendListRef.current?.getState().scroll ?? 0;
    const look = () => {
      if (scroll.endWatch !== timer) return;
      scroll.endWatch = null;
      const state = legendListRef.current?.getState();
      if (visitScrollRef.current !== scroll || resolveTimelineIsAtEnd(state) !== false) return;
      if (state!.scroll > from + 1) watchEnd();
      else if (readCurrentFollow().mode === "following" && looks < LOOKS_WHILE_FOLLOWING)
        watchEnd(looks + 1);
      else setPill({ visit: scroll.visit, show: true });
    };
    // In a frame, because a window in the background draws none, and the list cannot move there.
    const timer = window.setTimeout(() => requestAnimationFrame(look), END_WATCH_MS);
    scroll.endWatch = timer;
  };
  // The anchor whose list position LegendList reported ready; until then a
  // newly started run must not re-anchor.
  const [laidOutAnchor, setLaidOutAnchor] = useState<MessageId | null>(null);
  const anchorPending =
    timelineAnchorMessageId !== null && laidOutAnchor !== timelineAnchorMessageId;
  const viewportRef = useRef<TimelineViewport | null>(null);
  const releaseFollowForNavigation = () => {
    const { before } = followStore.dispatch(visit, { type: "navigated" });
    if (before.mode === "following") viewportRef.current?.followReleased();
    const scroll = visitScroll();
    stopAnchorPositioning(scroll);
    scroll.pendingAnchorScrollRestore = null;
    if (scroll.anchorScrollRestoreFrame !== null) {
      cancelAnimationFrame(scroll.anchorScrollRestoreFrame);
      scroll.anchorScrollRestoreFrame = null;
    }
    if (before.mode === "following") legendListRef.current?.cancelScroll();
  };

  // A run that starts while the live end is followed anchors its user message
  // near the top, unless the previous anchor has not been laid out yet.
  const [observedRun, setObservedRun] = useState<TimelineRunObservation | null>(null);
  const dispatchedUserItem =
    observedRun?.hydrated &&
    observedRun.threadKey === activeThreadKey &&
    activeActivityRun !== null &&
    observedRun.runId !== activeActivityRun.runId
      ? serverProjection?.visibleTurnItems.find(
          (row) => row.item.type === "user_message" && row.item.runId === activeActivityRun.runId,
        )
      : undefined;
  const runObservation = observeTimelineRun(observedRun, {
    threadKey: activeThreadKey,
    hydrated: !isServerThread || (serverProjection !== null && threadStatus === "live"),
    runId: activeActivityRun?.runId ?? null,
    queued: activeActivityRun?.status === "queued",
    messageId:
      dispatchedUserItem?.item.type === "user_message" ? dispatchedUserItem.item.messageId : null,
  });
  if (!sameRunObservation(runObservation.observation, observedRun)) {
    setObservedRun(runObservation.observation);
    const startedRunAnchor = runObservation.anchorMessageId;
    if (startedRunAnchor !== null && !anchorPending && timelineLiveFollowEnabled) {
      setShowScrollToBottom(false);
      setTimelineAnchor({ threadKey: activeThreadKey, messageId: startedRunAnchor });
    }
  }
  const timelineRealContentOverflowsViewport = () =>
    timelineContentOverflowsViewport(legendListRef.current?.getState(), {
      composerInset: composerTimelineInset,
      anchorOffset: CHAT_TIMELINE_ANCHOR_OFFSET,
    });
  const pageScrollControllerRef = useRef<ReturnType<typeof createPageScrollController> | null>(
    null,
  );
  const handlePageScrollStart = useStableCallback((key: PageScrollKey) => {
    if ((key === "PageUp" && timelineRealContentOverflowsViewport()) || !isTimelineAtLogicalEnd()) {
      // Through the viewport, so a running position restore stops too.
      viewportRef.current?.navigate({ releasesFollow: true });
    }
  });
  const onComposerPageScrollKeyDown = (key: PageScrollKey) => {
    pageScrollControllerRef.current?.handleKeyDown(key);
  };
  const onComposerPageScrollKeyDownStable = useStableCallback(onComposerPageScrollKeyDown);
  const onComposerPageScrollKeyUp = (key: string) => {
    pageScrollControllerRef.current?.handleKeyUp(key);
  };
  const onComposerPageScrollKeyUpStable = useStableCallback(onComposerPageScrollKeyUp);
  const onComposerPageScrollRelease = () => {
    pageScrollControllerRef.current?.releaseActiveKey();
  };
  const onComposerPageScrollReleaseStable = useStableCallback(onComposerPageScrollRelease);
  const [endRequest, setEndRequest] = useState<{ readonly animated: boolean } | null>(null);
  // The list takes a request to follow only once it knows that it may, and the anchored end space
  // must be gone before the scroll measures. Both come with the commit.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the list after the commit that lets it follow
  useLayoutEffect(() => {
    const list = legendListRef.current;
    // The way to a loaded row can have begun since.
    if (!endRequest || !list || readCurrentFollow().mode !== "following") return;
    void Promise.resolve(
      list.scrollToEnd?.({
        animated:
          endRequest.animated && !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      }),
    ).then(() =>
      settleListScroll(
        list,
        measuredEndOffset,
        () => readCurrentFollow().mode !== "following" || legendListRef.current !== list,
      ),
    );
  }, [endRequest, legendListRef, readCurrentFollow]);
  const followToEnd = (animated: boolean) => {
    followStore.dispatch(visit, { type: "followEnd" });
    hideScrollToBottom();
    setTimelineAnchor(releaseChatTimelineAnchor);
    setEndRequest({ animated });
  };
  const scrollToEnd = (animated: boolean = false) => {
    // Stops a running position restore; follow itself is re-armed after it.
    viewportRef.current?.navigate({ releasesFollow: false });
    followToEnd(animated);
  };
  const scrollToEndStable = useStableCallback(scrollToEnd);
  // Nobody asked to go there, so the chat still returns to a row that is loading.
  const keepAtEnd = useStableCallback(() => followToEnd(false));
  // The list does not follow footer layout, so the resting composer cannot scroll it. Growth
  // above the composer (a new notice) would cover the last rows instead.
  const followedInsetRef = useRef(composerTimelineInset);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the list after its bottom inset grows
  useLayoutEffect(() => {
    const grew = composerTimelineInset > followedInsetRef.current;
    followedInsetRef.current = composerTimelineInset;
    if (grew && readCurrentFollow().mode === "following") keepAtEnd();
  }, [composerTimelineInset, keepAtEnd, readCurrentFollow]);

  const handleNavigation = (navigation: TimelineNavigation) => {
    // The browser scrolls to the end it knows, before the last rows are measured, and stops short.
    if (navigation.source === "key" && navigation.key === "End") {
      scrollToEndStable();
      return;
    }
    if (navigation.source === "key" && navigation.pageStep) {
      navigation.pageStep.take();
      onComposerPageScrollKeyDownStable(navigation.pageStep.key);
      return;
    }
    // A press alone moves nothing, and it can be the one that closes the fold.
    if (navigation.source === "pointer" && !navigation.onScrollbar && pressedFold(readFollow()))
      return;
    const awayFromEnd = () => resolveTimelineIsAtEnd(legendListRef.current?.getState()) === false;
    const releases = navigationReleasesFollow(navigation, {
      contentScrollsUp: timelineRealContentOverflowsViewport,
      awayFromEnd,
      behindEnd: () => (legendListRef.current?.getState().distanceFromEnd ?? 0) > REST_OFF_END_PX,
    });
    if (releases) releaseFollowForNavigation();
    // Only the reader leads back to the end, by going down. A press on the scrollbar or a command
    // does not say where it goes, so what counts is that it starts away from the end.
    const direction = "direction" in navigation ? navigation.direction : undefined;
    const canGoDown =
      navigation.source === "command" ||
      (navigation.source === "pointer" && navigation.onScrollbar);
    if (direction === "down" || (canGoDown && awayFromEnd()))
      followStore.dispatch(visit, { type: "leftEnd" });
  };
  const handleNavigationStable = useStableCallback(handleNavigation);
  /**
   * Attached by the timeline's list ref callback, so follow hears the
   * viewport's navigation exactly as long as the scroll node exists.
   */
  const attachTimelineViewport = (viewport: TimelineViewport) => {
    viewportRef.current = viewport;
    const unsubscribe = viewport.subscribe(handleNavigationStable);
    const controller = createPageScrollController({
      getContainer: () => viewport.scrollNode,
      getScrollPaddingBottomPx: followStore.readComposerOverlayHeight,
      onScrollStart: handlePageScrollStart,
    });
    pageScrollControllerRef.current = controller;
    const releasePageKey = (event: KeyboardEvent) => {
      if (event.key === " " || event.key === "PageUp" || event.key === "PageDown")
        controller.releaseActiveKey();
    };
    window.addEventListener("keyup", releasePageKey, true);
    window.addEventListener("blur", controller.releaseActiveKey);
    return () => {
      unsubscribe();
      window.removeEventListener("keyup", releasePageKey, true);
      window.removeEventListener("blur", controller.releaseActiveKey);
      controller.dispose();
      if (pageScrollControllerRef.current === controller) pageScrollControllerRef.current = null;
      if (viewportRef.current === viewport) viewportRef.current = null;
      const scroll = visitScrollRef.current;
      scroll?.releaseAnchorScrollHold?.();
      if (scroll) scroll.releaseAnchorScrollHold = null;
    };
  };

  const onTimelineAnchorReady = (messageId: MessageId, anchorIndex: number) => {
    setLaidOutAnchor(messageId);
    const scroll = visitScroll();
    if (scroll.positionedAnchor === messageId) {
      return;
    }
    stopAnchorPositioning(scroll);
    scroll.positionedAnchor = messageId;
    // The positioning scroll moves up when the anchor sits above the view.
    const releaseHold = viewportRef.current?.holdProgrammaticScroll() ?? (() => {});
    scroll.releaseAnchorScrollHold = releaseHold;
    const isPositioning = () =>
      scroll.positionedAnchor === messageId && listShowsMessage(legendListRef.current, messageId);
    // Releasing is idempotent, so an attempt that is no longer current (the
    // thread switched, the user navigated) always lets go of its own hold.
    const abandon = () => {
      releaseHold();
      if (scroll.positionedAnchor === messageId) stopAnchorPositioning(scroll);
    };
    const positionAnchor = (remainingAttempts: number) => {
      requestAnimationFrame(() => {
        if (!isPositioning()) {
          abandon();
          return;
        }
        const list = legendListRef.current;
        if (!list) {
          if (remainingAttempts > 0) {
            positionAnchor(remainingAttempts - 1);
          } else {
            abandon();
          }
          return;
        }
        // LegendList waits for queued layout and the animation before resolving.
        void list
          .scrollToIndex({
            index: anchorIndex,
            animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
            viewPosition: 0,
            viewOffset: CHAT_LIST_ANCHOR_OFFSET,
          })
          .then(() => {
            if (legendListRef.current === list && isPositioning()) {
              scroll.settledAnchor = messageId;
              releaseHold();
              scroll.releaseAnchorScrollHold = null;
            } else {
              abandon();
            }
          });
      });
    };
    requestAnimationFrame(() => positionAnchor(12));
  };
  const onTimelineAnchorReadyStable = useStableCallback(onTimelineAnchorReady);
  const onTimelineAnchorSizeChanged = (messageId: MessageId) => {
    const scroll = visitScroll();
    if (scroll.settledAnchor !== messageId || readFollow().mode === "following") {
      return;
    }
    const scrollOffset = legendListRef.current?.getState().scroll;
    if (scrollOffset === undefined) {
      return;
    }
    if (scroll.pendingAnchorScrollRestore === null) {
      scroll.pendingAnchorScrollRestore = { messageId, offset: scrollOffset };
    }
    if (scroll.anchorScrollRestoreFrame !== null) {
      return;
    }
    scroll.anchorScrollRestoreFrame = requestAnimationFrame(() => {
      scroll.anchorScrollRestoreFrame = null;
      const pending = scroll.pendingAnchorScrollRestore;
      scroll.pendingAnchorScrollRestore = null;
      if (pending && scroll.settledAnchor === pending.messageId) {
        const list = legendListRef.current;
        const currentScrollOffset = list?.getState().scroll;
        if (
          typeof currentScrollOffset === "number" &&
          Math.abs(currentScrollOffset - pending.offset) <= 2
        ) {
          void list?.scrollToOffset({ offset: pending.offset, animated: false });
        }
      }
    });
  };
  const onTimelineAnchorSizeChangedStable = useStableCallback(onTimelineAnchorSizeChanged);

  // The list ignores footer layout, so a new queued turn or status line there would land
  // under the composer. Follow it when the reader was following the end.
  const onTimelineFooterGrow = () => {
    if (readFollow().mode === "following") keepAtEnd();
  };
  const onTimelineFooterGrowStable = useStableCallback(onTimelineFooterGrow);

  const onIsAtEndChange = (isAtEnd: boolean) => {
    const fromEnd = legendListRef.current?.getState().distanceFromEnd ?? 0;
    // What a fold opened by a few pixels stays put, so the usual leeway does not count here.
    if (isAtEnd && fromEnd > 1 && pressedFold(readFollow())) return hideScrollToBottom();
    const follow = readFollow();
    if (!isAtEnd && !pressedFold(follow)) {
      const isStill = legendListRef.current?.getState().isFollowingEnd === false;
      if (follow.mode === "following" && follow.arrived && isStill) followToEnd(false);
      return watchEnd();
    }
    const { before, after } = followStore.dispatch(visit, {
      type: isAtEnd ? "reachedEnd" : "leftEnd",
    });
    if (after !== before && after.mode === "following") {
      // The list still holds the row of the fold.
      if (pressedFold(before)) followToEnd(false);
      else setTimelineAnchor(releaseChatTimelineAnchor);
    }
    if (isAtEnd) hideScrollToBottom();
    else watchEnd();
  };
  const onIsAtEndChangeStable = useStableCallback(onIsAtEndChange);

  /** Runs before the control changes its row. */
  const onFoldPress = (row: HTMLElement, control: Element) => {
    const isOpen = () =>
      control.isConnected &&
      (control.ariaExpanded ?? String(control.closest("details")?.open)) === "true";
    const closing = isOpen();
    const scroll = visitScroll();
    cancelAnimationFrame(scroll.foldFrame ?? 0);
    const { top, height } = row.getBoundingClientRect();
    const rowId = row.dataset.timelineRowId!;
    const held = followStore.dispatch(visit, {
      type: "foldPressed",
      fold: { rowId, top, height: closing ? Number.POSITIVE_INFINITY : height },
      opens: !closing,
    }).after;
    const fold = pressedFold(held);
    const isMessage = row.dataset.timelineRowKind === "message";
    // What a message opens is drawn at once; the content of a group can come later.
    if (!fold || (!closing && !isMessage)) return;
    const fromEnd = legendListRef.current?.getState().distanceFromEnd ?? Number.POSITIVE_INFINITY;
    const followOnceSettled = (framesLeft: number) => {
      const state = legendListRef.current?.getState();
      if (!state || pressedFold(readCurrentFollow()) !== fold) return;
      const index = state.indexByKey(rowId);
      const drawn = index === undefined ? null : state.elementAtIndex(index);
      // Going to an end that still has the old height would move the chat, and then move it back.
      const isMeasured =
        !(drawn instanceof HTMLElement) ||
        Math.abs(drawn.getBoundingClientRect().height - (state.sizeAtIndex(index!) ?? 0)) <= 1;
      if (framesLeft > 0 && ((closing && isOpen()) || !isMeasured)) {
        scroll.foldFrame = requestAnimationFrame(() => followOnceSettled(framesLeft - 1));
        return;
      }
      if (closing && isOpen()) return;
      const heightNow = row.isConnected ? row.getBoundingClientRect().height : 0;
      // Judged by the row, because an answer can have grown below it meanwhile.
      const isClosed = fold.resumes && heightNow <= fold.height + 1;
      if (isClosed || (isMessage && fromEnd + heightNow - height <= 1)) followToEnd(false);
    };
    // The list knows the new height two frames on.
    scroll.foldFrame = requestAnimationFrame(() => {
      scroll.foldFrame = requestAnimationFrame(() => followOnceSettled(SETTLE_FRAMES));
    });
  };
  const onFoldPressStable = useStableCallback(onFoldPress);

  // timelineEntries leave out reasoning rows (their text is not in the
  // structure), and reasoning counts as tool activity, like any work row.
  const runningTurnHasReasoning =
    activeRunningTurnId !== null &&
    serverProjection?.visibleTurnItems.some(
      (row) => row.item.type === "reasoning" && row.item.runId === activeRunningTurnId,
    ) === true;
  // Z: the release scrolls, and that scroll must follow the commit that drops
  // the anchored end space; the trigger is streamed thread data. A
  // totalSize listener cannot replace it: the anchored end space can already
  // be 0, so dropping it changes no size and no list event fires.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the timeline to the end after the commit that drops anchored end space
  useLayoutEffect(() => {
    if (timelineAnchorMessageId === null || !timelineLiveFollowEnabled) return;
    if (
      runningTurnHasReasoning ||
      shouldReleaseTimelineAnchorForToolActivity({
        anchorMessageId: timelineAnchorMessageId,
        liveFollowEnabled: timelineLiveFollowEnabled,
        runningTurnId: activeRunningTurnId,
        timelineEntries,
      })
    ) {
      scrollToEndStable();
    }
  }, [
    activeRunningTurnId,
    runningTurnHasReasoning,
    scrollToEndStable,
    timelineAnchorMessageId,
    timelineEntries,
    timelineLiveFollowEnabled,
  ]);

  /** Arms the anchor for a message the user just sent, before its run exists. One that waits for a
   * running answer has no turn yet, and only leads to the end. */
  const anchorNewTurn = (threadKey: string, messageId: MessageId | null) => {
    if (messageId === null) return followToEnd(false);
    // Lets go of a row held since a jump or a fold and follows the end at once. Only cancelling the
    // scroll would leave the list not following for half a second, and a quick answer would then
    // grow out of view for good.
    void legendListRef.current?.scrollToEnd({ animated: false });
    followStore.dispatch(visit, { type: "followEnd" });
    hideScrollToBottom();
    setTimelineAnchor({ threadKey, messageId });
  };

  return {
    showScrollToBottom,
    timelineLiveFollowEnabled,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onTimelineFooterGrowStable,
    onIsAtEndChangeStable,
    onFoldPressStable,
    anchorNewTurn,
    attachTimelineViewport,
    attachComposerOverlay: followStore.attachComposerOverlay,
  };
}
