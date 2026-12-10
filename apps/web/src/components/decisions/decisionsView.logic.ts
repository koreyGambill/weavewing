import type {
  Decision,
  DecisionExpiry,
  DecisionId,
  DecisionNewThreadPreview,
  DecisionOverview,
  DecisionScope,
  DecisionState,
  ThreadId,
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

/**
 * In force grouped by reach, narrowest first and newest first within a group, leaving out empty
 * groups. `kept` holds rows the view keeps in place until it reopens: ones withdrawn here, and
 * ones put back that the server has not listed again yet.
 */
export function groupByReach(
  overview: Pick<DecisionOverview, "inForce" | "scopes">,
  kept: ReadonlyArray<Decision> = [],
): ReadonlyArray<DecisionReachGroup> {
  const rows = [
    ...overview.inForce,
    ...kept.filter(({ id }) => !overview.inForce.some((decision) => decision.id === id)),
  ];
  return REACH_ORDER.flatMap((kind) => {
    const decisions = rows.filter(({ scope }) => scope.kind === kind).toSorted(newestFirst);
    if (decisions.length === 0) return [];
    const option = overview.scopes.find(({ scope }) => scope.kind === kind);
    const threadCount = option?.threadCount ?? 0;
    const label =
      option?.scope.kind === "project"
        ? `Project ${option.scope.label}`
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

/** The counts In force opens with. */
export function inForceSummary(overview: DecisionOverview, threadId: ThreadId) {
  return {
    total: overview.inForce.length,
    fromOtherThreads: overview.inForce.filter(({ source }) => source.threadId !== threadId).length,
    awaiting: overview.history.filter(
      ({ state, source }) => state === "awaiting" && source.threadId === threadId,
    ).length,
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

const dayIndex = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;

const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const shortDateYear = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const exact = {
  local: new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }),
  utc: new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }),
};

const formatDate = (date: Date, now: Date) =>
  (date.getFullYear() === now.getFullYear() ? shortDate : shortDateYear).format(date);

/**
 * When something happened, as the Waiting rows read it: "now", minutes and hours today, then
 * "Yesterday", a weekday within the week, and a short date after that.
 */
export function formatDecisionTime(iso: string, nowMs: number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const elapsed = Math.max(0, nowMs - date.getTime());
  const now = new Date(nowMs);
  const days = dayIndex(now) - dayIndex(date);
  if (elapsed < MINUTE_MS) return "now";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)}m`;
  if (days <= 0) return `${Math.floor(elapsed / HOUR_MS)}h`;
  if (days === 1) return "Yesterday";
  if (days < 7) return weekday.format(date);
  return formatDate(date, now);
}

/** The exact instant behind a relative time, in the side tools' shared time zone. */
export function formatDecisionExactTime(iso: string, utc: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${exact[utc ? "utc" : "local"].format(date)}${utc ? " UTC" : ""}`;
}

/**
 * How long a decision applies: "Until replaced" or "Until" a short date, with its year when that
 * differs from the year the decision was made.
 */
export function formatDecisionUntil(expiry: DecisionExpiry, decidedAt: string): string {
  if (expiry.kind === "replaced") return "Until replaced";
  const date = new Date(expiry.at);
  return Number.isNaN(date.getTime())
    ? `Until ${expiry.at}`
    : `Until ${formatDate(date, new Date(decidedAt))}`;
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

/** Why each decision this thread can see is missing from a new thread's first turn. */
export function newThreadLeftOut(overview: DecisionOverview, threadId: ThreadId) {
  const ids = (decisions: ReadonlyArray<Decision>) => decisions.map(({ id }) => id);
  return {
    threadOnly: ids(overview.inForce.filter(({ scope }) => scope.kind === "thread")),
    awaiting: ids(
      overview.history.filter(
        ({ state, source }) => state === "awaiting" && source.threadId === threadId,
      ),
    ),
    overCap: ids(
      overview.inForce.filter(
        ({ id, scope }) => scope.kind !== "thread" && !overview.newThread.shown.includes(id),
      ),
    ),
  };
}
