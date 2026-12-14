import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Sheet } from "../../../components/ui/Sheet";
import {
  offlineEnvironmentsAtom,
  waitingMachineLabelsAtom,
  waitingThreadRowsAtom,
} from "../../../state/waiting-scopes";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import { waitingAttentionPhrase, type WaitingThreadRow } from "./waitingStrip.logic";

/**
 * Every thread with something waiting on the user, this thread first. A row opens its thread;
 * this thread's row switches to its own Waiting sheet.
 */
export function WaitingThreadsSheet(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
  readonly onShowThisThread: () => void;
}) {
  const insets = useSafeAreaInsets();
  const rows = useAtomValue(waitingThreadRowsAtom(scopedThreadKey(props.threadRef)));
  const offline = useAtomValue(offlineEnvironmentsAtom);
  const machines = useAtomValue(waitingMachineLabelsAtom);
  const navigation = useDismissThenOpenThread(props.onClose);
  return (
    <Sheet title="All threads" open={navigation.open} onClose={navigation.onSheetClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 4,
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        {offline.length === 0 ? null : (
          <Text className="px-1 pb-2 font-sans text-xs text-warning-foreground">
            Last known counts from {offline.join(", ")}, offline now.
          </Text>
        )}
        {rows.length === 0 ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">
            Nothing is waiting on you in any thread.
          </Text>
        ) : null}
        {rows.map((row) => (
          <WaitingThreadItem
            key={row.key}
            row={row}
            machine={machines?.get(row.ref.environmentId) ?? null}
            onPress={() =>
              row.isCurrent ? props.onShowThisThread() : navigation.openThread(row.ref)
            }
          />
        ))}
      </ScrollView>
    </Sheet>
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
  const detail = [row.isCurrent ? "This thread" : null, props.machine, phrase]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.isCurrent ? "This thread, " : ""}${row.title}${props.machine === null ? "" : ` on ${props.machine}`}: ${row.attention.total} waiting on you: ${phrase}`}
      accessibilityHint={row.isCurrent ? "Shows what waits in this thread" : "Opens the thread"}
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
