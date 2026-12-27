import { searchExcerpt, searchLine } from "@weave/shared/searchExcerpt";
import {
  goalStatusTakesReason,
  type EnvironmentId,
  type GroupId,
  type Group,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import { assignmentIsLive } from "@weave/client-runtime/goal-runtime";
import { WORK_STATUS, type WorkStatus } from "@weave/client-runtime/work-status";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import {
  goalFinished,
  goalSettled,
  goalStripCounts,
  initiativeGoals,
  sameThread,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { ArcView } from "./arcView.logic";

export function initiativeKey(environmentId: EnvironmentId, group: Group) {
  return JSON.stringify([environmentId, group.id]);
}

export function initiativeSections<T extends Parameters<typeof initiativeGoals>[3][number]>(
  environmentId: EnvironmentId,
  projection: GroupProjection,
  threads: readonly T[],
  scope: GoalRequestScope,
  thread: ScopedThreadRef | null,
  environmentLabel: string | undefined,
) {
  const linked = new Map(
    projection.memberships
      .filter((membership) => sameThread(thread, membership.thread))
      .toSorted((a, b) => Number(a.relation === "member") - Number(b.relation === "member"))
      .map(({ groupId, relation }) => [groupId, relation]),
  );
  return projection.groups
    .filter((initiative) => initiative.kind === "initiative")
    .toSorted((a, b) => a.order - b.order)
    .map((initiative) => {
      const section = initiativeSection(
        environmentId,
        projection,
        initiative,
        threads,
        scope,
        environmentLabel,
      );
      const relations = [
        linked.get(initiative.id),
        ...section.rows.map(({ goal }) => linked.get(goal.id)),
      ];
      const relation: InitiativeRelation | null =
        thread !== null && sameThread(initiative.leadThread, thread)
          ? "This thread"
          : relations.includes("member")
            ? "Linked"
            : relations.includes("watches")
              ? "Watching"
              : null;
      return { ...section, relation };
    });
}

type InitiativeRelation = "This thread" | "Linked" | "Watching";

/** One arc with its goals, for a view that no thread is chosen in. */
export function initiativeSection<T extends Parameters<typeof initiativeGoals>[3][number]>(
  environmentId: EnvironmentId,
  projection: GroupProjection,
  initiative: Group,
  threads: readonly T[],
  scope: GoalRequestScope,
  environmentLabel: string | undefined,
) {
  const rows = initiativeGoals(projection, environmentId, initiative, threads, scope);
  const counts = goalStripCounts(rows);
  const done = rows.filter(({ goal }) => goal.status === "done" && goalSettled(goal)).length;
  const dropped = rows.length - counts.open - done;
  const closed = goalFinished(initiative.status);
  const members = rows
    .filter(({ goal }) => !goalSettled(goal))
    .flatMap(({ assignments }) => assignments.filter(({ relation }) => relation === "member"));
  const activity = closed
    ? null
    : !scope.live.has(environmentId) ||
        members.some(({ link }) => !scope.live.has(link.thread.environmentId))
      ? "Activity offline"
      : members.some(({ state }) => state === "unknown")
        ? "Activity unconfirmed"
        : counts.working > 0
          ? null
          : members.some(({ state }) => assignmentIsLive(state))
            ? "Queued or waiting"
            : members.length > 0
              ? "Idle"
              : // Members are those of open goals; a finished goal can still have threads.
                rows.length > 0 && counts.open === 0
                ? null
                : "No threads linked";
  return {
    key: initiativeKey(environmentId, initiative),
    initiative,
    environmentId,
    environmentLabel,
    relation: null as InitiativeRelation | null,
    projection,
    rows,
    counts,
    done,
    dropped,
    closed,
    working: closed ? 0 : counts.working,
    activity,
  };
}

export type InitiativeSection = ReturnType<
  typeof initiativeSections<EnvironmentThreadShell>
>[number];
export type InitiativeFilter = "all" | "needs you" | "working" | "finished";

/** The words a search finds goals by their status with. "Open" would find nearly all of them. */
const STATUS_WORDS: ReadonlyArray<readonly [string, WorkStatus]> = [
  ...(["needs you", "blocked", "broken", "working", "paused", "done", "dropped"] as const).map(
    (status) => [WORK_STATUS[status].word.toLowerCase(), status] as const,
  ),
  ["finished", "done"],
];
/** From here on the start of a status word is enough. Shorter ones are the start of many names. */
const STATUS_PREFIX_LENGTH = 5;

function statusesNamed(query: string): ReadonlySet<WorkStatus> {
  return new Set(
    STATUS_WORDS.filter(
      ([word]) =>
        word === query || (query.length >= STATUS_PREFIX_LENGTH && word.startsWith(query)),
    ).map(([, status]) => status),
  );
}

/** What a search found that a goal's row does not show. */
export interface FoundReason {
  /** Names it in one line, such as `Pull request #812`. */
  readonly line: string;
  /** The words it was found in, so a row that shows them already need not repeat them. */
  readonly text: string;
}

/** Null for a goal found by its name, undefined for one that was not found. */
function goalFoundBy(
  { goal, assignments }: InitiativeGoalRow,
  query: string,
): FoundReason | null | undefined {
  const has = (text?: string | null) =>
    text != null && searchLine(text).toLowerCase().includes(query);
  if (has(goal.name)) return null;
  const members = assignments.flatMap(({ relation, shell }) =>
    relation === "member" && shell ? [shell] : [],
  );
  for (const { number, repository, url, snapshot } of members.flatMap(
    ({ pullRequests }) => pullRequests,
  )) {
    const title = snapshot?.title;
    if (has(`${repository}#${number}`) || has(url) || has(title)) {
      const line = `Pull request #${number}${title ? `: ${title}` : ""}`;
      return { line, text: line };
    }
  }
  for (const { key, title, url } of goal.trackerLinks)
    if (has(key) || has(title) || has(url)) {
      const line = `Ticket ${key}${title ? `: ${title}` : ""}`;
      return { line, text: line };
    }
  for (const { withdrawn, title, summary, reason, revision, url } of goal.checks ?? []) {
    if (withdrawn) continue;
    if (has(title)) return { line: `Check: ${title}`, text: title };
    if (has(revision)) return { line: `Check: ${title}, revision ${revision}`, text: revision! };
    const text = [summary, reason, url].find(has);
    if (text) return { line: `Check: ${title}, ${searchExcerpt(text, query)}`, text };
  }
  for (const decision of goal.decisions ?? []) {
    if (decision.withdrawn) continue;
    const { choice, rationale, alternative, reconsiderWhen } = decision;
    if (has(choice)) return { line: `Decision: ${choice}`, text: choice };
    const text = [rationale, alternative, reconsiderWhen].find(has);
    if (text) return { line: `Decision: ${choice}, ${searchExcerpt(text, query)}`, text };
  }
  if (goalStatusTakesReason(goal.status) && goal.statusReason && has(goal.statusReason))
    return { line: `Reason: ${searchExcerpt(goal.statusReason, query)}`, text: goal.statusReason };
  if (has(goal.notes))
    return { line: `Note: ${searchExcerpt(goal.notes, query)}`, text: goal.notes };
  const thread = members.find((shell) => has(shell.title));
  return thread && { line: `Thread: ${thread.title}`, text: thread.title };
}

export function filterInitiatives(
  sections: readonly InitiativeSection[],
  onlyThread: boolean,
  filter: InitiativeFilter,
  query: string,
  /** The arc as its lines show it, asked for only where a status decides. */
  viewOf: (section: InitiativeSection) => Pick<ArcView, "lines" | "own">,
) {
  const named = statusesNamed(query);
  return sections.flatMap((section) => {
    if (onlyThread && section.relation === null) return [];
    if (filter === "working" && section.working === 0) return [];
    const nameMatches = [section.initiative.name, section.environmentLabel].some((name) =>
      name?.toLowerCase().includes(query),
    );
    const reasons = new Map<string, FoundReason>();
    const needing = filter === "needs you";
    const view = needing || named.size > 0 ? viewOf(section) : null;
    const lines = new Map(view?.lines.map((line) => [line.row.goal.id, line]));
    const rows = section.rows.filter((row) => {
      const { goal, runtime } = row;
      const line = lines.get(goal.id);
      if (needing && line?.note?.kind !== "ask") return false;
      if (!nameMatches && !(line && named.has(line.status))) {
        const found = goalFoundBy(row, query);
        if (found === undefined) return false;
        if (found) reasons.set(goal.id, found);
      }
      if (filter === "finished") return section.closed || goalSettled(goal);
      if (filter === "working") return !goalSettled(goal) && runtime.running + runtime.starting > 0;
      return true;
    });
    if (needing && rows.length === 0 && (!nameMatches || view!.own.length === 0)) return [];
    if (rows.length === 0 && (!nameMatches || (filter === "finished" && !section.closed)))
      return [];
    return [{ section, rows, reasons }];
  });
}

/** The goals only their evidence matches, in the servers' order, to list below the others. */
export function evidenceRows(
  within: readonly { section: InitiativeSection; rows: readonly InitiativeGoalRow[] }[],
  shown: readonly { section: InitiativeSection; rows: readonly InitiativeGoalRow[] }[],
  hits: readonly { environmentId: EnvironmentId; goalId: GroupId; line: string }[],
) {
  const id = ({ environmentId }: InitiativeSection, { goal }: InitiativeGoalRow) =>
    `${environmentId}:${goal.id}`;
  const already = new Set(
    shown.flatMap(({ section, rows }) => rows.map((row) => id(section, row))),
  );
  const known = new Map(
    within.flatMap(({ section, rows }) =>
      rows.map((row) => [id(section, row), { section, row }] as const),
    ),
  );
  return hits.flatMap(({ environmentId, goalId, line }) => {
    const key = `${environmentId}:${goalId}`;
    const found = already.has(key) ? undefined : known.get(key);
    return found ? [{ ...found, line }] : [];
  });
}

export function recentInitiativeGoals(
  matches: readonly {
    section: InitiativeSection;
    rows: readonly InitiativeGoalRow[];
    reasons: ReadonlyMap<string, FoundReason>;
  }[],
) {
  return matches
    .flatMap(({ section, rows, reasons }) =>
      rows.map((row) => ({ section, row, found: reasons.get(row.goal.id) })),
    )
    .sort((a, b) => Date.parse(b.row.goal.updatedAt) - Date.parse(a.row.goal.updatedAt));
}
