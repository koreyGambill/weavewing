import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  resolveThreadWakes,
  summarizeThreadWakes,
  type ThreadWake,
  wakeWaitsOnDetail,
} from "@weave/client-runtime/thread-wakes";
import type { ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatMessageTimestamp } from "./messageTimestamp";

/**
 * The wakes agents set on this thread, pending and failed: how many, and what the soonest waits
 * on. Tapping it lists them in a sheet, where each can be cancelled or, once failed, dismissed.
 */
export function ThreadWakesRow(props: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = props.threadRef;
  const summaries = serverEnvironment.scheduledTaskSummariesLive;
  const canRead = useAtomValue(summaries.permissionAtom(environmentId));
  const query = useEnvironmentQuery(canRead ? summaries({ environmentId, input: {} }) : null);
  const nowMs = useNowMinuteMs();
  const threads = useAtomValue(environmentThreadShells.environmentThreadIndexAtom(environmentId));
  const wakes = resolveThreadWakes(
    threadId,
    query.data?.tasks ?? null,
    (watchedId) => threads.get(watchedId)?.title ?? null,
  );
  const summary = summarizeThreadWakes(wakes, nowMs);
  if (summary === null) return null;
  return <WakesRow threadRef={props.threadRef} wakes={wakes} summary={summary} nowMs={nowMs} />;
}

/** Mounted only while the thread has wakes, so the sheet's open state ends with the last one. */
function WakesRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly wakes: ReadonlyArray<ThreadWake>;
  readonly summary: NonNullable<ReturnType<typeof summarizeThreadWakes>>;
  readonly nowMs: number;
}) {
  const { summary } = props;
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={summary.description}
        accessibilityHint="Lists the wakes on this thread"
        onPress={() => setOpen(true)}
        className={cn(
          "min-h-9 flex-row items-center gap-2 py-2 pl-4 pr-4 active:opacity-70",
          Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
        )}
      >
        <SymbolView name="clock" size={12} tintColorClassName="accent-foreground-muted" />
        <Text className="text-xs text-foreground-muted">
          {summary.count === 1 ? "Wake" : `${summary.count} wakes`}
        </Text>
        <Text className="shrink text-xs text-foreground" numberOfLines={1}>
          {summary.next}
        </Text>
      </Pressable>
      {open ? (
        <ThreadWakesSheet
          threadRef={props.threadRef}
          wakes={props.wakes}
          nowMs={props.nowMs}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function ThreadWakesSheet(props: {
  readonly threadRef: ScopedThreadRef;
  readonly wakes: ReadonlyArray<ThreadWake>;
  readonly nowMs: number;
  readonly onClose: () => void;
}) {
  const { environmentId } = props.threadRef;
  const canCancel = useAtomValue(
    serverEnvironment.deleteScheduledTask.permissionAtom(environmentId),
  );
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "wake cancel",
    reportFailure: false,
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  const cancel = async (wake: ThreadWake) => {
    if (busyId !== null) return;
    setBusyId(wake.id);
    const result = await remove({ environmentId, input: { id: wake.id } });
    setBusyId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert("Could not cancel wake", error instanceof Error ? error.message : "Try again.");
    }
  };

  return (
    <Sheet title="Wakes on this thread" onClose={props.onClose}>
      <FitSheet header={null} contentContainerClassName="gap-2 px-4 pt-2">
        {props.wakes.map((wake) => {
          const detail =
            wake.failed ??
            (wake.at === null
              ? wake.event
              : `Wakes ${formatMessageTimestamp(wake.at, props.nowMs)} · ${wakeWaitsOnDetail(wake, props.nowMs)}`);
          const action = wake.failed === null ? "Cancel wake" : "Dismiss";
          return (
            <View
              key={wake.id}
              className="flex-row items-center gap-3 rounded-2xl border border-border bg-card-alt px-3.5 py-2.5"
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Text selectable className="text-sm text-foreground">
                  {wake.title}
                </Text>
                {detail === null ? null : (
                  <Text
                    selectable
                    className={cn(
                      "text-xs",
                      wake.failed === null ? "text-foreground-muted" : "text-danger-foreground",
                    )}
                  >
                    {detail}
                  </Text>
                )}
              </View>
              <Button
                label={action}
                tone="danger"
                size="compact"
                accessibilityLabel={`${action}: ${wake.title}`}
                disabled={!canCancel || busyId !== null}
                onPress={() => void cancel(wake)}
              />
            </View>
          );
        })}
      </FitSheet>
    </Sheet>
  );
}
