import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  pendingOverrideReceipts,
  overrideReceipts,
  type OverrideReceipt,
  type OverrideReceiptThread,
  type OverrideUndo,
} from "@weave/client-runtime/override-activity";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type NotificationId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Sheet } from "../../../components/ui/Sheet";
import { useThreadShell } from "../../../state/entities";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentPresentation } from "../../../state/presentation";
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

export function ThreadOverrideReceipts({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return <PendingOverrideReceipts key={scopedThreadKey(threadRef)} threadRef={threadRef} />;
}

function PendingOverrideReceipts({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const [acknowledging, setAcknowledging] = useState(false);
  const before = cursors.at(-1);
  const query = useEnvironmentQuery(
    canRead
      ? threadRecordActivity({
          environmentId,
          input: { threadId, pendingOnly: true, ...(before === undefined ? {} : { before }) },
        })
      : null,
  );
  // The connection pill already explains a failed read while the computer is unreachable.
  const connected =
    useEnvironmentPresentation(environmentId).presentation?.connection.phase === "connected";
  const failed = connected && query.error !== null;
  const canAcknowledge = useAtomValue(
    serverEnvironment.updateNotifications.permissionAtom(environmentId),
  );
  const acknowledge = useAtomCommand(serverEnvironment.updateNotifications, COMMAND_OPTIONS);
  const [showHistory, setShowHistory] = useState(false);
  const undo = useReceiptUndo(threadRef, query.refresh);
  const receipts =
    !canRead || query.data === null
      ? []
      : pendingOverrideReceipts(query.data, threadId, query.dataUpdatedAt);
  const next = query.data?.pendingOnly === true ? query.data.next : null;
  const paginated = before !== undefined || next !== null;
  const emptyPage =
    paginated && receipts.length === 0 && query.data !== null && !query.isPending && !query.error;
  const count =
    receipts.length === 1 ? "1 change by an agent" : `${receipts.length} changes by agents`;
  const summary = emptyPage
    ? "No pending changes on this page"
    : receipts.length > 0
      ? `${count}${paginated ? " on this page" : ""}`
      : null;
  async function ack(id: NotificationId) {
    if (!canAcknowledge || acknowledging) return;
    setAcknowledging(true);
    const result = await acknowledge({
      environmentId,
      input: { ids: [id], action: { type: "acknowledge" } },
    });
    if (result._tag === "Success") query.refresh();
    else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert("Could not acknowledge the override change", "Try again.");
    }
    setAcknowledging(false);
  }

  return (
    <>
      {canRead && (receipts.length > 0 || before !== undefined || next !== null || failed) ? (
        <ReceiptsBlock
          receipts={receipts}
          summary={summary}
          threadRef={threadRef}
          undo={undo}
          onHistory={() => setShowHistory(true)}
          onAcknowledge={canAcknowledge ? (id) => void ack(id) : undefined}
          acknowledging={acknowledging || query.isPending}
          onNewer={before === undefined ? undefined : () => setCursors(cursors.slice(0, -1))}
          onOlder={next === null ? undefined : () => setCursors([...cursors, next])}
          error={failed ? "Could not load override changes." : null}
          onRetry={query.refresh}
        />
      ) : null}
      {showHistory ? (
        <OverrideHistorySheet threadRef={threadRef} onClose={() => setShowHistory(false)} />
      ) : null}
    </>
  );
}

function ReceiptsBlock(props: {
  readonly receipts: ReadonlyArray<OverrideReceipt & { readonly notificationId: NotificationId }>;
  readonly summary: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly undo: ReceiptUndo;
  readonly onHistory: () => void;
  readonly acknowledging: boolean;
  readonly onNewer: (() => void) | undefined;
  readonly onOlder: (() => void) | undefined;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly onAcknowledge: ((id: NotificationId) => void) | undefined;
}) {
  const { receipts } = props;
  return (
    <View
      accessibilityRole="summary"
      accessibilityLabel="Override changes by agents"
      className="mx-3 mb-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2"
    >
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 font-weave-bold text-sm text-foreground">
          {props.summary === null ? "Overrides" : `Overrides · ${props.summary}`}
        </Text>
        <Button
          label="History"
          size="compact"
          tone="text"
          accessibilityLabel="Override change history"
          accessibilityHint="Lists every agent change to an override that reaches this thread"
          onPress={props.onHistory}
        />
      </View>
      {props.error ? (
        <Button label={`${props.error} Retry`} size="compact" onPress={props.onRetry} />
      ) : null}
      <View className="flex-row gap-2">
        {props.onNewer ? <Button label="Newer" size="compact" onPress={props.onNewer} /> : null}
        {props.onOlder ? <Button label="Older" size="compact" onPress={props.onOlder} /> : null}
      </View>
      <ScrollView className="max-h-64" nestedScrollEnabled>
        {receipts.map((receipt) => (
          <View key={receipt.key}>
            <OverrideReceiptRow receipt={receipt} threadRef={props.threadRef} undo={props.undo} />
            {props.onAcknowledge ? (
              <View className="items-start">
                <Button
                  label="Acknowledge"
                  disabled={props.acknowledging}
                  size="compact"
                  onPress={() => props.onAcknowledge?.(receipt.notificationId)}
                />
              </View>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function OverrideHistorySheet(props: {
  readonly threadRef: ScopedThreadRef;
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
        <OverrideActivityHistory threadRef={props.threadRef} />
      </ScrollView>
    </Sheet>
  );
}

/** Every override change agents made that reaches the thread, newest first, with Undo. */
export function OverrideActivityHistory(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onChanged?: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const before = cursors.at(-1);
  const firstPage = useEnvironmentQuery(
    canRead ? threadRecordActivity({ environmentId, input: { threadId } }) : null,
  );
  const olderPage = useEnvironmentQuery(
    canRead && before !== undefined
      ? threadRecordActivity({ environmentId, input: { threadId, before } })
      : null,
  );
  const query = before === undefined ? firstPage : olderPage;
  const undo = useReceiptUndo(props.threadRef, (succeeded) => {
    // Both History entry points share the composer's first page. Writes refresh older pages.
    firstPage.refresh();
    if (!succeeded && before !== undefined) olderPage.refresh();
    props.onChanged?.();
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
