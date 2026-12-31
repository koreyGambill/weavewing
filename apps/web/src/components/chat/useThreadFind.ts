import type { InlineSkill } from "@weave/shared/inlineSkills";
import type { OrchestrationV2SearchThreadResult, ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useThreadProjection } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useDebouncedValue } from "~/state/queries";
import { useClientSettings } from "~/hooks/useSettings";
import type { ThreadFindMatch, ThreadFindStart } from "@weave/client-runtime/state/thread-find";
import {
  CLOSED_THREAD_FIND,
  closeThreadFind,
  followThreadFindView,
  setThreadFindQuery,
  threadFindTimelineFor,
  useThreadFindOpen,
  useThreadFindStore,
  type ThreadFindPlace,
  type ThreadFindStep,
} from "./threadFindStore";

const EMPTY_SKILLS: readonly InlineSkill[] = [];

/** How many matches each arrow can still reach. */
interface ThreadFindCounts {
  readonly above: number;
  readonly below: number;
  /** From the first on screen to the last, while the reader is at none of them. */
  readonly here: number;
  readonly total: number;
}

export function useThreadFind({
  thread,
  enabled,
  progressive = false,
  skills = EMPTY_SKILLS,
}: {
  thread: ScopedThreadRef | null;
  enabled: boolean;
  progressive?: boolean;
  skills?: readonly InlineSkill[];
}) {
  // Read here rather than passed in: a streamed delta re-renders only the find
  // provider, which refreshes open results from it.
  const content = useThreadProjection(enabled ? thread : null)?.projection;
  const lastContentRef = useRef(content);
  const threadKey = thread ? scopedThreadKey(thread) : null;
  const isOpen = useThreadFindOpen(thread, enabled);
  const stored = useThreadFindStore();
  const state = isOpen ? stored : CLOSED_THREAD_FIND;
  const { place, navigationId } = state;
  const query = state.query.trim();

  // The first request for a word counts to the end, also while the reader steps to its matches. Until
  // then a step asks only for the nearest ones, or the server would count the word again for each.
  const wordKey = JSON.stringify([threadKey, query]);
  const [counting, setCounting] = useState({ wordKey, place });
  if (counting.wordKey !== wordKey) setCounting({ wordKey, place });
  const countsFromPlace = counting.wordKey === wordKey ? counting.place : place;
  const request = progressive ? "progressive" : "whole";
  const count = useServerResults(isOpen ? thread : null, query, countsFromPlace, skills, request);
  const hasMoved = place !== countsFromPlace;
  // A count that failed goes on from where the reader is now, so that its error shows and can be retried.
  if (hasMoved && count.error) setCounting({ wordKey, place });
  const moved = useServerResults(
    isOpen && hasMoved ? thread : null,
    query,
    place,
    skills,
    progressive && count.counted === null ? "nearest" : request,
  );
  const remote = hasMoved ? { ...moved, counted: moved.counted ?? count.counted } : count;
  const status: "loading" | "error" | null = remote.error
    ? "error"
    : query !== "" && remote.counted === null
      ? "loading"
      : null;
  // The server names only the entries around the match it was asked for. With many folded matches
  // between the first and the last on screen, it has to be asked for the last one too.
  const lastSeen = place.kind === "view" ? (place.seen?.last ?? null) : null;
  const asksForLast =
    lastSeen !== null &&
    remote.counted?.answered === place &&
    remote.counted.data.totalMatches > 0 &&
    indexOf(remote.counted.data, lastSeen.match) === null;
  const lastRemote = useServerResults(
    isOpen && asksForLast ? thread : null,
    query,
    lastSeen ?? place,
    skills,
    request,
  );
  const counts = remote.counted && countsFrom(remote.counted, place, threadKey, lastRemote.counted);
  const nearer =
    place.kind === "view" && remote.counted?.answered === place
      ? nearerStart(remote.counted.data, place, threadKey)
      : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks the server again from nearer to the view, once its answer lay below it
  useEffect(() => {
    if (!nearer || place.kind !== "view") return;
    useThreadFindStore.setState((previous) =>
      previous.place === place ? { place: { ...place, nearer } } : previous,
    );
  }, [nearer, place]);
  // The last counts stay on the bar while the next are made, so its arrows do not come and go.
  const [shown, setShown] = useState({ query, counts });
  if (shown.query !== query || (counts !== null && !sameCounts(counts, shown.counts)))
    setShown({ query, counts });
  const shownCounts = counts ?? (shown.query === query ? shown.counts : null);
  const activeMatch = place.kind === "match" ? place.match : null;
  const nextTimeline: TimelineFields = {
    findOpen: isOpen,
    findExpanded: state.moved,
    findQuery: query,
    activeFindMatch: activeMatch,
    findNavigationId: navigationId,
  };
  // Keep timeline identity stable during count and response updates to avoid extra jumps.
  const [storedTimeline, setTimeline] = useState(nextTimeline);
  let timeline = storedTimeline;
  if (!sameTimeline(timeline, nextTimeline)) {
    timeline = nextTimeline;
    setTimeline(timeline);
  }

  const goTo = (next: Extract<ThreadFindPlace, { kind: "match" | "seek" }>) =>
    useThreadFindStore.setState((previous) => ({
      place: next,
      moved: true,
      end: null,
      navigationId: previous.navigationId + 1,
    }));
  const jump = (side: "first" | "last") => {
    if (!isOpen || query === "") return;
    useThreadFindStore.setState({ queuedSteps: [] });
    goTo({ kind: "seek", index: side === "first" ? 0 : "last" });
  };
  const queue = (steps: readonly ThreadFindStep[], where: "first" | "last") =>
    useThreadFindStore.setState(({ queuedSteps }) => ({
      queuedSteps: where === "first" ? [...steps, ...queuedSteps] : [...queuedSteps, ...steps],
    }));
  const pushEnd = (side: "first" | "last") =>
    useThreadFindStore.setState(({ end }) => ({
      end: { side, pushes: end?.side === side ? end.pushes + 1 : 1 },
    }));
  /** The nearest match that way, null when there is none, undefined while that is not certain. */
  const nearestTo = (side: "above" | "below") =>
    remote.nearest ? certainNearest(remote.nearest, place, threadKey, side) : undefined;
  const goToIndex = (data: OrchestrationV2SearchThreadResult, index: number) => {
    const entry = data.navigation?.find(
      ({ startIndex, count }) => index >= startIndex && index < startIndex + count,
    );
    goTo(
      entry
        ? {
            kind: "match",
            match: {
              entryId: entry.entryId,
              runId: entry.runId,
              occurrence: index - entry.startIndex,
            },
          }
        : { kind: "seek", index },
    );
  };
  /** Takes steps that all go one way. */
  const step = (taken: readonly ThreadFindStep[]) => {
    if (!isOpen || threadKey === null || query === "") return;
    const steps = taken.reduce<number>((sum, one) => sum + one, 0);
    // Reads the screen now: the reader may have scrolled since the counts were made.
    followThreadFindView(threadKey);
    const now = useThreadFindStore.getState().place;
    // A match on screen comes first, the one nearest to where the step comes from. It needs no
    // counts, so it does not wait for them.
    if (now.kind === "view" && now.seen) {
      goTo(steps < 0 ? now.seen.last : now.seen.first);
      if (taken.length > 1) queue(taken.slice(1), "first");
      return;
    }
    const { data, answered } = remote.counted ?? { data: null, answered: null };
    const here = data && answered && countsFrom({ data, answered }, now, threadKey);
    if (!data || !here) {
      let near = now === place ? nearestTo(steps < 0 ? "above" : "below") : undefined;
      if (near === null && turnsUp(steps, now)) near = nearestTo("above");
      if (near === undefined) {
        queue(taken, "first");
        return;
      }
      if (near !== null) goTo({ kind: "match", match: near });
      else pushEnd(steps < 0 ? "first" : "last");
      if (taken.length > 1) queue(taken.slice(1), "first");
      return;
    }
    if (here.below === 0 && here.above > 0 && turnsUp(steps, now)) {
      goToIndex(data, here.above - 1);
      if (taken.length > 1) queue(taken.slice(1), "first");
      return;
    }
    const reachable = steps < 0 ? here.above : here.below;
    if (reachable === 0) {
      pushEnd(steps < 0 ? "first" : "last");
      return;
    }
    const moves = Math.min(Math.abs(steps), reachable);
    // From a match the next one down is one further; from the end of the view it is the first below.
    const index =
      steps < 0 ? here.above - moves : here.above + moves - (now.kind === "match" ? 0 : 1);
    goToIndex(data, index);
  };

  // The server names the match a search result or a far step asked for.
  const named = place.kind === "seek" && remote.answered === place ? remote.data?.match : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- goes to the match once the server has named it
  useEffect(() => {
    if (!named) return;
    useThreadFindStore.setState((previous) =>
      previous.place === place ? { place: { kind: "match", match: named } } : previous,
    );
  }, [named, place]);
  const press = (one: ThreadFindStep) => {
    if (useThreadFindStore.getState().queuedSteps.length > 0) queue([one], "last");
    else step([one]);
  };
  const { queuedSteps } = state;
  const takeQueuedSteps = useEffectEvent(() => {
    // Steps the same way go in one; a turn waits for the match they lead to.
    const turn = queuedSteps.findIndex((one) => one !== queuedSteps[0]);
    const taken = turn === -1 ? queuedSteps : queuedSteps.slice(0, turn);
    useThreadFindStore.setState({ queuedSteps: queuedSteps.slice(taken.length) });
    step(taken);
  });
  const [firstQueued] = queuedSteps;
  const canStep =
    firstQueued !== undefined &&
    (counts !== null || nearestTo(firstQueued < 0 ? "above" : "below") !== undefined);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a step taken while the server still counted runs once it has
  useEffect(() => {
    if (canStep) takeQueuedSteps();
  }, [
    canStep,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The steps left go on from each new place, and after a step against an end, which keeps the place.
    place,
    queuedSteps,
  ]);

  const refreshLiveResults = useEffectEvent(() => {
    if (threadKey === null || query === "") return;
    // New messages change the counts, never the position.
    followThreadFindView(threadKey);
    if (useThreadFindStore.getState().place !== place) return;
    remote.refresh();
    if (asksForLast) lastRemote.refresh();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts a debounce timer to refresh find results when streamed thread content changes
  useEffect(() => {
    if (lastContentRef.current === content) return;
    lastContentRef.current = content;
    if (!isOpen || query === "") return;
    const timer = setTimeout(refreshLiveResults, 300);
    return () => clearTimeout(timer);
  }, [content, isOpen, query]);

  return {
    barProps: {
      open: isOpen,
      query: state.query,
      counts: remote.error ? null : shownCounts,
      end: state.end,
      openFailed: state.unopenedNavigationId === navigationId,
      status,
      stepWaits: queuedSteps.length > 0,
      focusRequestId: state.focusRequestId,
      focusSelects: state.focusSelects,
      onRetry: remote.refresh,
      onQueryChange: (next: string) => {
        if (threadKey !== null) setThreadFindQuery(threadKey, next);
      },
      onUp: () => press(-1),
      onDown: () => press(1),
      onJump: jump,
      onClose: closeThreadFind,
    },
    timelineProps: timeline,
  };
}

export interface TimelineFields {
  readonly findOpen: boolean;
  readonly findExpanded: boolean;
  readonly findQuery: string;
  readonly activeFindMatch: ThreadFindMatch | null;
  readonly findNavigationId: number;
}

/** A step down with every match above the screen goes up to the nearest one. At a match it is an end. */
function turnsUp(steps: number, from: ThreadFindPlace) {
  return steps > 0 && from.kind === "view";
}

function sameTimeline(a: TimelineFields, b: TimelineFields) {
  return (
    a.findOpen === b.findOpen &&
    a.findExpanded === b.findExpanded &&
    a.findQuery === b.findQuery &&
    a.findNavigationId === b.findNavigationId &&
    sameMatch(a.activeFindMatch, b.activeFindMatch)
  );
}

function sameMatch(a: ThreadFindMatch | null, b: ThreadFindMatch | null) {
  return a === null || b === null
    ? a === b
    : a.entryId === b.entryId && a.runId === b.runId && a.occurrence === b.occurrence;
}

function sameCounts(a: ThreadFindCounts, b: ThreadFindCounts | null) {
  return a.above === b?.above && a.below === b.below && a.here === b.here && a.total === b.total;
}

interface CountedResult {
  readonly data: OrchestrationV2SearchThreadResult;
  /** The place this result was asked from. */
  readonly answered: ThreadFindPlace;
}

/** The place of `match` among all matches, or null when `data` does not name its entry. */
function indexOf(
  data: OrchestrationV2SearchThreadResult,
  match: Pick<ThreadFindMatch, "entryId" | "occurrence">,
): number | null {
  const entry = data.navigation?.find(({ entryId }) => entryId === match.entryId);
  if (entry && match.occurrence < entry.count) return entry.startIndex + match.occurrence;
  return data.match?.entryId === match.entryId && data.match.occurrence === match.occurrence
    ? data.activeIndex
    : null;
}

/**
 * The counts seen from `place`, or null when this result cannot tell them. `last` is the result
 * for the last match on screen, needed when `data` does not name that one.
 */
function countsFrom(
  { data, answered }: CountedResult,
  place: ThreadFindPlace,
  threadKey: string | null,
  last?: CountedResult | null,
): ThreadFindCounts | null {
  const { totalMatches: total, activeIndex, match } = data;
  if (total === 0) return { above: 0, below: 0, here: 0, total };
  if (place.kind === "match") {
    // The screen can still show a match the server no longer has; it then goes on from the next one.
    const index = indexOf(data, place.match) ?? (answered === place && match ? activeIndex : null);
    return index === null ? null : { above: index, below: total - 1 - index, here: 0, total };
  }
  if (place.kind !== "view" || answered !== place || !match) return null;
  if (place.seen) {
    const lastIndex =
      indexOf(data, place.seen.last.match) ??
      (last?.answered === place.seen.last ? last.data.activeIndex : null);
    if (lastIndex === null) return null;
    return {
      above: activeIndex,
      below: Math.max(0, total - 1 - lastIndex),
      here: Math.max(0, lastIndex + 1 - activeIndex),
      total,
    };
  }
  const passed = passedMatches(data, place, threadKey);
  return typeof passed === "number"
    ? { above: passed, below: total - passed, here: 0, total }
    : null;
}

/**
 * How many matches stand above the end of the view, from the server's answer for the match before
 * `place.start`. Work between the end of the view and that message can hold matches too. When all
 * the entries the server names stand there, this is the first of them, to ask again from.
 */
function passedMatches(
  { activeIndex, match, navigation = [] }: OrchestrationV2SearchThreadResult,
  place: Extract<ThreadFindPlace, { kind: "view" }>,
  threadKey: string | null,
): number | ThreadFindStart {
  const { end } = place;
  const from = place.nearer ?? place.start;
  const timeline = threadFindTimelineFor(threadKey);
  // With no match before `from`, the server starts over at the last one of the thread.
  if (match && from && timeline?.isAtOrAfter(match, from)) return 0;
  if (!match || !end || !timeline?.isAtOrAfter(match, end)) return activeIndex + 1;
  let index = activeIndex;
  let first: ThreadFindStart = match;
  for (;;) {
    const entry = navigation.find(
      ({ startIndex, count }) => index >= startIndex && index < startIndex + count,
    );
    if (!entry) return { entryId: first.entryId, occurrence: 0 };
    if (!timeline.isAtOrAfter({ ...entry, occurrence: 0 }, end))
      // The edge can cut through one message.
      return entry.entryId === end.entryId
        ? entry.startIndex + Math.min(end.occurrence, entry.count)
        : entry.startIndex + entry.count;
    first = { entryId: entry.entryId, occurrence: 0 };
    index = entry.startIndex - 1;
    if (index < 0) return 0;
  }
}

function nearerStart(
  data: OrchestrationV2SearchThreadResult,
  place: Extract<ThreadFindPlace, { kind: "view" }>,
  threadKey: string | null,
): ThreadFindStart | null {
  if (data.totalMatches === 0 || place.seen) return null;
  const passed = passedMatches(data, place, threadKey);
  const asked = place.nearer ?? place.start;
  return typeof passed === "number" || passed.entryId === asked?.entryId ? null : passed;
}

/**
 * What the server's early answer says about one side of `place`. It looks from the first message
 * below the screen, and work can stand between the screen and that message: a match there is below,
 * although the server has it above. Then only the counts tell which one is the nearest.
 */
function certainNearest(
  nearest: NonNullable<OrchestrationV2SearchThreadResult["nearest"]>,
  place: ThreadFindPlace,
  threadKey: string | null,
  side: "above" | "below",
): ThreadFindMatch | null | undefined {
  if (place.kind === "match") return nearest[side];
  if (place.kind !== "view") return undefined;
  // Nothing that way is an end only when a match lies the other way. A word without any is not found.
  const found =
    nearest[side] ?? (nearest[side === "above" ? "below" : "above"] ? nearest[side] : undefined);
  const { end, start } = place;
  if (end?.entryId === start?.entryId && end?.occurrence === start?.occurrence) return found;
  const { above } = nearest;
  if (above === undefined || !end) return undefined;
  const timeline = threadFindTimelineFor(threadKey);
  if (above !== null && (!timeline || timeline.isAtOrAfter(above, end))) return undefined;
  return found;
}

interface PlaceRequest {
  readonly start?: ThreadFindStart;
  readonly offset?: number;
  readonly index?: number;
}

function requestFor(place: ThreadFindPlace): PlaceRequest {
  if (place.kind === "match")
    return { start: { entryId: place.match.entryId, occurrence: place.match.occurrence } };
  if (place.kind === "seek")
    return {
      ...(place.start ? { start: place.start } : {}),
      // One before the start of a search without a start is the last match.
      ...(place.index === undefined
        ? {}
        : place.index === "last"
          ? { offset: -1 }
          : { index: place.index }),
    };
  if (place.seen) return requestFor(place.seen.first);
  const start = place.nearer ?? place.start;
  return { ...(start ? { start } : {}), offset: -1 };
}

function useServerResults(
  thread: ScopedThreadRef | null,
  query: string,
  place: ThreadFindPlace,
  skills: readonly InlineSkill[],
  request: ThreadFindRequest,
) {
  const skillLabels = skills.map(({ name, displayName }) => ({ name, displayName }));
  const toolCallVisibility = useClientSettings((settings) => settings.toolCallVisibility);
  const debouncedQuery = useDebouncedValue(query, 100);
  const environmentId = thread?.environmentId;
  const threadId = thread?.threadId;
  const target =
    environmentId && threadId && query && query === debouncedQuery
      ? {
          environmentId,
          input: {
            threadId,
            query,
            work: toolCallVisibility,
            ...requestFor(place),
            skills: skillLabels,
          },
        }
      : null;
  const targetKey = target ? JSON.stringify([request, target]) : null;
  const [storedAtom, setStoredAtom] = useState(() => ({
    key: targetKey,
    atom: resolveThreadFindAtom(target, request),
  }));
  let atom = storedAtom.atom;
  if (storedAtom.key !== targetKey) {
    atom = resolveThreadFindAtom(target, request);
    setStoredAtom({ key: targetKey, atom });
  }
  const result = useEnvironmentQuery(atom);
  const key = thread
    ? JSON.stringify([thread.environmentId, thread.threadId, query, skillLabels])
    : null;
  // The last full count stays while the next place is counted, so the numbers do not flicker.
  const [kept, setKept] = useState<{ key: string | null; counted: CountedResult | null }>({
    key,
    counted: null,
  });
  const full = target !== null && result.data !== null && result.data.complete !== false;
  let { counted } = kept.key === key ? kept : { counted: null };
  if (full && (counted?.data !== result.data || counted?.answered !== place))
    counted = { data: result.data, answered: place };
  if (kept.key !== key || kept.counted !== counted) setKept({ key, counted });
  // Later answers that are not complete either no longer carry the nearest matches.
  const early = target ? result.data?.nearest : undefined;
  const [near, setNear] = useState({ place, key, nearest: early });
  const nearest = early ?? (near.place === place && near.key === key ? near.nearest : undefined);
  if (near.place !== place || near.key !== key || near.nearest !== nearest)
    setNear({ place, key, nearest });
  return {
    data: target ? result.data : null,
    answered: target ? place : null,
    nearest: target ? nearest : undefined,
    counted: result.error ? null : counted,
    error: result.error,
    refresh: result.refresh,
  };
}

/** All at once, with early answers before the counts, or the early answers alone. */
type ThreadFindRequest = "whole" | "progressive" | "nearest";

function resolveThreadFindAtom(
  target: Parameters<typeof orchestrationEnvironment.threadFind>[0] | null,
  request: ThreadFindRequest,
) {
  if (!target) return null;
  if (request === "whole") return orchestrationEnvironment.threadFind(target);
  return request === "nearest"
    ? orchestrationEnvironment.threadFindNearest(target)
    : orchestrationEnvironment.threadFindProgressive(target);
}
