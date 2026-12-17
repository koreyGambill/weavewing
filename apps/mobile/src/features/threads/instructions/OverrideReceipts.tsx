import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  dismissedThrough,
  overrideReceipts,
  type OverrideReceipt,
  type OverrideUndo,
} from "@weave/client-runtime/override-activity";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { useThreadShell } from "../../../state/entities";
import { useEnvironmentQuery } from "../../../state/query";
import { useEnvironmentScope } from "../../../state/session";
import {
  overrideReceiptsSeenThroughAtom,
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
function useReceiptUndo(threadRef: ScopedThreadRef, onChanged: () => void) {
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
    onChanged();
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

function SourceThread(props: { readonly threadRef: ScopedThreadRef }) {
  const title = useThreadShell(props.threadRef)?.title ?? "another thread";
  return <>{title}</>;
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
        {receipt.sourceThreadId === undefined ? (
          "this thread's agent"
        ) : (
          <>
            {"the agent in "}
            <SourceThread
              threadRef={scopeThreadRef(props.threadRef.environmentId, receipt.sourceThreadId)}
            />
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
 * nothing. Dismissing hides what it lists while the app runs; the thread's Overrides history keeps
 * every change.
 */
export function ThreadOverrideReceipts(props: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    canRead ? threadRecordActivity({ environmentId, input: { threadId } }) : null,
  );
  const key = scopedThreadKey(props.threadRef);
  const seen = useAtomValue(overrideReceiptsSeenThroughAtom);
  const setSeen = useAtomSet(overrideReceiptsSeenThroughAtom);
  const undo = useReceiptUndo(props.threadRef, query.refresh);
  if (query.data === null) return null;
  const seenThrough = seen[key] ?? 0;
  const receipts = overrideReceipts(
    query.data.items,
    threadId,
    query.successResult?.timestamp ?? 0,
    seenThrough,
  );
  if (receipts.length === 0) return null;
  const more = Math.max(0, receipts.length - COMPOSER_LIMIT) + (query.data.next === null ? 0 : 1);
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
          label="Dismiss"
          size="compact"
          tone="text"
          accessibilityLabel="Dismiss override changes"
          accessibilityHint="Hides these changes here; the thread's Overrides history keeps them"
          onPress={() => setSeen({ ...seen, [key]: dismissedThrough(receipts, seenThrough) })}
        />
      </View>
      {receipts.slice(0, COMPOSER_LIMIT).map((receipt) => (
        <OverrideReceiptRow
          key={receipt.key}
          receipt={receipt}
          threadRef={props.threadRef}
          undo={undo}
        />
      ))}
      {more > 0 ? (
        <Text className="font-sans text-xs text-foreground-muted">
          More in the thread's details, under Overrides history.
        </Text>
      ) : null}
    </View>
  );
}

/** Every override change agents made that reaches the thread, newest first, with Undo. */
export function OverrideActivityHistory(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const before = cursors.at(-1);
  const query = useEnvironmentQuery(
    threadRecordActivity({
      environmentId,
      input: { threadId, ...(before === undefined ? {} : { before }) },
    }),
  );
  const undo = useReceiptUndo(props.threadRef, () => {
    query.refresh();
    props.onChanged();
  });
  const receipts =
    query.data === null
      ? []
      : overrideReceipts(query.data.items, threadId, query.successResult?.timestamp ?? 0);
  const next = query.data?.next ?? null;
  return (
    <View accessibilityLabel="Agent override changes" className="gap-1">
      <Text
        accessibilityRole="header"
        className="px-1 font-weave-bold text-xs text-foreground-muted"
      >
        Agent override changes
      </Text>
      {query.error !== null ? (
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
      {cursors.length > 0 || next !== null ? (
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
