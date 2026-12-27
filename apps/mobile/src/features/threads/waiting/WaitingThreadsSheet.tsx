import { useAtomValue } from "@effect/atom-react";
import { deadlineStore } from "@weave/client-runtime/clock";
import type { ScopedThreadRef } from "@weave/contracts";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Sheet } from "../../../components/ui/Sheet";
import { subscribeAppActive } from "../../../lib/appState";
import { useNowAfter } from "../../../lib/clock";
import {
  offlineEnvironmentsAtom,
  waitingMachineLabelsAtom,
  waitingThreadRowsAtom,
} from "../../../state/waiting-scopes";
import { nextSnoozeWakeAfter } from "../threadListV2";
import {
  requestWaitingList,
  waitingListRequestedAtom,
  type ThreadAskTarget,
} from "../requestedThreadAsk";
import { useDismissThenOpenThread, useOpenThreadAt } from "../useDismissThenOpenThread";
import {
  flaggedPhrase,
  splitSnoozedWaitingRows,
  waitingAttentionPhrase,
  waitingEverywhere,
  type WaitingThreadRow,
} from "./waitingStrip.logic";

/**
 * The waiting thread rows split by whether their thread is snoozed now. The clock moves only
 * when a listed snooze ends, so a woken thread returns on time without a ticking clock.
 */
function useWaitingRowsBySnooze() {
  const rows = useAtomValue(waitingThreadRowsAtom);
  const [latestMs, setLatestMs] = useState(() => Date.now());
  const wakeMs = nextSnoozeWakeAfter(rows, latestMs);
  const nowMs = Math.max(latestMs, useNowAfter(wakeMs));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- background timers can miss a snooze deadline
  useEffect(() => subscribeAppActive(deadlineStore(wakeMs).refresh), [wakeMs]);
  if (nowMs !== latestMs) setLatestMs(nowMs);
  return splitSnoozedWaitingRows(rows, new Date(nowMs).toISOString());
}

type OpenWaitingThread = (thread: ScopedThreadRef, ask?: ThreadAskTarget) => void;

/** A thread opens on the card in its chat it has stopped on, or else on its open questions. */
const waitingRowAsk = ({ attention }: WaitingThreadRow): ThreadAskTarget | undefined => {
  if (attention.request !== null) return { kind: "request", returnTo: "screen" };
  return attention.questions > 0 ? { kind: "questions", returnTo: "screen" } : undefined;
};

/**
 * The thread list's entry to what waits on the user, hidden while nothing does and nothing is
 * flagged. Snoozed threads and flags never count. It lists the threads, or opens the questions of
 * the only waiting one; the list shows again after questions opened from it, while others wait.
 */
export function WaitingEverywhereEntry() {
  const { awake, snoozed } = useWaitingRowsBySnooze();
  const offline = useAtomValue(offlineEnvironmentsAtom);
  const [open, setOpen] = useState(false);
  const openThreadAt = useOpenThreadAt();
  const requested = useAtomValue(waitingListRequestedAtom);
  const waits = awake.some((row) => row.attention.total > 0);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a closing thread asks for the list, and this entry, not mounted while a thread covers it, answers once it is back
  useEffect(() => {
    if (!requested) return;
    requestWaitingList(false);
    // oxlint-disable-next-line react/set-state-in-effect -- shows the list the user was answering from
    if (waits) setOpen(true);
  }, [requested, waits]);
  const only = awake.length === 1 && snoozed.length === 0 ? awake[0] : undefined;
  const onlyAsk = only && !only.stopped ? waitingRowAsk(only) : undefined;
  const entry = waitingEverywhere({
    allThreads: awake.reduce((sum, row) => sum + row.attention.total, 0),
    threads: awake.filter((row) => row.attention.total > 0).length,
    snoozedThreads: snoozed.length,
    flagged: awake.reduce((sum, row) => sum + row.flagged, 0),
    offline,
  });
  return (
    <>
      {entry === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Waiting on you: ${entry.label}`}
          accessibilityHint={
            onlyAsk ? "Opens the questions" : "Lists every thread with something waiting on you"
          }
          onPress={() => {
            if (only && onlyAsk) openThreadAt(only.ref, onlyAsk);
            else setOpen(true);
          }}
          className="mx-4 mb-2 min-h-11 flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 active:bg-subtle"
        >
          <SymbolView
            name="person.badge.clock"
            size={15}
            tintColorClassName="accent-primary-text"
          />
          <Text
            className="min-w-0 flex-1 font-weave-medium text-sm text-foreground"
            numberOfLines={1}
          >
            Waiting on you
          </Text>
          {entry.stale === null ? null : (
            <SymbolView name="wifi.slash" size={12} tintColorClassName="accent-foreground-muted" />
          )}
          {entry.count !== null ? (
            <Text className="font-weave-bold text-sm tabular-nums text-primary-text">
              {entry.count}
            </Text>
          ) : awake.length > 0 ? (
            <SymbolView name="flag" size={12} tintColorClassName="accent-foreground-muted" />
          ) : null}
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      )}
      {open ? <WaitingEverywhereSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Mounted only while open, so a thread opens only after the sheet has dismissed. */
function WaitingEverywhereSheet(props: { readonly onClose: () => void }) {
  const navigation = useDismissThenOpenThread(props.onClose);
  return (
    <Sheet title="Waiting on you" open={navigation.open} onClose={navigation.onSheetClose}>
      <WaitingThreadsList
        onOpenThread={(thread, ask) =>
          navigation.openThread(
            thread,
            ask !== undefined && "returnTo" in ask ? { ...ask, returnTo: "waiting-list" } : ask,
          )
        }
      />
    </Sheet>
  );
}

/** Every thread with something waiting on the user, the ones that have stopped first. */
export function WaitingThreadsList(props: { readonly onOpenThread: OpenWaitingThread }) {
  const insets = useSafeAreaInsets();
  const { awake } = useWaitingRowsBySnooze();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        gap: 4,
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: Math.max(20, insets.bottom),
      }}
    >
      {awake.length === 0 ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">
          Nothing is waiting on you in any awake thread.
        </Text>
      ) : null}
      <WaitingThreadRows onOpenThread={props.onOpenThread} />
    </ScrollView>
  );
}

/**
 * The rows of threads with something waiting on the user, without their own scrolling. Snoozed
 * threads are left out until the user asks to see them, and then list apart without counting.
 * With `exclude` that thread is left out, and with `heading` the rows are titled, and nothing
 * shows while no row remains.
 */
export function WaitingThreadRows(props: {
  readonly onOpenThread: OpenWaitingThread;
  readonly exclude?: ScopedThreadRef;
  readonly heading?: string;
}) {
  const split = useWaitingRowsBySnooze();
  const offline = useAtomValue(offlineEnvironmentsAtom);
  const labels = useAtomValue(waitingMachineLabelsAtom);
  const [showSnoozed, setShowSnoozed] = useState(false);
  const { exclude } = props;
  const kept = (all: ReadonlyArray<WaitingThreadRow>) =>
    exclude === undefined
      ? all
      : all.filter(
          (row) =>
            row.ref.environmentId !== exclude.environmentId ||
            row.ref.threadId !== exclude.threadId,
        );
  const rows = kept(split.awake);
  const snoozed = kept(split.snoozed);
  if (props.heading !== undefined && rows.length === 0 && snoozed.length === 0) return null;
  // A name every row shares tells none of them apart.
  const machines =
    new Set([...rows, ...snoozed].map((row) => row.ref.environmentId)).size > 1 ? labels : null;
  return (
    <View className="gap-1">
      {props.heading === undefined ? null : (
        <Text className="px-1 pt-2 font-weave-bold text-base text-foreground">{props.heading}</Text>
      )}
      {offline.length === 0 ? null : (
        <Text className="px-1 pb-2 font-sans text-xs text-warning-foreground">
          Last known counts from {offline.join(", ")}, offline now.
        </Text>
      )}
      {rows.map((row) => (
        <WaitingThreadItem
          key={row.key}
          row={row}
          machine={machines?.get(row.ref.environmentId) ?? null}
          onPress={() => props.onOpenThread(row.ref, waitingRowAsk(row))}
        />
      ))}
      {showSnoozed && snoozed.length > 0 ? (
        <>
          <Text className="px-1 pt-2 font-weave-bold text-xs text-foreground-muted">Snoozed</Text>
          {snoozed.map((row) => (
            <WaitingThreadItem
              key={row.key}
              row={row}
              machine={machines?.get(row.ref.environmentId) ?? null}
              snoozed
              onPress={() => props.onOpenThread(row.ref, waitingRowAsk(row))}
            />
          ))}
        </>
      ) : null}
      {snoozed.length === 0 ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowSnoozed(!showSnoozed)}
          className="min-h-11 justify-center rounded-xl px-2 active:bg-subtle"
        >
          <Text className="font-sans text-sm text-primary-text">
            {showSnoozed ? "Hide snoozed threads" : `Show snoozed threads (${snoozed.length})`}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

function WaitingThreadItem(props: {
  readonly row: WaitingThreadRow;
  /** The thread's machine, named while the list holds threads of more than one. */
  readonly machine: string | null;
  /** A snoozed thread's row, which reads quietly since it is not counted. */
  readonly snoozed?: boolean;
  readonly onPress: () => void;
}) {
  const { row } = props;
  const { ask, attention, flagged } = row;
  const join = (parts: ReadonlyArray<string | null>, separator: string) =>
    parts.filter((part) => part !== null).join(separator);
  const flags = flagged > 0 ? flaggedPhrase(flagged) : null;
  const phrase = join(
    [attention.total > 0 ? waitingAttentionPhrase(attention) : null, flags],
    ", ",
  );
  const detail = join(
    ask === undefined
      ? [phrase, props.machine]
      : [ask.more > 0 ? `and ${ask.more} more` : null, flags, props.machine],
    " · ",
  );
  const spoken = [
    ask?.text ?? null,
    attention.total > 0 ? `${attention.total} waiting on you: ${phrase}` : phrase,
  ]
    .filter((part) => part !== null)
    .join(". ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.title}${props.machine === null ? "" : ` on ${props.machine}`}: ${props.snoozed ? "snoozed, " : ""}${spoken}`}
      accessibilityHint={
        waitingRowAsk(row)?.kind === "questions"
          ? "Opens the thread's questions"
          : "Opens the thread"
      }
      onPress={props.onPress}
      className="min-h-11 flex-row items-start gap-2 rounded-xl px-2 py-2.5 active:bg-subtle"
    >
      {row.attention.total > 0 ? (
        <Text
          className={
            props.snoozed
              ? "min-w-6 shrink-0 font-sans text-sm tabular-nums text-foreground-muted"
              : "min-w-6 shrink-0 font-weave-bold text-sm tabular-nums text-primary-text"
          }
        >
          {row.attention.total}
        </Text>
      ) : (
        <View className="min-w-6 shrink-0 pt-0.5">
          <SymbolView name="flag" size={12} tintColorClassName="accent-foreground-muted" />
        </View>
      )}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="font-sans text-sm text-foreground" numberOfLines={2}>
          {row.title}
        </Text>
        {ask === undefined ? null : (
          <Text
            className={
              row.stopped
                ? "font-weave-medium text-sm text-warning-foreground"
                : "font-sans text-sm text-foreground-secondary"
            }
          >
            {ask.text}
          </Text>
        )}
        {detail === "" ? null : (
          <Text className="font-sans text-xs text-foreground-muted">{detail}</Text>
        )}
      </View>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}
