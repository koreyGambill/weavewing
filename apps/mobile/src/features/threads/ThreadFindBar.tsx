import type { LegendListRef } from "@legendapp/list/react-native";
import type { ThreadFindMatch } from "@weave/client-runtime/state/thread-find";
import { type EnvironmentId, MessageId, type ThreadId } from "@weave/contracts";
import * as Haptics from "expo-haptics";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { AccessibilityInfo, Pressable, type TextInputInstance, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { SearchField } from "../../components/ui/SearchField";
import type { ThreadFeedEntry } from "../../lib/threadActivity";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type { SelectableMarkdownSkill } from "../../native/SelectableMarkdownText";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import {
  arriveAtThreadFindMatch,
  changeThreadFind,
  closeThreadFind,
  followThreadFindView,
  goToThreadFindPlace,
  markThreadFound,
  queueThreadFindStep,
  setThreadFindQuery,
  subscribeThreadFindScrollRest,
  useThreadFindState,
  type ThreadFind,
  type ThreadFindPlace,
  type ThreadFindStep,
} from "./threadFind";
import {
  countThreadFindFromMatch,
  countThreadFindFromView,
  nearestThreadFindMatch,
  readThreadFindView,
  threadFindAnswerAt,
  THREAD_FIND_CLEARANCE,
  threadFindMatchAt,
  threadFindStepIndex,
  type ThreadFindCounts,
} from "./threadFindPosition";
import {
  pendingThreadMessageJump,
  finishThreadMessageJump,
  requestThreadMessageJump,
  subscribeThreadMessageJump,
} from "./threadMessageJump";

const TYPING_PAUSE_MS = 250;
const FEED_PAUSE_MS = 300;
const MAX_QUERY_LENGTH = 200;

interface ThreadFindBarProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill> | undefined;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly top: number;
  /** What covers the list above, without this bar, and below. */
  readonly coveredTop: number;
  readonly coveredBottom: () => number;
  /** How much of `coveredBottom` is the keyboard. */
  readonly keyboardCover: number;
}

/** Search inside the open thread, while it is on. Leaving the thread ends it. */
export function ThreadFindBar(props: ThreadFindBarProps) {
  const threadKey = scopedThreadKey(props.environmentId, props.threadId);
  const find = useThreadFindState(threadKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- ends the search when its thread's screen goes away
  useEffect(() => () => closeThreadFind(threadKey), [threadKey]);
  return find === null ? null : <OpenThreadFind {...props} threadKey={threadKey} find={find} />;
}

/** From the screen the server is asked for the last match before what lies below it. */
function requestFor(place: ThreadFindPlace) {
  switch (place.kind) {
    case "match":
      return { start: { entryId: place.match.entryId, occurrence: place.match.occurrence } };
    case "seek":
      return {
        ...(place.start === undefined ? {} : { start: place.start }),
        ...(place.offset === 0 ? {} : { offset: place.offset }),
      };
    case "view":
      return {
        ...(place.view.end === undefined ? {} : { start: place.view.end }),
        offset: -1,
      };
  }
}

/** All at once, with the nearest matches before the counts, or those alone. */
type ThreadFindRequest = "whole" | "progressive" | "nearest";

function useThreadFindAnswer(
  target: Parameters<typeof orchestrationEnvironment.threadFind>[0] | null,
  place: ThreadFindPlace,
  request: ThreadFindRequest,
) {
  const result = useEnvironmentQuery(
    target === null
      ? null
      : request === "whole"
        ? orchestrationEnvironment.threadFind(target)
        : request === "nearest"
          ? orchestrationEnvironment.threadFindNearest(target)
          : orchestrationEnvironment.threadFindProgressive(target),
  );
  const settled = result.successResult?.value ?? null;
  // Later answers without the counts no longer carry the nearest matches.
  const early = result.data?.nearest;
  const query = target?.input.query;
  const [kept, setKept] = useState({ place, query, nearest: early });
  const nearest =
    early ?? (kept.place === place && kept.query === query ? kept.nearest : undefined);
  if (kept.place !== place || kept.query !== query || kept.nearest !== nearest)
    setKept({ place, query, nearest });
  return {
    counted: settled?.complete === false ? null : settled,
    nearest: target === null ? undefined : nearest,
    match: result.data?.match ?? null,
    error: result.error,
    refresh: result.refresh,
  };
}

const describeCounts = ({ above, here, below }: ThreadFindCounts) =>
  [`${above} above`, ...(here > 0 ? [`${here} here`] : []), `${below} below`].join(" · ");

function OpenThreadFind({
  threadKey,
  find,
  environmentId,
  threadId,
  feed,
  skills,
  listRef,
  top,
  coveredTop,
  coveredBottom,
  keyboardCover,
}: ThreadFindBarProps & { readonly threadKey: string; readonly find: ThreadFind }) {
  const inputRef = useRef<TextInputInstance>(null);
  const { place, queued, end } = find;
  const query = find.query.trim();
  const settledQuery = useDebouncedValue(query, TYPING_PAUSE_MS);
  const asked = query !== "" && query === settledQuery;
  const targetFrom = (from: ThreadFindPlace) =>
    asked
      ? {
          environmentId,
          input: {
            threadId,
            query,
            ...requestFor(from),
            skills: (skills ?? []).map(({ name, displayName }) => ({
              name,
              ...(displayName ? { displayName } : {}),
            })),
          },
        }
      : null;
  const progressive = useEnvironmentServerConfig(environmentId)?.threadFindProgressive === true;
  const request = progressive ? "progressive" : "whole";
  // The first request for a word counts to the end, also while the reader steps to its matches. Until
  // then a step asks only for the nearest ones, or the server would count the word again for each.
  const [counting, setCounting] = useState({ query, place });
  if (counting.query !== query) setCounting({ query, place });
  const countsFrom = progressive && counting.query === query ? counting.place : place;
  const hasMoved = JSON.stringify(requestFor(place)) !== JSON.stringify(requestFor(countsFrom));
  const count = useThreadFindAnswer(targetFrom(countsFrom), countsFrom, request);
  // A count that failed goes on from where the reader is now, so that its error shows and can be retried.
  if (hasMoved && count.error !== null) setCounting({ query, place });
  const moved = useThreadFindAnswer(
    hasMoved ? targetFrom(place) : null,
    place,
    progressive && count.counted === null ? "nearest" : request,
  );
  const result = hasMoved ? moved : count;
  const answer =
    result.counted ??
    (count.counted !== null && place.kind === "match"
      ? threadFindAnswerAt(count.counted, place.match)
      : null);
  const counts =
    answer === null || (place.kind === "seek" && answer.match !== null)
      ? null
      : place.kind === "view"
        ? countThreadFindFromView(answer, place.view)
        : countThreadFindFromMatch(answer);
  // The counts stay while the next place is counted, so the bar does not flicker.
  const text = counts === null ? null : counts.total === 0 ? "No matches" : describeCounts(counts);
  const [shown, setShown] = useState({ query, text });
  if (shown.query !== query || (text !== null && text !== shown.text)) setShown({ query, text });
  const shownText = text ?? (shown.query === query ? shown.text : null);

  const readView = (search = query, keyboard: "covers" | "ignored" = "covers") =>
    readThreadFindView(listRef.current, feed, search, {
      top: coveredTop + THREAD_FIND_CLEARANCE,
      bottom: coveredBottom() - (keyboard === "ignored" ? keyboardCover : 0),
    });

  const activeMatch = place.kind === "match" ? place.match : null;
  const jumpingToRef = useRef<ThreadFindMatch | null>(null);
  const arrive = useEffectEvent(() => {
    if (activeMatch === null) {
      markThreadFound(threadKey, null);
      return;
    }
    markThreadFound(threadKey, { match: activeMatch, query });
    // What the reader can see already stays where it is.
    if (readView().shows(activeMatch)) {
      arriveAtThreadFindMatch(threadKey, activeMatch);
      return;
    }
    jumpingToRef.current = activeMatch;
    requestThreadMessageJump(threadKey, MessageId.make(activeMatch.entryId));
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the native list to the match a step led to
  useEffect(() => {
    arrive();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each match is gone to once, also the next one in the same message.
  }, [activeMatch?.entryId, activeMatch?.occurrence, threadKey]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- learns from the jump store when the native list has landed
  useEffect(() => {
    const unsubscribe = subscribeThreadMessageJump(() => {
      const match = jumpingToRef.current;
      if (match === null || pendingThreadMessageJump(threadKey) !== null) return;
      jumpingToRef.current = null;
      arriveAtThreadFindMatch(threadKey, match);
    });
    return () => {
      unsubscribe();
      // Closing find on the way to a match also ends the way there.
      const match = jumpingToRef.current;
      jumpingToRef.current = null;
      if (match !== null) finishThreadMessageJump(threadKey, MessageId.make(match.entryId));
    };
  }, [threadKey]);

  const named = place.kind === "seek" ? result.match : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- goes to the match once the server has named it
  useEffect(() => {
    if (named !== null)
      changeThreadFind(threadKey, (now) =>
        now.place === place ? { ...now, place: { kind: "match", match: named } } : now,
      );
  }, [named, place, threadKey]);

  /** The nearest match that way, null when there is none, undefined while that is not certain. */
  const nearestTo = (direction: ThreadFindStep) =>
    result.nearest === undefined || place.kind === "seek"
      ? undefined
      : nearestThreadFindMatch(
          result.nearest,
          place.kind === "view" ? place.view : null,
          direction,
        );
  const pushEnd = (direction: ThreadFindStep, rest: readonly ThreadFindStep[]) => {
    const side = direction === 1 ? "last" : "first";
    const pushes = (end?.side === side ? end.pushes : 0) + 1;
    changeThreadFind(threadKey, (now) => ({ ...now, queued: rest, end: { side, pushes } }));
    if (counts?.total === 0) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    AccessibilityInfo.announceForAccessibility(
      side === "last" ? "This is the last match" : "This is the first match",
    );
  };
  const takeQueued = useEffectEvent(() => {
    const [direction] = queued;
    if (direction === undefined) return;
    if (answer === null || counts === null) {
      const near = nearestTo(direction);
      if (near === undefined) return;
      const rest = queued.slice(1);
      if (near === null) pushEnd(direction, rest);
      else goToThreadFindPlace(threadKey, { kind: "match", match: near }, rest);
      return;
    }
    // Steps the same way go in one; a turn waits for the match they lead to.
    const turn = queued.findIndex((step) => step !== direction);
    const presses = turn === -1 ? queued.length : turn;
    const rest = queued.slice(presses);
    const index = threadFindStepIndex(counts, place.kind === "match", direction, presses);
    if (index === null) {
      pushEnd(direction, rest);
      return;
    }
    const match = threadFindMatchAt(answer, index);
    goToThreadFindPlace(
      threadKey,
      match === null
        ? { kind: "seek", start: requestFor(place).start, offset: index - counts.from }
        : { kind: "match", match },
      rest,
    );
    AccessibilityInfo.announceForAccessibility(`Match ${index + 1} of ${counts.total}`);
  });
  const [firstQueued] = queued;
  const canStep =
    firstQueued !== undefined && (counts !== null || nearestTo(firstQueued) !== undefined);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a step taken while the server still counted runs once it has
  useEffect(() => {
    if (canStep) takeQueued();
  }, [
    canStep,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The steps left go on from each new place, and after a step against an end, which keeps the place.
    place,
    queued,
  ]);

  const follow = useEffectEvent(() => {
    if (query !== "") followThreadFindView(threadKey, (keyboard) => readView(query, keyboard));
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the native list's scrolling, which React does not see
  useEffect(
    () =>
      subscribeThreadFindScrollRest((scrolled) => {
        if (scrolled === threadKey) follow();
      }),
    [threadKey],
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- counts again when the native keyboard has uncovered or covered part of the thread
  useEffect(() => {
    follow();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The keyboard shows more or less of the thread without a scroll.
  }, [keyboardCover]);
  const feedRef = useRef(feed);
  const refreshForFeed = useEffectEvent(() => {
    if (query === "") return;
    follow();
    result.refresh();
    // Else the next step would show the numbers from before these messages again.
    if (hasMoved && count.counted !== null) setCounting({ query, place });
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts a timer that counts again once new messages have come in
  useEffect(() => {
    if (feedRef.current === feed) return;
    const timer = setTimeout(() => {
      feedRef.current = feed;
      refreshForFeed();
    }, FEED_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [feed]);

  const step = (direction: ThreadFindStep) => {
    // The reader may have scrolled since the counts were made.
    follow();
    // Whoever steps reads now, and the keyboard leaves little of the thread to see.
    inputRef.current?.blur();
    queueThreadFindStep(threadKey, direction);
  };
  const cannotStep = query === "" || result.error !== null || counts?.total === 0;
  const none = shownText === "No matches";

  return (
    <View className="absolute inset-x-3 z-[90] gap-1" style={{ top: top + 6 }}>
      <View
        accessibilityRole="search"
        className="flex-row items-center gap-1 rounded-full border border-border bg-card p-1"
      >
        <SearchField
          inputRef={inputRef}
          autoFocus={find.openedAt === undefined}
          accessibilityLabel="Find in this thread"
          clearAccessibilityLabel="Clear search"
          placeholder="Find in thread"
          value={find.query}
          onChangeText={(next) => {
            const typed = next.slice(0, MAX_QUERY_LENGTH);
            setThreadFindQuery(threadKey, typed, readView(typed.trim()));
          }}
        />
        <IconButton
          compact
          accessibilityLabel="Match above"
          icon="chevron.up"
          disabled={cannotStep}
          onPress={() => step(-1)}
        />
        <IconButton
          compact
          accessibilityLabel="Match below"
          icon="chevron.down"
          disabled={cannotStep}
          onPress={() => step(1)}
        />
        <IconButton
          compact
          accessibilityLabel="Close search"
          icon="xmark"
          onPress={() => closeThreadFind(threadKey)}
        />
      </View>
      {query === "" ? null : (
        <View className="flex-row items-center gap-3 self-start rounded-lg border border-border bg-card px-3 py-1">
          {result.error !== null ? (
            <>
              <Text className="text-xs text-danger-foreground">Search failed</Text>
              <TextButton label="Retry" onPress={result.refresh} />
            </>
          ) : (
            <Text
              accessibilityLiveRegion="polite"
              className="text-xs tabular-nums text-foreground-muted"
            >
              {none
                ? "No matches. Searches messages, not tool output"
                : (shownText ?? "Searching…")}
            </Text>
          )}
          {end === null || none || result.error !== null ? null : (
            <TextButton
              label={end.side === "last" ? "Go to the first" : "Go to the last"}
              onPress={() =>
                goToThreadFindPlace(threadKey, {
                  kind: "seek",
                  // One before the start of a search without a start is the last match.
                  offset: end.side === "last" ? 0 : -1,
                })
              }
            />
          )}
        </View>
      )}
    </View>
  );
}

function TextButton(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" hitSlop={10} onPress={props.onPress}>
      <Text className="text-xs font-weave-medium text-primary-text">{props.label}</Text>
    </Pressable>
  );
}
