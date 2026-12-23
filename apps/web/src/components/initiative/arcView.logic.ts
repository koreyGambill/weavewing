import {
  goalAsks,
  goalWorkStatus,
  goalWorkStatusText,
  type GoalAsk,
} from "@weave/client-runtime/goal-brief";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import {
  goalFinished,
  goalReason,
  initiativeRequests,
  visibleGoalRows,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import * as Equal from "effect/Equal";
import type { InitiativeSection } from "./initiativeBrowser.logic";

/** What stands under a goal's name, for a goal that stands out from the others. */
export type GoalNote =
  | { readonly kind: "ask"; readonly asks: readonly GoalAsk[] }
  | { readonly kind: "halted"; readonly text: string }
  | { readonly kind: "failed"; readonly text: string; readonly more: number };

export interface ArcLine {
  readonly row: InitiativeGoalRow;
  readonly status: WorkStatus;
  readonly statusText: string;
  readonly note: GoalNote | null;
}

/** An arc as its lines in the list show it. */
export interface ArcView {
  readonly section: InitiativeSection;
  readonly lines: readonly ArcLine[];
  /** Questions about the arc itself, which none of its goals shows. */
  readonly own: readonly GoalAsk[];
  /** Some questions here cannot be read, so their number may be short. */
  readonly unsure: boolean;
  /** Threads are not here yet. They load once the arc is open, so until then this says little. */
  readonly unloaded: boolean;
}

/** Goals that stand out: one that asks, then one that is held up, then one that failed a check. */
function goalNote(row: InitiativeGoalRow, status: WorkStatus, asks: readonly GoalAsk[]) {
  if (asks.length > 0 || status === "needs you") return { kind: "ask", asks } as const;
  const halted = status === "blocked" || status === "paused" ? goalReason(row.goal) : null;
  if (halted) return { kind: "halted", text: halted.reason } as const;
  const [failed, ...more] = goalFinished(row.goal.status)
    ? []
    : (row.goal.checks ?? []).filter((check) => !check.withdrawn && check.status === "failed");
  return failed ? ({ kind: "failed", text: failed.title, more: more.length } as const) : null;
}

export function arcView(
  section: InitiativeSection,
  threads: readonly EnvironmentThreadShell[],
  scope: GoalRequestScope,
): ArcView {
  const { projection, environmentId, initiative, rows } = section;
  const context = { threads, live: scope.live };
  const { requests, unreadable, unavailable } = initiativeRequests(
    projection,
    environmentId,
    initiative,
    threads,
    scope,
  );
  const ofGoals = new Set(rows.flatMap((row) => row.requests.map(({ id }) => id)));
  return {
    section,
    lines: rows.map((row) => {
      const status = goalWorkStatus(row, context);
      return {
        row,
        status,
        statusText: goalWorkStatusText(row, status),
        note: goalNote(row, status, goalAsks(row, context)),
      };
    }),
    own: requests
      .filter(({ id }) => !ofGoals.has(id))
      .map((request) => ({
        kind: "question",
        id: request.id,
        text: request.title,
        at: request.since,
        thread: request.thread,
        request,
      })),
    unsure: unreadable !== null || unavailable.some(({ reason }) => reason !== "not loaded"),
    unloaded: unavailable.some(({ reason }) => reason === "not loaded"),
  };
}

/** How many things wait on the user in an arc: each question once, and a mark that names none. */
export function arcAskCount({ lines, own }: Pick<ArcView, "lines" | "own">) {
  const asks = new Set(own.map(({ id }) => id));
  let unnamed = 0;
  for (const { note } of lines) {
    if (note?.kind !== "ask") continue;
    if (note.asks.length === 0) unnamed += 1;
    for (const { id } of note.asks) asks.add(id);
  }
  return asks.size + unnamed;
}

/**
 * The goals an open arc lists: the unfinished ones, or the ones a search found. One that asks
 * something never waits behind the finished ones, and a goal always comes with those above it.
 */
export function listedGoals(
  { section, lines }: Pick<ArcView, "section" | "lines">,
  {
    matching,
    finishedShown,
    selected,
  }: {
    readonly matching: ReadonlySet<string> | null;
    readonly finishedShown: boolean;
    readonly selected: string | null;
  },
): ReadonlySet<string> {
  const { rows } = section;
  const every = finishedShown || rows.every(({ goal }) => goalFinished(goal.status));
  const listed = new Set<string>(
    matching ?? visibleGoalRows(rows, every).map(({ row }) => row.goal.id),
  );
  const parents = new Map<string, string | null>(rows.map(({ goal }) => [goal.id, goal.parentId]));
  for (const { row, note } of lines)
    if (matching === null && note?.kind === "ask") listed.add(row.goal.id);
  if (selected !== null && parents.has(selected)) listed.add(selected);
  for (const id of listed) {
    const parent = parents.get(id);
    if (parent && parents.has(parent)) listed.add(parent);
  }
  return listed;
}

const same = <T>(a: readonly T[], b: readonly T[], equal: (a: T, b: T) => boolean) =>
  a.length === b.length && a.every((item, index) => equal(item, b[index]!));

const sameAsk = (a: GoalAsk, b: GoalAsk) => a.id === b.id && a.text === b.text && a.at === b.at;

function sameNote(a: GoalNote | null, b: GoalNote | null) {
  if (a?.kind === "ask" && b?.kind === "ask") return same(a.asks, b.asks, sameAsk);
  return Equal.equals(a, b);
}

function sameView(a: ArcView, b: ArcView) {
  return (
    a.section.key === b.section.key &&
    a.section.closed === b.section.closed &&
    a.section.environmentLabel === b.section.environmentLabel &&
    a.unsure === b.unsure &&
    a.unloaded === b.unloaded &&
    Equal.equals(a.section.initiative, b.section.initiative) &&
    same(a.own, b.own, sameAsk) &&
    same(
      a.lines,
      b.lines,
      (x, y) =>
        x.status === y.status &&
        x.statusText === y.statusText &&
        x.row.depth === y.row.depth &&
        sameNote(x.note, y.note) &&
        Equal.equals(x.row.goal, y.row.goal),
    )
  );
}

/**
 * The new views, each kept as it was where nothing it shows has changed. Every snapshot of the
 * goals is new from the server as a whole, so without this one changed goal redraws every arc.
 */
export function keepArcViews(before: readonly ArcView[], after: readonly ArcView[]) {
  const known = new Map(before.map((view) => [view.section.key, view]));
  const next = after.map((view) => {
    const old = known.get(view.section.key);
    return old && sameView(old, view) ? old : view;
  });
  return same(before, next, Object.is) ? before : next;
}
