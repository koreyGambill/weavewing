import {
  decisionScopeLabel,
  overrideNotificationId,
  OVERRIDE_NOTIFICATION_PREFIX,
  type Notification,
  type EnvironmentId,
  type ThreadId,
  type ThreadRecordDraft,
  type ThreadRecordEntry,
  type ThreadRecordOverrideActivity,
  type ThreadRecordOverrideAction,
  type ThreadRecordRetireInput,
  type ThreadRecordReviseInput,
} from "@weave/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { latestRunCompletedAt } from "./state/models.ts";

const OVERRIDE_ACTION_TITLE: Record<ThreadRecordOverrideAction, string> = {
  applied: "Agent applied override",
  updated: "Agent updated override",
  ended: "Agent deleted override",
};

/** How a receipt names an environment-wide override, which reaches every thread of every project. */
const ENVIRONMENT_WIDE_SCOPE = "All projects in this environment";

/** One field of an override, as it read before the agent's change and after it. */
export interface OverrideFieldChange {
  readonly field: "label" | "text" | "appliesTo" | "until";
  readonly name: string;
  /** Absent when the override did not exist before, or its earlier wording is not visible here. */
  readonly before?: string;
  /** Absent when the change ended the override. */
  readonly after?: string;
}

/**
 * The user's undo of an agent's override change, through the same revision-checked operation the
 * Overrides view uses: retire what was applied, revise back what was updated, restore what was
 * ended. `input.threadId` is the thread that holds the entry, which may be another thread.
 */
export type OverrideUndo =
  | { readonly kind: "retire" | "restore"; readonly input: ThreadRecordRetireInput }
  | { readonly kind: "revise"; readonly input: ThreadRecordReviseInput };

/** A thread a receipt names other than the one being viewed. */
export interface OverrideReceiptThread {
  readonly threadId: ThreadId;
  /** The server's title for it; absent from older servers and for a deleted thread. */
  readonly title: string | undefined;
}

/** An agent's override change as a receipt: what it did, why, where it reaches and how to undo it. */
export interface OverrideReceipt {
  readonly key: string;
  readonly sequence: number;
  readonly action: ThreadRecordOverrideAction;
  readonly title: string;
  readonly reason: string;
  readonly label: string;
  readonly scope: string;
  /** When the override ends, or ended, as the agent's revision set it. */
  readonly until: string | undefined;
  readonly writtenAt: string;
  /** The thread whose agent made the change; absent when it was this thread's own agent. */
  readonly actor: OverrideReceiptThread | undefined;
  /** The thread that holds the entry, where Undo acts; absent when it is this thread. */
  readonly target: OverrideReceiptThread | undefined;
  readonly changes: ReadonlyArray<OverrideFieldChange>;
  /** How to undo it now, or why it can no longer be undone from here. */
  readonly undo: OverrideUndo | { readonly blocked: string };
}

const FIELD_NAMES = {
  label: "Title",
  text: "Override",
  appliesTo: "Covers",
  until: "Ends",
} as const satisfies Record<OverrideFieldChange["field"], string>;

function recordDraft(entry: ThreadRecordEntry): ThreadRecordDraft {
  const { kind, label, text, appliesTo, until, source } = entry;
  return {
    kind,
    label,
    text,
    appliesTo,
    ...(until === undefined ? {} : { until }),
    ...(source === undefined ? {} : { source }),
  };
}

function fieldChanges(
  action: ThreadRecordOverrideAction,
  entry: ThreadRecordEntry,
  before: ThreadRecordEntry | undefined,
): ReadonlyArray<OverrideFieldChange> {
  const fields = Object.keys(FIELD_NAMES) as Array<OverrideFieldChange["field"]>;
  if (action === "ended")
    return fields.flatMap((field) =>
      entry[field] === undefined ? [] : [{ field, name: FIELD_NAMES[field], before: entry[field] }],
    );
  return fields.flatMap((field) => {
    const after = entry[field];
    const prior = action === "updated" ? before?.[field] : undefined;
    if (before !== undefined && action === "updated" && prior === after) return [];
    return [
      {
        field,
        name: FIELD_NAMES[field],
        ...(prior === undefined ? {} : { before: prior }),
        ...(after === undefined ? {} : { after }),
      },
    ];
  });
}

function undoFor(
  { entry, before, current }: ThreadRecordOverrideActivity,
  action: ThreadRecordOverrideAction,
  nowMs: number,
): OverrideReceipt["undo"] {
  if (current.revision !== entry.revision)
    return { blocked: "It changed again since, so Undo would overwrite a newer version." };
  const target = { threadId: entry.threadId, id: entry.id, expectedRevision: entry.revision };
  const ended = (until: string | undefined) => until !== undefined && Date.parse(until) <= nowMs;
  switch (action) {
    case "applied":
      return current.state === "active" && !ended(current.until)
        ? { kind: "retire", input: target }
        : { blocked: "It has already ended." };
    case "updated":
      if (current.state !== "active" || ended(current.until))
        return { blocked: "It has already ended." };
      if (before === undefined)
        return { blocked: "Its earlier version is not visible from this thread." };
      if (ended(before.until)) return { blocked: "Its earlier end date has passed." };
      return { kind: "revise", input: { ...target, entry: recordDraft(before) } };
    case "ended":
      if (current.state !== "retired") return { blocked: "It is no longer ended." };
      if (ended(current.until)) return { blocked: "Its end date has passed." };
      return { kind: "restore", input: target };
  }
}

/**
 * How a receipt names where an override reaches. A thread-only override held by another thread
 * names that thread, so it never reads as reaching the one being viewed.
 */
function scopeLabel(entry: ThreadRecordEntry, target: OverrideReceiptThread | undefined): string {
  const scope = entry.scope ?? { kind: "thread" };
  if (scope.kind === "everywhere") return ENVIRONMENT_WIDE_SCOPE;
  if (scope.kind === "thread" && target !== undefined)
    return target.title === undefined ? "Only another thread" : `Only “${target.title}”`;
  return decisionScopeLabel(scope);
}

/** The receipt for one item of `threadRecord.activity`, read from the thread `threadId`. */
export function overrideReceipt(
  item: ThreadRecordOverrideActivity,
  threadId: ThreadId,
  nowMs: number,
): OverrideReceipt | null {
  const change = item.entry.overrideChange;
  if (change === undefined) return null;
  const { entry } = item;
  // Changes recorded before agents could act on other threads were made by the holder's own agent.
  const actorId = change.actorThreadId ?? entry.threadId;
  const target =
    entry.threadId === threadId ? undefined : { threadId: entry.threadId, title: item.threadTitle };
  const actor =
    actorId === threadId
      ? undefined
      : {
          threadId: actorId,
          title:
            item.actorThreadTitle ?? (actorId === entry.threadId ? item.threadTitle : undefined),
        };
  return {
    key: `${entry.threadId}:${entry.id}:${entry.revision}`,
    sequence: item.sequence,
    action: change.action,
    title: OVERRIDE_ACTION_TITLE[change.action],
    reason: change.reason,
    label: entry.label,
    scope: scopeLabel(entry, target),
    until: entry.until,
    writtenAt: entry.writtenAt,
    actor,
    target,
    changes: fieldChanges(change.action, entry, item.before),
    undo: undoFor(item, change.action, nowMs),
  };
}

export function pendingOverrideSignal(
  notifications: ReadonlyArray<Notification>,
  issuer: ThreadId,
): string {
  return JSON.stringify(
    notifications
      .filter(
        (item) =>
          item.threadId === issuer &&
          item.readAt === null &&
          item.id.startsWith(OVERRIDE_NOTIFICATION_PREFIX),
      )
      .map((item) => item.id)
      .sort(),
  );
}

export function pendingOverrideReceipts(
  items: ReadonlyArray<ThreadRecordOverrideActivity>,
  notifications: ReadonlyArray<Notification>,
  threadId: ThreadId,
  nowMs: number,
) {
  const pending = new Set(
    notifications.filter((item) => item.readAt === null).map((item) => item.id),
  );
  return items.flatMap((item) => {
    const receipt = overrideReceipt(item, threadId, nowMs);
    if (receipt === null || receipt.actor !== undefined) return [];
    const { threadId: holder, id, revision } = item.entry;
    const notificationId = overrideNotificationId(holder, id, revision);
    return pending.has(notificationId) ? [{ ...receipt, notificationId }] : [];
  });
}

/** Receipts for `items`, newest first, keeping only changes newer than `seenThrough`. */
export function overrideReceipts(
  items: ReadonlyArray<ThreadRecordOverrideActivity>,
  threadId: ThreadId,
  nowMs: number,
  seenThrough = 0,
): ReadonlyArray<OverrideReceipt> {
  return items.flatMap((item) => {
    if (item.sequence <= seenThrough) return [];
    const receipt = overrideReceipt(item, threadId, nowMs);
    return receipt === null ? [] : [receipt];
  });
}

/**
 * What the block above the composer says of the receipts beyond the `limit` it lists: the exact
 * count when the first page holds every unseen change, or "More in History" while an older page,
 * which starts below `next`, may still hold one newer than `seenThrough`. Null when it leaves
 * nothing out.
 */
export function moreInHistoryLabel(
  receipts: number,
  limit: number,
  next: number | null,
  seenThrough = 0,
): string | null {
  if (next !== null && next - 1 > seenThrough) return "More in History";
  const hidden = receipts - limit;
  if (hidden <= 0) return null;
  return hidden === 1 ? "1 more in History" : `${hidden} more in History`;
}

/**
 * How long a burst of run changes the first activity page collects before it reads again, as
 * `refreshTriggerWindowMs`. Older pages refresh on this client's own writes, so they read at once.
 */
export function overrideActivityRefreshWindowMs({
  input,
}: {
  readonly input: { readonly before?: number | undefined };
}): number | undefined {
  return input.before === undefined ? 2_000 : undefined;
}

/**
 * Counts this client's thread record writes in an environment. History pages older than the first
 * refresh on it rather than on every run, because only such a write changes what they can undo.
 */
export const threadRecordWrites = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`thread-record:writes:${environmentId}`)),
);

/** Marks a thread record write in `environmentId`, so open older History pages read again. */
export function noteThreadRecordWrite(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
): void {
  registry.update(threadRecordWrites(environmentId), (count) => count + 1);
}

// Enough threads for everyday use; the oldest dismissal drops first, and its receipts return once.
const DISMISSED_THREADS = 300;

/**
 * `seenThrough` with `key`, a scoped thread key, dismissed through `sequence`. It never moves a
 * thread back and keeps the newest dismissals when it holds too many threads.
 */
export function rememberDismissal(
  seenThrough: Readonly<Record<string, number>>,
  key: string,
  sequence: number,
): Readonly<Record<string, number>> {
  if ((seenThrough[key] ?? 0) >= sequence) return seenThrough;
  const { [key]: _previous, ...rest } = seenThrough;
  const kept = Object.entries(rest).slice(-(DISMISSED_THREADS - 1));
  return { ...Object.fromEntries(kept), [key]: sequence };
}

/** The sequence to remember once `receipts` are dismissed, never moving back. */
export function dismissedThrough(
  receipts: ReadonlyArray<Pick<OverrideReceipt, "sequence">>,
  seenThrough = 0,
): number {
  return receipts.reduce((highest, { sequence }) => Math.max(highest, sequence), seenThrough);
}

/**
 * The newest run that finished among `threads`, as a key that changes only when another run
 * finishes. Another thread's agent can change an override that reaches an idle thread, and it
 * writes while its own run is open, so a finished run anywhere is when to read activity again.
 */
export function latestRunEnd(
  threads: ReadonlyArray<Parameters<typeof latestRunCompletedAt>[0]>,
): string | null {
  let latest: string | null = null;
  for (const thread of threads) {
    const completedAt = latestRunCompletedAt(thread);
    if (completedAt === null) continue;
    const key = `${completedAt}|${thread.latestRunId}`;
    if (latest === null || key > latest) latest = key;
  }
  return latest;
}
