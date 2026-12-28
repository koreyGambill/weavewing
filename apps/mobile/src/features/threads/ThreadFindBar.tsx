import type { LegendListRef } from "@legendapp/list/react-native";
import {
  formatThreadFindCount,
  type ThreadFindStart,
} from "@weave/client-runtime/state/thread-find";
import { type EnvironmentId, MessageId, type ThreadId } from "@weave/contracts";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { AccessibilityInfo, Pressable, type TextInputInstance, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { SearchField } from "../../components/ui/SearchField";
import type { ThreadFeedEntry } from "../../lib/threadActivity";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type { SelectableMarkdownSkill } from "../../native/SelectableMarkdownText";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import {
  closeThreadFind,
  markThreadFound,
  setThreadFindQuery,
  stepThreadFind,
  useThreadFindState,
  type ThreadFind,
} from "./threadFind";
import { requestThreadMessageJump } from "./threadMessageJump";

const TYPING_PAUSE_MS = 250;
const MAX_QUERY_LENGTH = 200;

interface ThreadFindBarProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill> | undefined;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly top: number;
}

/** Search inside the open thread, while it is on. Leaving the thread ends it. */
export function ThreadFindBar(props: ThreadFindBarProps) {
  const threadKey = scopedThreadKey(props.environmentId, props.threadId);
  const find = useThreadFindState(threadKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- ends the search when its thread's screen goes away
  useEffect(() => () => closeThreadFind(threadKey), [threadKey]);
  return find === null ? null : <OpenThreadFind {...props} threadKey={threadKey} find={find} />;
}

/** The first message the reader can see, so the search starts with what is in front of them. */
function firstVisibleMessage(list: LegendListRef | null): ThreadFindStart | undefined {
  const anchor = list?.anchorVisibleContent({ hold: false });
  if (!list || !anchor) return undefined;
  const rows = list.getState().data as ReadonlyArray<ThreadFeedEntry>;
  const from = rows.findIndex((row) => row.id === anchor.key);
  const message = from === -1 ? undefined : rows.slice(from).find((row) => row.type === "message");
  return message && { entryId: message.id, occurrence: 0 };
}

function OpenThreadFind({
  threadKey,
  find,
  environmentId,
  threadId,
  feed,
  skills,
  listRef,
  top,
}: ThreadFindBarProps & { readonly threadKey: string; readonly find: ThreadFind }) {
  const inputRef = useRef<TextInputInstance>(null);
  const query = find.query.trim();
  const settledQuery = useDebouncedValue(query, TYPING_PAUSE_MS);
  const asked = query !== "" && query === settledQuery;
  const result = useEnvironmentQuery(
    asked
      ? orchestrationEnvironment.threadFind({
          environmentId,
          input: {
            threadId,
            query,
            ...(find.start === undefined ? {} : { start: find.start }),
            ...(find.offset === 0 ? {} : { offset: find.offset }),
            skills: (skills ?? []).map(({ name, displayName }) => ({
              name,
              ...(displayName ? { displayName } : {}),
            })),
          },
        })
      : null,
  );
  const answer = result.successResult?.value ?? null;
  // The count stays while the next step loads, so the bar does not flicker.
  const [shown, setShown] = useState({ query, answer });
  if (shown.query !== query || (answer !== null && answer !== shown.answer))
    setShown({ query, answer });
  const counted = shown.query === query ? (answer ?? shown.answer) : answer;

  const goToMatch = useEffectEvent(() => {
    if (answer === null) return;
    const match = answer.match;
    markThreadFound(threadKey, match?.entryId ?? null);
    const count = formatThreadFindCount(answer.activeIndex, answer.totalMatches);
    AccessibilityInfo.announceForAccessibility(match === null ? "No matches" : `Match ${count}`);
    if (match === null || match.entryId === find.openedAt) return;
    // With nothing from here on the server starts over at the oldest match, which can mean
    // loading the whole thread. The match just above is the closest one.
    if (find.offset === 0 && find.start !== undefined && answer.totalMatches > 1) {
      const position = (id: string) => feed.findIndex((entry) => entry.id === id);
      if (position(match.entryId) < position(find.start.entryId)) {
        stepThreadFind(threadKey, -1, null);
        return;
      }
    }
    requestThreadMessageJump(threadKey, MessageId.make(match.entryId));
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the native list to the match each server answer names
  useEffect(() => {
    if (answer !== null) goToMatch();
  }, [answer]);

  const none = counted !== null && counted.totalMatches === 0;
  const label =
    query === ""
      ? null
      : result.error !== null
        ? "Failed"
        : counted === null
          ? "…"
          : formatThreadFindCount(counted.activeIndex, counted.totalMatches);
  const cannotStep = counted === null || counted.totalMatches === 0;
  const step = (delta: number) => {
    // Whoever steps reads now, and the keyboard leaves little of the thread to see.
    inputRef.current?.blur();
    stepThreadFind(threadKey, delta, answer?.match ?? null);
  };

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
          onChangeText={(text) =>
            setThreadFindQuery(
              threadKey,
              text.slice(0, MAX_QUERY_LENGTH),
              firstVisibleMessage(listRef.current),
            )
          }
        />
        {label === null ? null : result.error === null ? (
          <Text
            accessibilityLabel={none ? "No matches" : `Match ${label}`}
            className={
              none
                ? "min-w-10 text-center text-xs tabular-nums text-danger-foreground"
                : "min-w-10 text-center text-xs tabular-nums text-foreground-muted"
            }
          >
            {label}
          </Text>
        ) : (
          <Pressable accessibilityRole="button" hitSlop={10} onPress={result.refresh}>
            <Text className="px-1 text-xs font-weave-medium text-primary-text">Retry</Text>
          </Pressable>
        )}
        <IconButton
          compact
          accessibilityLabel="Previous match"
          icon="chevron.up"
          disabled={cannotStep}
          onPress={() => step(-1)}
        />
        <IconButton
          compact
          accessibilityLabel="Next match"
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
      {none ? (
        <View className="self-start rounded-lg border border-border bg-card px-3 py-1.5">
          <Text className="text-xs text-foreground-muted">Searches messages, not tool output</Text>
        </View>
      ) : null}
    </View>
  );
}
