import { useEffect, useLayoutEffect } from "react";
import type { RunId } from "@weave/contracts";
import type { ToolCallVisibility } from "@weave/contracts/settings";
import type { TimelineEntry } from "../../session-logic";
import {
  timelineTurnFoldRunIdsByEntryId,
  type MessagesTimelineRow,
  type TimelineLatestRun,
} from "./MessagesTimeline.logic";
import { attachThreadFindTimeline, followThreadFindView } from "./threadFindStore";
import { readThreadFindViewEnd, readVisibleMatches } from "./threadFindPosition";

// The count follows the reader once scrolling rests, not with every frame.
const SCROLL_REST_MS = 120;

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
    const entryFrom = (rowId: string, offset: 0 | 1) => {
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
      const entryById = new Map(timelineEntries.map((entry) => [entry.id, entry]));
      const rowIndex = rows.findIndex((row) => row.id === rowId);
      for (const row of rows.slice(Math.max(0, rowIndex + offset))) {
        if (row.kind !== "turn-fold" && row.kind !== "attempt-fold") {
          const entry = entryById.get(row.kind === "assistant-meta" ? row.message.id : row.id);
          if (entry && (entry.kind === "message" || entry.kind === "proposed-plan"))
            return entry.id;
          continue;
        }
        const entry = timelineEntries.find((entry) => {
          const runId =
            row.kind === "turn-fold"
              ? foldRunIds.get(entry.id)
              : entry.kind === "message"
                ? entry.message.runId
                : entry.kind === "proposed-plan"
                  ? entry.proposedPlan.runId
                  : null;
          return (
            runId === row.runId &&
            (entry.kind !== "message" || entry.message.role === "assistant") &&
            (row.kind !== "attempt-fold" || entry.attempt?.id === row.attemptId)
          );
        });
        if (entry && (entry.kind === "message" || entry.kind === "proposed-plan")) return entry.id;
      }
      return undefined;
    };
    return attachThreadFindTimeline({
      threadKey,
      readViewEnd: (query) =>
        readThreadFindViewEnd(timelineViewportElement, query, entryFrom, contentInsetEndAdjustment),
      readVisible: (query) =>
        readVisibleMatches(timelineViewportElement, query, contentInsetEndAdjustment),
      isAtOrAfter: (match, start) =>
        match.entryId === start.entryId
          ? match.occurrence >= start.occurrence
          : timelineEntries.findIndex(({ id }) => id === match.entryId) >
            timelineEntries.findIndex(({ id }) => id === start.entryId),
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
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => followThreadFindView(threadKey), SCROLL_REST_MS);
    };
    timelineViewportElement.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      timelineViewportElement.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [threadKey, timelineViewportElement]);
}
