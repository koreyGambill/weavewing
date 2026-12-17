import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  pendingOverrideReceipts,
  overrideReceipts,
  type OverrideReceipt,
  type OverrideReceiptThread,
  type OverrideUndo,
} from "@weave/client-runtime/override-activity";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type NotificationId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { SlidersHorizontalIcon } from "lucide-react";
import { useContext, useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerBanner } from "../chat/ComposerBanner";
import { openOverrideHistory } from "../decisions/decisionReveal";
import { SideToolEmpty, SideToolTime, useSideToolPreferences } from "../SideToolFrame";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  threadRecordActivity,
  threadRecordRestore,
  threadRecordRetire,
  threadRecordRevise,
} from "./threadRecordState";

const UNDONE_TITLE = {
  applied: "Override removed",
  updated: "Earlier wording restored",
  ended: "Override back in force",
} as const;

/**
 * Undo for a receipt through the user's revision-checked retire, revise and restore. Each
 * receipt's undo stays local once it succeeds, so the row says so instead of offering it again.
 */
function useReceiptUndo(threadRef: ScopedThreadRef, onSettled: (succeeded: boolean) => void) {
  const { environmentId } = threadRef;
  const registry = useContext(RegistryContext);
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const canRevise = useAtomValue(threadRecordRevise.permissionAtom(environmentId));
  const canRestore = useAtomValue(threadRecordRestore.permissionAtom(environmentId));
  const retire = useAtomCommand(threadRecordRetire);
  const revise = useAtomCommand(threadRecordRevise);
  const restore = useAtomCommand(threadRecordRestore);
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
    // The write refreshes the holder's activity; an override another thread holds also reaches
    // this one, whose first page both the composer and History read.
    if (result._tag === "Success" && undo.input.threadId !== threadRef.threadId) {
      registry.refresh(
        threadRecordActivity({ environmentId, input: { threadId: threadRef.threadId } }),
      );
    }
    onSettled(result._tag === "Success");
    if (result._tag === "Success") {
      setUndone((keys) => new Set([...keys, receipt.key]));
      toastManager.add(
        stackedThreadToast({ type: "success", title: UNDONE_TITLE[receipt.action] }),
      );
    } else {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not undo the override change",
          description: formatEnvironmentQueryError(result.cause),
        }),
      );
    }
  }
  return { busy, undone, allowed, run };
}

type ReceiptUndo = ReturnType<typeof useReceiptUndo>;

/** Another thread a receipt names, by the server's title, else the one this client knows. */
function ReceiptThread({
  thread,
  environmentId,
}: {
  readonly thread: OverrideReceiptThread;
  readonly environmentId: ScopedThreadRef["environmentId"];
}) {
  const threadRef = scopeThreadRef(environmentId, thread.threadId);
  const known = useThreadShell(threadRef)?.title;
  return (
    <ThreadOpenLink thread={threadRef} className="underline underline-offset-2">
      {thread.title ?? known ?? "another thread"}
    </ThreadOpenLink>
  );
}

function FieldValue({ field, value }: { readonly field: string; readonly value: string }) {
  const utc = useSideToolPreferences((state) => state.utc);
  return field === "until" ? (
    <SideToolTime value={value} utc={utc} />
  ) : (
    <span className="whitespace-pre-wrap wrap-anywhere">{value}</span>
  );
}

/**
 * One agent change to an override: what it did and why, who made it and where, what it covers and
 * until when, each changed field before and after, and Undo while it is still safe.
 */
function OverrideReceiptRow({
  receipt,
  threadRef,
  undo,
  onAcknowledge,
  acknowledging = false,
}: {
  readonly receipt: OverrideReceipt;
  readonly threadRef: ScopedThreadRef;
  readonly undo: ReceiptUndo;
  readonly acknowledging?: boolean;
  readonly onAcknowledge?: (() => void) | undefined;
}) {
  const utc = useSideToolPreferences((state) => state.utc);
  const plan = receipt.undo;
  const undone = undo.undone.has(receipt.key);
  return (
    <li className="flex flex-col gap-1 py-1.5 text-xs" data-override-receipt={receipt.action}>
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <span className="font-medium">{receipt.title}</span>
        <span className="min-w-0 wrap-anywhere">{receipt.label}</span>
        <span className="text-muted-foreground">
          <SideToolTime value={receipt.writtenAt} utc={utc} />
        </span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-muted-foreground">
        <dt>Why</dt>
        <dd className="min-w-0 wrap-anywhere text-foreground">{receipt.reason}</dd>
        <dt>By</dt>
        <dd className="min-w-0 wrap-anywhere">
          {receipt.actor === undefined ? (
            "This thread's agent"
          ) : (
            <>
              The agent in{" "}
              <ReceiptThread thread={receipt.actor} environmentId={threadRef.environmentId} />
            </>
          )}
        </dd>
        {receipt.target === undefined ? null : (
          <>
            <dt>Thread</dt>
            <dd className="min-w-0 wrap-anywhere">
              <ReceiptThread thread={receipt.target} environmentId={threadRef.environmentId} />
            </dd>
          </>
        )}
        <dt>Scope</dt>
        <dd>{receipt.scope}</dd>
        {receipt.until === undefined ? null : (
          <>
            <dt>{receipt.action === "ended" ? "Was to end" : "Ends"}</dt>
            <dd>
              <SideToolTime value={receipt.until} utc={utc} />
            </dd>
          </>
        )}
      </dl>
      {receipt.changes.length === 0 ? null : (
        <dl className="flex flex-col gap-0.5 border-l-2 pl-2">
          {receipt.changes.map((change) => (
            <div key={change.field} className="grid grid-cols-[auto_1fr] gap-x-2">
              <dt className="text-muted-foreground">{change.name}</dt>
              <dd className="flex min-w-0 flex-col">
                {change.before === undefined ? null : (
                  <span aria-label={`Before: ${change.before}`}>
                    <span className="text-muted-foreground">Before </span>
                    <span className={change.after === undefined ? "" : "line-through opacity-70"}>
                      <FieldValue field={change.field} value={change.before} />
                    </span>
                  </span>
                )}
                {change.after === undefined ? null : (
                  <span>
                    {change.before === undefined ? null : (
                      <span className="text-muted-foreground">After </span>
                    )}
                    <FieldValue field={change.field} value={change.after} />
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {undone ? (
          <span className="text-muted-foreground">You undid this.</span>
        ) : "blocked" in plan ? (
          <span className="text-muted-foreground">{plan.blocked}</span>
        ) : undo.allowed(plan) ? (
          <Button
            size="xs"
            variant="outline"
            disabled={undo.busy !== null}
            onClick={() => void undo.run(receipt, plan)}
          >
            Undo
          </Button>
        ) : (
          <span className="text-muted-foreground">This connection can’t change overrides.</span>
        )}
      </div>
      {onAcknowledge ? (
        <div>
          <Button size="xs" variant="outline" disabled={acknowledging} onClick={onAcknowledge}>
            Acknowledge
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export function ComposerOverrideReceipts({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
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
  const canAcknowledge = useAtomValue(
    serverEnvironment.updateNotifications.permissionAtom(environmentId),
  );
  const acknowledge = useAtomCommand(serverEnvironment.updateNotifications, {
    reportFailure: false,
  });

  const undo = useReceiptUndo(threadRef, (succeeded) => {
    if (!succeeded) query.refresh();
  });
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
    else {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not acknowledge the override change",
        }),
      );
    }
    setAcknowledging(false);
  }
  if (!canRead) return null;
  if (receipts.length === 0 && before === undefined && !query.error && next === null) return null;
  return (
    <ComposerBanner.Root
      role="region"
      aria-label="Override changes by agents"
      detached
      density="comfortable"
      data-composer-override-receipts
      className="mb-1.5"
    >
      <ComposerBanner.Row layout="wrap-actions">
        <ComposerBanner.Icon className="h-(--composer-banner-icon-column) self-start">
          <SlidersHorizontalIcon />
        </ComposerBanner.Icon>
        <ComposerBanner.Content className="flex-wrap items-baseline gap-x-1.5">
          <span className="font-medium leading-7 sm:leading-6">Overrides</span>
          {summary !== null ? <span className="text-muted-foreground">{summary}</span> : null}
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          {before !== undefined ? (
            <Button size="xs" variant="outline" onClick={() => setCursors(cursors.slice(0, -1))}>
              Newer
            </Button>
          ) : null}
          {next !== null ? (
            <Button size="xs" variant="outline" onClick={() => setCursors([...cursors, next])}>
              Older
            </Button>
          ) : null}
          <Button size="xs" variant="outline" onClick={() => openOverrideHistory(threadRef)}>
            History
          </Button>
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      <ComposerBanner.Children>
        {query.error ? (
          <SideToolEmpty>
            Could not load override changes.{" "}
            <Button size="xs" variant="ghost" onClick={query.refresh}>
              Retry
            </Button>
          </SideToolEmpty>
        ) : null}
        <ul className="max-h-64 divide-y overflow-y-auto">
          {receipts.map((receipt) => (
            <OverrideReceiptRow
              key={receipt.key}
              receipt={receipt}
              threadRef={threadRef}
              undo={undo}
              acknowledging={acknowledging || query.isPending}
              onAcknowledge={canAcknowledge ? () => void ack(receipt.notificationId) : undefined}
            />
          ))}
        </ul>
      </ComposerBanner.Children>
    </ComposerBanner.Root>
  );
}

/**
 * Every override change agents made that reaches the thread, newest first, with
 * the same Undo as the block above the composer.
 */
export function OverrideActivityHistory({
  threadRef,
  onChanged,
}: {
  readonly threadRef: ScopedThreadRef;
  /** An undo here changed the record, so views beside it read it again. */
  readonly onChanged: () => void;
}) {
  const { environmentId, threadId } = threadRef;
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
  const undo = useReceiptUndo(threadRef, (succeeded) => {
    if (!succeeded) query.refresh();
    onChanged();
  });
  const receipts =
    query.data === null ? [] : overrideReceipts(query.data.items, threadId, query.dataUpdatedAt);
  return (
    <section aria-label="Agent override changes" className="border-b text-xs">
      <h3 className="px-2.5 pt-1.5 font-medium text-muted-foreground">Agent override changes</h3>
      {!canRead ? (
        <SideToolEmpty>This connection can’t read override changes.</SideToolEmpty>
      ) : query.error ? (
        <SideToolEmpty>
          {query.error}{" "}
          <Button size="xs" variant="ghost" onClick={query.refresh}>
            Retry
          </Button>
        </SideToolEmpty>
      ) : query.data === null ? (
        <SideToolEmpty>Loading override changes…</SideToolEmpty>
      ) : receipts.length === 0 ? (
        <SideToolEmpty>No agent has changed an override that reaches this thread.</SideToolEmpty>
      ) : (
        <ul className="divide-y px-2.5">
          {receipts.map((receipt) => (
            <OverrideReceiptRow
              key={receipt.key}
              receipt={receipt}
              threadRef={threadRef}
              undo={undo}
            />
          ))}
        </ul>
      )}
      {cursors.length > 0 || query.data?.next != null ? (
        <div className="flex gap-1 p-2">
          <Button
            size="xs"
            variant="ghost"
            disabled={cursors.length === 0}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Newer
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={query.data?.next == null}
            onClick={() => {
              if (query.data?.next != null) setCursors([...cursors, query.data.next]);
            }}
          >
            Older
          </Button>
        </div>
      ) : null}
    </section>
  );
}
