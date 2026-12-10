import {
  type Decision,
  type DecisionExpiry,
  type DecisionId,
  type DecisionNewThreadPreview,
  type DecisionOverview,
  type DecisionScope,
  type DecisionState,
  type ThreadId,
  withoutInvisibleCharacters,
} from "@weave/contracts";

export type DecisionsViewTab = "in-force" | "history" | "new-thread";

const decisionNumber = (id: DecisionId) => Number(id.slice(2));
const newestFirst = (a: Decision, b: Decision) => decisionNumber(b.id) - decisionNumber(a.id);

/** One reach group of In force: the decisions it holds and how many threads it reaches. */
export interface DecisionReachGroup {
  readonly kind: DecisionScope["kind"];
  readonly label: string;
  readonly reach: string;
  readonly threadCount: number;
  readonly decisions: ReadonlyArray<Decision>;
}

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
 * The In force rows to show: the server's list, plus rows this view keeps in place until it
 * reopens. The server decides: a row reads as withdrawn only while the server does not list a
 * newer copy in force, and a row put back here shows from the Undo's result only until an
 * overview fetched after the Undo arrives.
 */
export function reconcileInForce(
  inForce: ReadonlyArray<Decision>,
  dataUpdatedAt: number,
  changes: Readonly<Record<string, LocalDecisionChange>>,
): { readonly rows: ReadonlyArray<Decision>; readonly withdrawn: ReadonlySet<DecisionId> } {
  const rows = [...inForce];
  const withdrawn = new Set<DecisionId>();
  for (const change of Object.values(changes)) {
    const listed = inForce.find(({ id }) => id === change.decision.id);
    if (change.withdrawn) {
      if (listed && Date.parse(listed.updatedAt) > Date.parse(change.decision.updatedAt)) continue;
      withdrawn.add(change.decision.id);
      if (!listed) rows.push(change.decision);
    } else if (!listed && dataUpdatedAt < change.at) {
      rows.push(change.decision);
    }
  }
  return { rows, withdrawn };
}

/** In force grouped by reach, narrowest first and newest first within a group. */
export function groupByReach(
  rows: ReadonlyArray<Decision>,
  scopes: DecisionOverview["scopes"],
): ReadonlyArray<DecisionReachGroup> {
  return REACH_ORDER.flatMap((kind) => {
    const decisions = rows.filter(({ scope }) => scope.kind === kind).toSorted(newestFirst);
    if (decisions.length === 0) return [];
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
    return [{ kind, label, reach, threadCount, decisions }];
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

/** The note on a row withdrawn just now. */
export function withdrawnNote(group: Pick<DecisionReachGroup, "kind" | "threadCount">) {
  return group.kind === "thread"
    ? "Withdrawn just now. This thread drops it from its next turn."
    : `Withdrawn just now. The ${threads(group.threadCount)} it reached drop it from their next turn.`;
}

/** The counts In force opens with, over the rows that apply. */
export function inForceSummary(
  applying: ReadonlyArray<Decision>,
  overview: Pick<DecisionOverview, "awaiting">,
  threadId: ThreadId,
) {
  return {
    total: applying.length,
    fromOtherThreads: applying.filter(({ source }) => source.threadId !== threadId).length,
    awaiting: overview.awaiting.length,
  };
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

const zone = (utc: boolean) => (utc ? { timeZone: "UTC" } : {});
const formatters = (utc: boolean) => ({
  weekday: new Intl.DateTimeFormat("en-GB", { weekday: "short", ...zone(utc) }),
  date: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...zone(utc) }),
  dateYear: new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...zone(utc),
  }),
  exact: new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...zone(utc),
  }),
  parts: new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    ...zone(utc),
  }),
});
const FORMATTERS = { local: formatters(false), utc: formatters(true) };
const pick = (utc: boolean) => FORMATTERS[utc ? "utc" : "local"];

/** The calendar day and year of `date` in the chosen time zone. */
function calendarDay(date: Date, utc: boolean) {
  const parts = pick(utc).parts.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const year = part("year");
  return { year, index: Date.UTC(year, part("month") - 1, part("day")) / 86_400_000 };
}

const formatDate = (date: Date, reference: Date, utc: boolean) =>
  calendarDay(date, utc).year === calendarDay(reference, utc).year
    ? pick(utc).date.format(date)
    : pick(utc).dateYear.format(date);

/**
 * When something happened, as the Waiting rows read it: "now", minutes and hours today, then
 * "Yesterday", a weekday within the week, and a short date after that. Days are counted in the
 * side tools' shared time zone, as the exact time on hover is.
 */
export function formatDecisionTime(iso: string, nowMs: number, utc: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const elapsed = Math.max(0, nowMs - date.getTime());
  const now = new Date(nowMs);
  const days = calendarDay(now, utc).index - calendarDay(date, utc).index;
  if (elapsed < MINUTE_MS) return "now";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)}m`;
  if (days <= 0) return `${Math.floor(elapsed / HOUR_MS)}h`;
  if (days === 1) return "Yesterday";
  if (days < 7) return pick(utc).weekday.format(date);
  return formatDate(date, now, utc);
}

/** The exact instant behind a relative time, in the side tools' shared time zone. */
export function formatDecisionExactTime(iso: string, utc: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${pick(utc).exact.format(date)}${utc ? " UTC" : ""}`;
}

/**
 * How long a decision applies: "Until replaced" or "Until" a short date, with its year when that
 * differs from the year the decision was made.
 */
export function formatDecisionUntil(expiry: DecisionExpiry, decidedAt: string, utc: boolean) {
  if (expiry.kind === "replaced") return "Until replaced";
  const date = new Date(expiry.at);
  return Number.isNaN(date.getTime())
    ? `Until ${expiry.at}`
    : `Until ${formatDate(date, new Date(decidedAt), utc)}`;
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
