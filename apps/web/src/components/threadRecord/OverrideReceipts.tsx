import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  dismissedThrough,
  moreInHistoryLabel,
  overrideReceipts,
  type OverrideReceipt,
  type OverrideReceiptThread,
  type OverrideUndo,
} from "@weave/client-runtime/override-activity";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { SlidersHorizontalIcon } from "lucide-react";
import { useContext, useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerBanner } from "../chat/ComposerBanner";
import { openOverrideHistory } from "../decisions/decisionReveal";
import { SideToolEmpty, SideToolTime, useSideToolPreferences } from "../SideToolFrame";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useOverrideReceiptsSeenThrough, useOverrideReceiptsStore } from "./overrideReceiptsStore";
import {
  threadRecordActivity,
  threadRecordRestore,
  threadRecordRetire,
  threadRecordRevise,
} from "./threadRecordState";

/** How many changes the block above the composer lists before pointing at History. */
const COMPOSER_LIMIT = 3;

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
}: {
  readonly receipt: OverrideReceipt;
  readonly threadRef: ScopedThreadRef;
  readonly undo: ReceiptUndo;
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
    </li>
  );
}

/**
 * Agent override changes that reach this thread and the user has not dismissed, above the
 * composer. It asks for nothing and counts toward nothing waiting; with no such change it renders
 * nothing. Dismissing hides what it lists on this device; History in Context's Overrides keeps all.
 */
export function ComposerOverrideReceipts({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    canRead ? threadRecordActivity({ environmentId, input: { threadId } }) : null,
  );
  const seenThrough = useOverrideReceiptsSeenThrough(threadRef);
  const dismiss = useOverrideReceiptsStore((state) => state.dismiss);
  // A successful undo refreshes activity itself; a failed one may have met a newer revision.
  const undo = useReceiptUndo(threadRef, (succeeded) => {
    if (!succeeded) query.refresh();
  });
  if (query.data === null) return null;
  const receipts = overrideReceipts(query.data.items, threadId, query.dataUpdatedAt, seenThrough);
  if (receipts.length === 0) return null;
  const shown = receipts.slice(0, COMPOSER_LIMIT);
  const more = moreInHistoryLabel(receipts.length, COMPOSER_LIMIT, query.data.next, seenThrough);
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
          <span className="text-muted-foreground">
            {receipts.length === 1
              ? "1 change by an agent"
              : `${receipts.length} changes by agents`}
          </span>
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <Button size="xs" variant="outline" onClick={() => openOverrideHistory(threadRef)}>
            History
          </Button>
          <ComposerBanner.Dismiss
            aria-label="Dismiss override changes"
            onClick={() => dismiss(threadRef, dismissedThrough(receipts, seenThrough))}
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      <ComposerBanner.Children>
        <ul className="max-h-64 divide-y overflow-y-auto">
          {shown.map((receipt) => (
            <OverrideReceiptRow
              key={receipt.key}
              receipt={receipt}
              threadRef={threadRef}
              undo={undo}
            />
          ))}
        </ul>
        {more === null ? null : (
          <Button size="xs" variant="ghost" onClick={() => openOverrideHistory(threadRef)}>
            {more}
          </Button>
        )}
      </ComposerBanner.Children>
    </ComposerBanner.Root>
  );
}

/**
 * Every override change agents made that reaches the thread, newest first, dismissed or not, with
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
