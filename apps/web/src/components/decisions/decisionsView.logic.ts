import {
  type Decision,
  type DecisionExpiry,
  type DecisionId,
  type DecisionNewThreadPreview,
  type DecisionOverview,
  type DecisionScope,
  type DecisionState,
  type ThreadId,
  type ThreadRecordEntry,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import { isOverride } from "@weave/client-runtime/decisions";

export type DecisionsViewTab = "in-force" | "history" | "record" | "new-thread";

const decisionNumber = (id: DecisionId) => Number(id.slice(2));
const newestFirst = (a: Decision, b: Decision) => decisionNumber(b.id) - decisionNumber(a.id);

/**
 * One reach group of In force: the decisions and thread record entries it holds and how many
 * threads it reaches.
 */
export interface DecisionReachGroup {
  readonly kind: DecisionScope["kind"];
  readonly label: string;
  readonly reach: string;
  readonly threadCount: number;
  readonly decisions: ReadonlyArray<Decision>;
  readonly entries: ReadonlyArray<ThreadRecordEntry>;
}

/** Where a record entry applies; an entry without a scope applies to its own thread. */
export const recordEntryScope = (entry: ThreadRecordEntry): DecisionScope =>
  entry.scope ?? { kind: "thread" };

/** A record entry's kind as the Decisions panel names it. */
export const recordKindLabel = (entry: Pick<ThreadRecordEntry, "kind">) =>
  entry.kind === "instruction" ? "Standing instruction" : "Decision";

const REACH_ORDER: ReadonlyArray<DecisionScope["kind"]> = ["thread", "project", "everywhere"];

const threads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

/** A Withdraw or Undo made in this view, as the server returned it. */
export interface LocalDecisionChange {
  readonly decision: Decision;
  readonly withdrawn: boolean;
  /** When the server confirmed the change, on this client's clock. */
  readonly at: number;
}

/**
 * The changes made here that the server has not yet overtaken: a withdraw until the server lists
 * a newer copy in force, and an Undo until the server lists it at least as new or an overview
 * fetched after it arrives. Returns `changes` itself when nothing retires.
 */
export function retireChanges<C extends LocalDecisionChange>(
  inForce: ReadonlyArray<Decision>,
  dataUpdatedAt: number,
  changes: Readonly<Record<string, C>>,
): Readonly<Record<string, C>> {
  const live = Object.entries(changes).filter(([, change]) => {
    const listed = inForce.find(({ id }) => id === change.decision.id);
    const listedAt = listed ? Date.parse(listed.updatedAt) : Number.NEGATIVE_INFINITY;
    const changedAt = Date.parse(change.decision.updatedAt);
    return change.withdrawn
      ? listedAt <= changedAt
      : listedAt < changedAt && dataUpdatedAt <= change.at;
  });
  return live.length === Object.keys(changes).length ? changes : Object.fromEntries(live);
}

/**
 * The In force rows to show: the server's list, plus the rows changes made here keep in place
 * until the view reopens. Pass only changes `retireChanges` kept.
 */
export function reconcileInForce(
  inForce: ReadonlyArray<Decision>,
  changes: Readonly<Record<string, LocalDecisionChange>>,
): { readonly rows: ReadonlyArray<Decision>; readonly withdrawn: ReadonlySet<DecisionId> } {
  const rows = [...inForce];
  const withdrawn = new Set<DecisionId>();
  for (const change of Object.values(changes)) {
    if (change.withdrawn) withdrawn.add(change.decision.id);
    if (!inForce.some(({ id }) => id === change.decision.id)) rows.push(change.decision);
  }
  return { rows, withdrawn };
}

/**
 * In force grouped by reach, narrowest first. Decisions come newest first, then record entries in
 * the order the agent receives them.
 */
export function groupByReach(
  rows: ReadonlyArray<Decision>,
  scopes: DecisionOverview["scopes"],
  records: ReadonlyArray<ThreadRecordEntry> = [],
): ReadonlyArray<DecisionReachGroup> {
  return REACH_ORDER.flatMap((kind) => {
    const decisions = rows.filter(({ scope }) => scope.kind === kind).toSorted(newestFirst);
    const entries = records.filter((entry) => recordEntryScope(entry).kind === kind);
    if (decisions.length === 0 && entries.length === 0) return [];
    const option = scopes.find(({ scope }) => scope.kind === kind);
    const threadCount = option?.threadCount ?? 0;
    const label =
      option?.scope.kind === "project"
        ? `Project ${withoutInvisibleCharacters(option.scope.label)}`
        : kind === "thread"
          ? "This thread"
          : kind === "project"
            ? "Project"
            : "Everywhere";
    const reach =
      kind === "thread"
        ? "only here"
        : kind === "project"
          ? `reaches ${threads(threadCount)}`
          : `reaches all ${threads(threadCount)}`;
    return [{ kind, label, reach, threadCount, decisions, entries }];
  });
}

/** What Withdraw does to a decision's reach, for its tooltip. */
export function withdrawHelp(group: Pick<DecisionReachGroup, "kind" | "label" | "threadCount">) {
  switch (group.kind) {
    case "thread":
      return "Stop applying it in this thread from its next turn.";
    case "project":
      return `Stop applying it in the ${threads(group.threadCount)} of ${group.label.replace(/^Project /, "")}, from each one's next turn.`;
    case "everywhere":
      return `Stop applying it in all ${threads(group.threadCount)}, from each one's next turn.`;
  }
}

/** The note on a row withdrawn, or for an override ended, just now. */
export function withdrawnNote(
  group: Pick<DecisionReachGroup, "kind" | "threadCount">,
  ended = false,
) {
  const lead = ended ? "Ended" : "Withdrawn";
  return group.kind === "thread"
    ? `${lead} just now. This thread drops it from its next turn.`
    : `${lead} just now. The ${threads(group.threadCount)} it reached drop it from their next turn.`;
}

/**
 * In force split by duration: overrides, the temporary exceptions that end on their own date, and
 * permanent guidance, which has no end. Order within each part is kept.
 */
export function splitByDuration(
  rows: ReadonlyArray<Decision>,
  records: ReadonlyArray<ThreadRecordEntry>,
) {
  return {
    overrides: { rows: rows.filter(isOverride), records: records.filter(isOverride) },
    permanent: {
      rows: rows.filter((row) => !isOverride(row)),
      records: records.filter((entry) => !isOverride(entry)),
    },
  };
}

/** The counts In force opens with: the overrides that apply, received ones, and proposals. */
export function overridesSummary(
  applying: ReadonlyArray<Decision>,
  overview: Pick<DecisionOverview, "awaiting" | "record">,
  threadId: ThreadId,
) {
  const rows = applying.filter(isOverride);
  const entries = (overview.record?.inForce ?? []).filter(isOverride);
  return {
    total: rows.length + entries.length,
    fromOtherThreads:
      rows.filter(({ source }) => source.threadId !== threadId).length +
      entries.filter((entry) => entry.threadId !== threadId).length,
    awaiting: overview.awaiting.length + (overview.record?.proposed.length ?? 0),
  };
}

/** The In force summary's lead: how many overrides apply. */
export function overridesHeadline(summary: Pick<ReturnType<typeof overridesSummary>, "total">) {
  return summary.total === 1 ? "1 override applies" : `${summary.total} overrides apply`;
}

const STATE_BADGE: Record<DecisionState, string> = {
  confirmed: "In force",
  awaiting: "Awaiting you",
  withdrawn: "Withdrawn",
  replaced: "Replaced",
  expired: "Expired",
  discarded: "Discarded",
};

/** A History row's state badge; every state but In force reads muted. */
export function historyBadge(decision: Pick<Decision, "state">) {
  return { label: STATE_BADGE[decision.state], inForce: decision.state === "confirmed" };
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** Formatters per IANA time zone; `undefined` is the local zone. */
const formatters = (timeZone: string | undefined) => {
  const zone = timeZone === undefined ? {} : { timeZone };
  return {
    weekday: new Intl.DateTimeFormat("en-GB", { weekday: "short", ...zone }),
    date: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...zone }),
    dateYear: new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      ...zone,
    }),
    exact: new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...zone,
    }),
    parts: new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      ...zone,
    }),
  };
};
const FORMATTERS = new Map<string | undefined, ReturnType<typeof formatters>>();
const pick = (timeZone: string | undefined) => {
  let cached = FORMATTERS.get(timeZone);
  if (cached === undefined) {
    cached = formatters(timeZone);
    FORMATTERS.set(timeZone, cached);
  }
  return cached;
};

/** The calendar day and year of `date` in `timeZone`. */
function calendarDay(date: Date, timeZone: string | undefined) {
  const parts = pick(timeZone).parts.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const year = part("year");
  return { year, index: Date.UTC(year, part("month") - 1, part("day")) / 86_400_000 };
}

const formatDate = (date: Date, reference: Date, timeZone: string | undefined) =>
  calendarDay(date, timeZone).year === calendarDay(reference, timeZone).year
    ? pick(timeZone).date.format(date)
    : pick(timeZone).dateYear.format(date);

/**
 * When something happened, as the Waiting rows read it: "now", minutes and hours today, then
 * "Yesterday", a weekday within the week, and a short date after that. Days are counted in
 * `timeZone`, as the exact time on hover is.
 */
export function formatDecisionTime(
  iso: string,
  nowMs: number,
  timeZone: string | undefined,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const elapsed = Math.max(0, nowMs - date.getTime());
  const now = new Date(nowMs);
  const days = calendarDay(now, timeZone).index - calendarDay(date, timeZone).index;
  if (elapsed < MINUTE_MS) return "now";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)}m`;
  if (days <= 0) return `${Math.floor(elapsed / HOUR_MS)}h`;
  if (days === 1) return "Yesterday";
  if (days < 7) return pick(timeZone).weekday.format(date);
  return formatDate(date, now, timeZone);
}

/** The exact instant behind a relative time, in `timeZone`. */
export function formatDecisionExactTime(iso: string, timeZone: string | undefined): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${pick(timeZone).exact.format(date)}${timeZone === undefined ? "" : ` ${timeZone}`}`;
}

/**
 * How long a decision applies: "Until replaced" or "Until" a short date, with its year when that
 * differs from the year the decision was made.
 */
export function formatDecisionUntil(
  expiry: DecisionExpiry,
  decidedAt: string,
  timeZone: string | undefined,
) {
  if (expiry.kind === "replaced") return "Until replaced";
  const date = new Date(expiry.at);
  return Number.isNaN(date.getTime())
    ? `Until ${expiry.at}`
    : `Until ${formatDate(date, new Date(decidedAt), timeZone)}`;
}

const integer = new Intl.NumberFormat("en-US");

/** The new-thread preview's size: bytes against the cap first, then approximate tokens. */
export function newThreadSize(preview: DecisionNewThreadPreview) {
  const percent =
    preview.maxBytes === 0
      ? 0
      : Math.min(100, Math.round((preview.bytes / preview.maxBytes) * 100));
  return {
    percent,
    bytes: `${integer.format(preview.bytes)} of ${integer.format(preview.maxBytes)} bytes`,
    tokens: `about ${integer.format(preview.estimatedTokens)} ${preview.estimatedTokens === 1 ? "token" : "tokens"}`,
    decisions: `${preview.shown.length} ${preview.shown.length === 1 ? "decision" : "decisions"}`,
  };
}

const listed = (ids: ReadonlyArray<DecisionId>, one: string, many: string) =>
  ids.length === 0 ? [] : [`${ids.join(", ")} ${ids.length === 1 ? one : many}`];

/**
 * Why each decision this thread can see is missing from a new thread's first turn, one sentence
 * per reason.
 */
export function newThreadLeftOut(overview: DecisionOverview): ReadonlyArray<string> {
  const threadOnly = overview.inForce
    .filter(({ scope }) => scope.kind === "thread")
    .map(({ id }) => id);
  const overCap = overview.inForce
    .filter(({ id, scope }) => scope.kind !== "thread" && !overview.newThread.shown.includes(id))
    .map(({ id }) => id);
  return [
    ...listed(threadOnly, "applies to this thread only.", "apply to this thread only."),
    ...listed(overview.awaiting, "awaits your confirmation.", "await your confirmation."),
    ...listed(
      overCap,
      "doesn't fit under the size cap. Only a thread with Weave's decision tools is told to read the full list.",
      "don't fit under the size cap. Only a thread with Weave's decision tools is told to read the full list.",
    ),
  ];
}

const reachPhrase = (scope: DecisionScope) =>
  scope.kind === "thread"
    ? "this thread"
    : scope.kind === "project"
      ? `project ${withoutInvisibleCharacters(scope.label)}`
      : "every thread";

/**
 * Whether a History row offers Restore: only a withdrawn decision does, and one whose end date
 * has passed says why instead, as the server would refuse it.
 */
export function restoreOffer(
  decision: Pick<Decision, "state" | "expiry" | "scope">,
  nowMs: number,
):
  | { readonly kind: "none" }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "available"; readonly help: string } {
  if (decision.state !== "withdrawn") return { kind: "none" };
  if (decision.expiry.kind === "date" && Date.parse(decision.expiry.at) <= nowMs)
    return { kind: "blocked", reason: "Can't restore: its end date has passed." };
  return {
    kind: "available",
    help: `Put it back in force for ${reachPhrase(decision.scope)}, with the same wording, scope and end date. Threads it reaches receive it from their next turn.`,
  };
}
