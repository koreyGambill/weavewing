import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  dismissedThrough,
  moreInHistoryLabel,
  overrideReceipts,
  rememberDismissal,
  type OverrideReceipt,
  type OverrideReceiptThread,
  type OverrideUndo,
} from "@weave/client-runtime/override-activity";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Sheet } from "../../../components/ui/Sheet";
import { useThreadShell } from "../../../state/entities";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../../state/preferences";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import {
  threadRecordActivity,
  threadRecordRestore,
  threadRecordRetire,
  threadRecordRevise,
} from "../../../state/thread-record";
import { useAtomCommand } from "../../../state/use-atom-command";

const COMMAND_OPTIONS = { reportFailure: false } as const;
/** How many changes the block above the composer lists before pointing at History. */
const COMPOSER_LIMIT = 3;
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function formatField(field: string, value: string): string {
  return field === "until" ? time.format(new Date(value)) : value;
}

/** Undo through the user's revision-checked retire, revise and restore, remembered once done. */
function useReceiptUndo(threadRef: ScopedThreadRef, onSettled: (succeeded: boolean) => void) {
  const { environmentId } = threadRef;
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const canRevise = useAtomValue(threadRecordRevise.permissionAtom(environmentId));
  const canRestore = useAtomValue(threadRecordRestore.permissionAtom(environmentId));
  const retire = useAtomCommand(threadRecordRetire, COMMAND_OPTIONS);
  const revise = useAtomCommand(threadRecordRevise, COMMAND_OPTIONS);
  const restore = useAtomCommand(threadRecordRestore, COMMAND_OPTIONS);
  const [busy, setBusy] = useState<string | null>(null);
  const [undone, setUndone] = useState<ReadonlySet<string>>(new Set());
  const allowed = (undo: OverrideUndo) =>
    undo.kind === "retire" ? canRetire : undo.kind === "revise" ? canRevise : canRestore;
  async function run(receipt: OverrideReceipt, undo: OverrideUndo) {
    if (busy !== null || !allowed(undo)) return;
    setBusy(receipt.key);
    const result: AtomCommandResult<unknown, unknown> =
      undo.kind === "revise"
        ? await revise({ environmentId, input: undo.input })
        : undo.kind === "retire"
          ? await retire({ environmentId, input: undo.input })
          : await restore({ environmentId, input: undo.input });
    setBusy(null);
    onSettled(result._tag === "Success");
    if (result._tag === "Success") {
      setUndone((keys) => new Set([...keys, receipt.key]));
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not undo the override change",
        error instanceof Error ? error.message : "Try again.",
      );
    }
  }
  return { busy, undone, allowed, run };
}

type ReceiptUndo = ReturnType<typeof useReceiptUndo>;

/** Another thread a receipt names, by the server's title, else the one this device knows. */
function ReceiptThread(props: {
  readonly thread: OverrideReceiptThread;
  readonly environmentId: ScopedThreadRef["environmentId"];
}) {
  const known = useThreadShell(scopeThreadRef(props.environmentId, props.thread.threadId))?.title;
  return <>{props.thread.title ?? known ?? "another thread"}</>;
}

/**
 * One agent change to an override: what it did and why, who made it and where, what it covers and
 * until when, each changed field before and after, and Undo while it is still safe.
 */
function OverrideReceiptRow(props: {
  readonly receipt: OverrideReceipt;
  readonly threadRef: ScopedThreadRef;
  readonly undo: ReceiptUndo;
}) {
  const { receipt, undo } = props;
  const plan = receipt.undo;
  const undone = undo.undone.has(receipt.key);
  return (
    <View className="gap-1 border-t border-border py-2">
      <Text selectable className="font-weave-bold text-sm text-foreground">
        {receipt.title}
        <Text className="font-weave-medium text-foreground-secondary">{` ${receipt.label}`}</Text>
      </Text>
      <Text selectable className="font-sans text-xs text-foreground-secondary">
        {`Why: ${receipt.reason}`}
      </Text>
      <Text selectable className="font-sans text-xs text-foreground-muted">
        {"By "}
        {receipt.actor === undefined ? (
          "this thread's agent"
        ) : (
          <>
            {"the agent in "}
            <ReceiptThread thread={receipt.actor} environmentId={props.threadRef.environmentId} />
          </>
        )}
        {receipt.target === undefined ? null : (
          <>
            {" · on "}
            <ReceiptThread thread={receipt.target} environmentId={props.threadRef.environmentId} />
          </>
        )}
        {` · ${receipt.scope}`}
        {receipt.until === undefined
          ? ""
          : ` · ${receipt.action === "ended" ? "was to end" : "ends"} ${time.format(new Date(receipt.until))}`}
        {` · ${time.format(new Date(receipt.writtenAt))}`}
      </Text>
      {receipt.changes.map((change) => (
        <View key={change.field} className="border-l-2 border-border pl-2">
          <Text className="font-sans text-xs text-foreground-muted">{change.name}</Text>
          {change.before === undefined ? null : (
            <Text
              selectable
              accessibilityLabel={`Before: ${change.before}`}
              className="font-sans text-xs text-foreground-secondary"
            >
              {`Before: ${formatField(change.field, change.before)}`}
            </Text>
          )}
          {change.after === undefined ? null : (
            <Text selectable className="font-sans text-xs text-foreground">
              {`${change.before === undefined ? "" : "After: "}${formatField(change.field, change.after)}`}
            </Text>
          )}
        </View>
      ))}
      {undone ? (
        <Text className="font-sans text-xs text-foreground-muted">You undid this.</Text>
      ) : "blocked" in plan ? (
        <Text className="font-sans text-xs text-foreground-muted">{plan.blocked}</Text>
      ) : undo.allowed(plan) ? (
        <View className="items-start">
          <Button
            label="Undo"
            size="compact"
            accessibilityLabel={`Undo: ${receipt.title} ${receipt.label}`}
            disabled={undo.busy !== null}
            loading={undo.busy === receipt.key}
            onPress={() => void undo.run(receipt, plan)}
          />
        </View>
      ) : (
        <Text className="font-sans text-xs text-foreground-muted">
          This connection cannot change overrides.
        </Text>
      )}
    </View>
  );
}

/**
 * Agent override changes that reach this thread and the user has not dismissed, above the
 * composer. It asks for nothing and counts toward nothing waiting; with no such change it renders
 * nothing. Dismissing hides what it lists on this device, across restarts; History keeps every
 * change.
 */
export function ThreadOverrideReceipts(props: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    canRead ? threadRecordActivity({ environmentId, input: { threadId } }) : null,
  );
  const key = scopedThreadKey(props.threadRef);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const updatePreferences = useAtomSet(updateMobilePreferencesAtom);
  const [showHistory, setShowHistory] = useState(false);
  const undo = useReceiptUndo(props.threadRef, query.refresh);
  // Until saved dismissals load, show nothing rather than changes the user already dismissed.
  const seenThrough = AsyncResult.isSuccess(preferences)
    ? (preferences.value.overrideReceiptsSeenThrough?.[key] ?? 0)
    : null;
  const receipts =
    query.data === null || seenThrough === null
      ? []
      : overrideReceipts(query.data.items, threadId, query.dataUpdatedAt, seenThrough);
  return (
    <>
      {receipts.length === 0 || query.data === null ? null : (
        <ReceiptsBlock
          receipts={receipts}
          more={moreInHistoryLabel(
            receipts.length,
            COMPOSER_LIMIT,
            query.data.next,
            seenThrough ?? 0,
          )}
          threadRef={props.threadRef}
          undo={undo}
          onHistory={() => setShowHistory(true)}
          onDismiss={() => {
            const through = dismissedThrough(receipts, seenThrough ?? 0);
            updatePreferences({
              transform: (current) => ({
                overrideReceiptsSeenThrough: rememberDismissal(
                  current.overrideReceiptsSeenThrough ?? {},
                  key,
                  through,
                ),
              }),
            });
          }}
        />
      )}
      {showHistory ? (
        <OverrideHistorySheet
          threadRef={props.threadRef}
          onChanged={query.refresh}
          onClose={() => setShowHistory(false)}
        />
      ) : null}
    </>
  );
}

function ReceiptsBlock(props: {
  readonly receipts: ReadonlyArray<OverrideReceipt>;
  readonly more: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly undo: ReceiptUndo;
  readonly onHistory: () => void;
  readonly onDismiss: () => void;
}) {
  const { receipts, more } = props;
  return (
    <View
      accessibilityRole="summary"
      accessibilityLabel="Override changes by agents"
      className="mx-3 mb-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2"
    >
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 font-weave-bold text-sm text-foreground">
          {`Overrides · ${receipts.length === 1 ? "1 change by an agent" : `${receipts.length} changes by agents`}`}
        </Text>
        <Button
          label="History"
          size="compact"
          tone="text"
          accessibilityLabel="Override change history"
          accessibilityHint="Lists every agent change to an override that reaches this thread"
          onPress={props.onHistory}
        />
        <Button
          label="Dismiss"
          size="compact"
          tone="text"
          accessibilityLabel="Dismiss override changes"
          accessibilityHint="Hides these changes on this device; History keeps them"
          onPress={props.onDismiss}
        />
      </View>
      {receipts.slice(0, COMPOSER_LIMIT).map((receipt) => (
        <OverrideReceiptRow
          key={receipt.key}
          receipt={receipt}
          threadRef={props.threadRef}
          undo={props.undo}
        />
      ))}
      {more === null ? null : (
        <View className="items-start">
          <Button label={more} size="compact" tone="text" onPress={props.onHistory} />
        </View>
      )}
    </View>
  );
}

function OverrideHistorySheet(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Sheet title="Override changes" fullHeight onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        <OverrideActivityHistory threadRef={props.threadRef} onChanged={props.onChanged} />
      </ScrollView>
    </Sheet>
  );
}

/** Every override change agents made that reaches the thread, newest first, with Undo. */
export function OverrideActivityHistory(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const before = cursors.at(-1);
  const query = useEnvironmentQuery(
    canRead
      ? threadRecordActivity({
          environmentId,
          input: { threadId, ...(before === undefined ? {} : { before }) },
        })
      : null,
  );
  // `onChanged` reads the first page. A successful write already reads older pages again through
  // this client's write count; a failed one may have met a newer revision.
  const undo = useReceiptUndo(props.threadRef, (succeeded) => {
    if (!succeeded && before !== undefined) query.refresh();
    props.onChanged();
  });
  const receipts =
    query.data === null ? [] : overrideReceipts(query.data.items, threadId, query.dataUpdatedAt);
  const next = query.data?.next ?? null;
  return (
    <View accessibilityLabel="Agent override changes" className="gap-1">
      <Text
        accessibilityRole="header"
        className="px-1 font-weave-bold text-xs text-foreground-muted"
      >
        Agent override changes
      </Text>
      {!canRead ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">
          This connection cannot read override changes.
        </Text>
      ) : query.error !== null ? (
        <Text selectable className="px-1 text-sm text-danger-foreground">
          {`Could not load override changes. ${query.error}`}
        </Text>
      ) : query.data === null ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">Loading…</Text>
      ) : receipts.length === 0 ? (
        <Text className="px-1 font-sans text-sm text-foreground-secondary">
          No agent has changed an override that reaches this thread.
        </Text>
      ) : (
        <View className="rounded-2xl border border-border bg-card-alt px-3.5">
          {receipts.map((receipt) => (
            <OverrideReceiptRow
              key={receipt.key}
              receipt={receipt}
              threadRef={props.threadRef}
              undo={undo}
            />
          ))}
        </View>
      )}
      {canRead && (cursors.length > 0 || next !== null) ? (
        <View className="flex-row flex-wrap gap-2">
          {cursors.length > 0 ? (
            <Button
              label="Newer changes"
              size="compact"
              onPress={() => setCursors(cursors.slice(0, -1))}
            />
          ) : null}
          {next !== null ? (
            <Button
              label="Older changes"
              size="compact"
              onPress={() => setCursors([...cursors, next])}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
