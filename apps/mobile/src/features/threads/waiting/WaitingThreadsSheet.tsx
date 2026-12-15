import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Sheet } from "../../../components/ui/Sheet";
import {
  offlineEnvironmentsAtom,
  waitingEverywhereTotalsAtom,
  waitingMachineLabelsAtom,
  waitingThreadRowsAtom,
} from "../../../state/waiting-scopes";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import {
  waitingAttentionPhrase,
  waitingEverywhere,
  type WaitingThreadRow,
} from "./waitingStrip.logic";

/**
 * The thread list's entry to what waits on the user in every thread, hidden while nothing does.
 * It opens a sheet listing those threads; a row opens its thread.
 */
export function WaitingEverywhereEntry() {
  const totals = useAtomValue(waitingEverywhereTotalsAtom);
  const offline = useAtomValue(offlineEnvironmentsAtom);
  const [open, setOpen] = useState(false);
  const entry = waitingEverywhere({ ...totals, offline });
  return (
    <>
      {entry === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Waiting on you: ${entry.label}`}
          accessibilityHint="Lists every thread with something waiting on you"
          onPress={() => setOpen(true)}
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
          <Text className="font-weave-bold text-sm tabular-nums text-primary-text">
            {entry.count}
          </Text>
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
      <WaitingThreadsList onOpenThread={navigation.openThread} />
    </Sheet>
  );
}

/** Every thread with something waiting on the user, the most recently changed first. */
export function WaitingThreadsList(props: {
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const insets = useSafeAreaInsets();
  const rows = useAtomValue(waitingThreadRowsAtom);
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
      {rows.length === 0 ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">
          Nothing is waiting on you in any thread.
        </Text>
      ) : null}
      <WaitingThreadRows onOpenThread={props.onOpenThread} />
    </ScrollView>
  );
}

/**
 * The rows of threads with something waiting on the user, without their own scrolling. With
 * `exclude` that thread is left out, and with `heading` the rows are titled, and nothing shows
 * while no row remains.
 */
export function WaitingThreadRows(props: {
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
  readonly exclude?: ScopedThreadRef;
  readonly heading?: string;
}) {
  const all = useAtomValue(waitingThreadRowsAtom);
  const offline = useAtomValue(offlineEnvironmentsAtom);
  const machines = useAtomValue(waitingMachineLabelsAtom);
  const { exclude } = props;
  const rows =
    exclude === undefined
      ? all
      : all.filter(
          (row) =>
            row.ref.environmentId !== exclude.environmentId ||
            row.ref.threadId !== exclude.threadId,
        );
  if (props.heading !== undefined && rows.length === 0) return null;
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
          onPress={() => props.onOpenThread(row.ref)}
        />
      ))}
    </View>
  );
}

function WaitingThreadItem(props: {
  readonly row: WaitingThreadRow;
  /** The thread's machine, named while more than one is enabled. */
  readonly machine: string | null;
  readonly onPress: () => void;
}) {
  const { row } = props;
  const phrase = waitingAttentionPhrase(row.attention);
  const detail = [props.machine, phrase].filter((part) => part !== null).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.title}${props.machine === null ? "" : ` on ${props.machine}`}: ${row.attention.total} waiting on you: ${phrase}`}
      accessibilityHint="Opens the thread"
      onPress={props.onPress}
      className="min-h-11 flex-row items-start gap-2 rounded-xl px-2 py-2.5 active:bg-subtle"
    >
      <Text className="min-w-6 shrink-0 font-weave-bold text-sm tabular-nums text-primary-text">
        {row.attention.total}
      </Text>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="font-sans text-sm text-foreground" numberOfLines={2}>
          {row.title}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">{detail}</Text>
      </View>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}
