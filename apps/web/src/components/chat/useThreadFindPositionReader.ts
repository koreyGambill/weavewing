import { useEffect, useLayoutEffect } from "react";
import type { RunId } from "@weave/contracts";
import type { ToolCallVisibility } from "@weave/contracts/settings";
import type { TimelineEntry } from "../../session-logic";
import {
  timelineTurnFoldRunIdsByEntryId,
  workGroupId,
  type MessagesTimelineRow,
  type TimelineLatestRun,
} from "./MessagesTimeline.logic";
import { attachThreadFindTimeline, followThreadFindView } from "./threadFindStore";
import { observeResize } from "../../lib/observeResize";
import { readThreadFindScreen } from "./threadFindPosition";

// The count follows the reader once scrolling rests, not with every frame.
const SCROLL_REST_MS = 120;

/** Where entries stand in the timeline, as the rows show them. */
function timelinePlaces(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  rows: ReadonlyArray<MessagesTimelineRow>,
  foldRunIds: ReadonlyMap<string, RunId>,
) {
  const orderOf = new Map<string, number>();
  const groupOrderOf = new Map<string, number>();
  const turnFoldOrderOf = new Map<RunId, number>();
  const attemptFoldOrderOf = new Map<string, number>();
  // Work that is not loaded has one entry standing in for it.
  const foldedWorkOrderOf = new Map<RunId, number>();
  const setFirst = <K>(map: Map<K, number>, key: K | null | undefined, order: number) => {
    if (key != null && !map.has(key)) map.set(key, order);
  };
  for (const [order, entry] of timelineEntries.entries()) {
    setFirst(orderOf, entry.id, order);
    setFirst(turnFoldOrderOf, foldRunIds.get(entry.id), order);
    if ("attempt" in entry) setFirst(attemptFoldOrderOf, entry.attempt?.id, order);
    if (entry.kind !== "work") continue;
    setFirst(groupOrderOf, workGroupId(entry.id), order);
    const item = entry.entry.projectedItem?.item;
    if (item?.deferredWork) setFirst(foldedWorkOrderOf, item.runId, order);
  }
  const firstEntryOf = (row: MessagesTimelineRow) => {
    switch (row.kind) {
      case "turn-fold":
        return turnFoldOrderOf.get(row.runId);
      case "attempt-fold":
        return attemptFoldOrderOf.get(row.attemptId);
      case "work-toggle":
        return groupOrderOf.get(row.groupId);
      case "work":
      case "work-live":
        return row.groupedEntries[0] && orderOf.get(row.groupedEntries[0].id);
      default:
        return orderOf.get(row.id);
    }
  };
  const firstEntryAfterRow = (rowId: string) => {
    const index = rows.findIndex((row) => row.id === rowId);
    const current = rows[index];
    if (!current) return undefined;
    const from = firstEntryOf(current);
    for (const row of rows.slice(index + 1)) {
      const order = firstEntryOf(row);
      // An open group's steps start at the entry its heading stands for, and still lie below it.
      if (order !== undefined && (from === undefined || order >= from)) return order;
    }
    return undefined;
  };
  return { orderOf, foldedWorkOrderOf, firstEntryAfterRow };
}

/** Hands thread find how to read what this timeline shows, and tells it when that has changed. */
export function useThreadFindPositionReader({
  threadKey,
  navigate,
  timelineViewportElement,
  findFoldRunIds,
  timelineEntries,
  latestRun,
  runningRunId,
  isWorking,
  runlessWorkActive,
  toolCallVisibility,
  rows,
  contentInsetEndAdjustment,
}: {
  readonly threadKey: string;
  readonly navigate: () => void;
  readonly timelineViewportElement: HTMLDivElement | null;
  readonly findFoldRunIds: ReadonlyMap<string, RunId> | null;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly latestRun: TimelineLatestRun | null;
  readonly runningRunId: RunId | null;
  readonly isWorking: boolean;
  readonly runlessWorkActive: boolean;
  readonly toolCallVisibility: ToolCallVisibility;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly contentInsetEndAdjustment: number;
}) {
  // Layout effect so a find opened right after a thread switch reads this viewport.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- attaches the timeline viewport's position reader to the thread find registry
  useLayoutEffect(() => {
    if (!timelineViewportElement) return;
    // Built on the first question and kept until the rows change: every letter asks.
    let places: ReturnType<typeof timelinePlaces> | undefined;
    const readPlaces = () => {
      if (places) return places;
      const foldRunIds =
        findFoldRunIds ??
        timelineTurnFoldRunIdsByEntryId({
          timelineEntries,
          latestRun,
          runningRunId,
          isWorking,
          runlessWorkActive,
          toolCallVisibility,
        });
      places = timelinePlaces(timelineEntries, rows, foldRunIds);
      return places;
    };
    return attachThreadFindTimeline({
      threadKey,
      readView: (query) => {
        const screen = readThreadFindScreen(
          timelineViewportElement,
          query,
          contentInsetEndAdjustment,
        );
        const { cut, lastRowId } = screen;
        const { orderOf, firstEntryAfterRow } = readPlaces();
        const cutOrder = cut === null ? undefined : orderOf.get(cut.entryId);
        const endOrder =
          cutOrder ?? (lastRowId === null ? undefined : firstEntryAfterRow(lastRowId));
        const endEntry = endOrder === undefined ? undefined : timelineEntries[endOrder];
        if (endOrder === undefined || !endEntry)
          return { visible: screen.visible, end: undefined, start: undefined };
        const occurrence = cut !== null && cutOrder !== undefined ? cut.occurrence : 0;
        const message = timelineEntries
          .slice(endOrder)
          .find(({ kind }) => kind === "message" || kind === "proposed-plan");
        return {
          visible: screen.visible,
          end: { entryId: endEntry.id, occurrence },
          start: message && {
            entryId: message.id,
            occurrence: message.id === endEntry.id ? occurrence : 0,
          },
        };
      },
      isAtOrAfter: (match, place) => {
        if (match.entryId === place.entryId) return match.occurrence >= place.occurrence;
        const { orderOf, foldedWorkOrderOf } = readPlaces();
        const order =
          orderOf.get(match.entryId) ??
          (match.runId === null ? undefined : foldedWorkOrderOf.get(match.runId)) ??
          -1;
        return order >= (orderOf.get(place.entryId) ?? timelineEntries.length);
      },
      navigate,
    });
  }, [
    contentInsetEndAdjustment,
    findFoldRunIds,
    isWorking,
    navigate,
    threadKey,
    latestRun,
    rows,
    runlessWorkActive,
    runningRunId,
    timelineEntries,
    timelineViewportElement,
    toolCallVisibility,
  ]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the timeline's scrolling, which React does not see
  useEffect(() => {
    if (!timelineViewportElement) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onViewChange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => followThreadFindView(threadKey), SCROLL_REST_MS);
    };
    timelineViewportElement.addEventListener("scroll", onViewChange, {
      capture: true,
      passive: true,
    });
    // A resized pane, or a composer that grew since the last run, shows other matches too.
    const stopObserving = observeResize(timelineViewportElement, onViewChange);
    onViewChange();
    return () => {
      stopObserving();
      clearTimeout(timer);
      timelineViewportElement.removeEventListener("scroll", onViewChange, { capture: true });
    };
  }, [
    threadKey,
    timelineViewportElement,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The composer covers more or less of the view.
    contentInsetEndAdjustment,
  ]);
}
