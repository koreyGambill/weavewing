import {
  decisionScopeLabel,
  type ThreadId,
  type ThreadRecordDraft,
  type ThreadRecordEntry,
  type ThreadRecordOverrideActivity,
  type ThreadRecordOverrideAction,
  type ThreadRecordRetireInput,
  type ThreadRecordReviseInput,
} from "@weave/contracts";

export const OVERRIDE_ACTION_TITLE: Record<ThreadRecordOverrideAction, string> = {
  applied: "Agent applied override",
  updated: "Agent updated override",
  ended: "Agent deleted override",
};

/** How a receipt names an environment-wide override, which reaches every thread of every project. */
export const ENVIRONMENT_WIDE_SCOPE = "All projects in this environment";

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
  /** The thread that holds the entry when it is not the one being viewed. */
  readonly sourceThreadId: ThreadId | undefined;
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
      return current.state === "active"
        ? { kind: "retire", input: target }
        : { blocked: "It has already ended." };
    case "updated":
      if (current.state !== "active") return { blocked: "It has already ended." };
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

/** The receipt for one item of `threadRecord.activity`, read from the thread `threadId`. */
export function overrideReceipt(
  item: ThreadRecordOverrideActivity,
  threadId: ThreadId,
  nowMs: number,
): OverrideReceipt | null {
  const change = item.entry.overrideChange;
  if (change === undefined) return null;
  const { entry } = item;
  return {
    key: `${entry.threadId}:${entry.id}:${entry.revision}`,
    sequence: item.sequence,
    action: change.action,
    title: OVERRIDE_ACTION_TITLE[change.action],
    reason: change.reason,
    label: entry.label,
    scope:
      entry.scope?.kind === "everywhere"
        ? ENVIRONMENT_WIDE_SCOPE
        : decisionScopeLabel(entry.scope ?? { kind: "thread" }),
    until: entry.until,
    writtenAt: entry.writtenAt,
    sourceThreadId: entry.threadId === threadId ? undefined : entry.threadId,
    changes: fieldChanges(change.action, entry, item.before),
    undo: undoFor(item, change.action, nowMs),
  };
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

/** The sequence to remember once `receipts` are dismissed, never moving back. */
export function dismissedThrough(
  receipts: ReadonlyArray<Pick<OverrideReceipt, "sequence">>,
  seenThrough = 0,
): number {
  return receipts.reduce((highest, { sequence }) => Math.max(highest, sequence), seenThrough);
}
