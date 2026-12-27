import { createArcReader } from "@weave/client-runtime/arc-reader";
import {
  goalAsks,
  goalWorkStatus,
  goalWorkStatusText,
  type GoalAsk,
} from "@weave/client-runtime/goal-brief";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import {
  goalFinished,
  goalNeed,
  goalSettled,
  goalReason,
  goalStop,
  initiativeRequests,
  visibleGoalRows,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { Group } from "@weave/contracts";
import { arcNeeds, type ArcStop } from "@weave/client-runtime/thread-activity";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import * as Equal from "effect/Equal";
import { initiativeSection, type InitiativeSection } from "./initiativeBrowser.logic";

/** What stands under a goal's name, for a goal that stands out from the others. */
export type GoalNote =
  | { readonly kind: "ask"; readonly asks: readonly GoalAsk[]; readonly need: string | null }
  | { readonly kind: "halted"; readonly text: string }
  | { readonly kind: "failed"; readonly text: string; readonly more: number }
  /** A finished goal whose daily check found that it no longer holds. */
  | { readonly kind: "broken" };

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
  /** What is asked for the arc itself or by its threads, which none of its goals shows. */
  readonly own: readonly GoalAsk[];
  /** How many things need the user in it, and how many goals are blocked, as every surface counts. */
  readonly needsYou: number;
  readonly blocked: number;
  /** The user's stop that it still stands at. */
  readonly stop: ArcStop | null;
  /** Some questions here cannot be read, so their number may be short. */
  readonly unsure: boolean;
  /** Threads are not here yet. They load once the arc is open, so until then this says little. */
  readonly unloaded: boolean;
}

/** What a goal waits for: something it asks, or only its mark, whose reason may be missing. */
export interface ArcWait {
  readonly id: string;
  /** The goal it belongs to; null when it is about the arc itself. */
  readonly goal: Group | null;
  readonly ask: GoalAsk | null;
  readonly need: string | null;
}

/** Everything in an arc that waits for the user, each ask once, and its blocked goals. */
export function arcWaiting({ own, lines }: Pick<ArcView, "own" | "lines">) {
  const waits = new Map<string, ArcWait>(
    own.map((ask) => [ask.id, { id: ask.id, goal: null, ask, need: null }]),
  );
  for (const { row, note } of lines) {
    if (note?.kind !== "ask") continue;
    const { goal } = row;
    for (const ask of note.asks)
      if (!waits.has(ask.id)) waits.set(ask.id, { id: ask.id, goal, ask, need: null });
    if (note.asks.length === 0)
      waits.set(goal.id, { id: goal.id, goal, ask: null, need: note.need });
  }
  return {
    needsYou: [...waits.values()],
    blocked: lines.flatMap(({ row, status, note }) =>
      status === "blocked"
        ? [{ goal: row.goal, reason: note?.kind === "halted" ? note.text : null }]
        : [],
    ),
  };
}

/** Goals that stand out: one that no longer holds, one that asks, one held up, one that failed a check. */
function goalNote(row: InitiativeGoalRow, status: WorkStatus, asks: readonly GoalAsk[]) {
  if (status === "broken") return { kind: "broken" } as const;
  if (asks.length > 0 || status === "needs you")
    return { kind: "ask", asks, need: goalNeed(row.goal) } as const;
  const halted =
    status === "blocked" || status === "paused"
      ? (goalReason(row.goal)?.reason ?? goalStop(row)?.text)
      : undefined;
  if (halted) return { kind: "halted", text: halted } as const;
  const [failed, ...more] = goalFinished(row.goal.status)
    ? []
    : (row.goal.checks ?? []).filter((check) => !check.withdrawn && check.status === "failed");
  return failed ? ({ kind: "failed", text: failed.title, more: more.length } as const) : null;
}

export function arcView(
  section: InitiativeSection,
  threads: readonly EnvironmentThreadShell[],
  scope: GoalRequestScope,
  known: ReadonlySet<string>,
): ArcView {
  const { projection, environmentId, initiative, rows } = section;
  const context = { threads, live: scope.live };
  const { needsYou, blocked, own, stop } = arcNeeds(
    projection,
    environmentId,
    initiative,
    rows,
    threads,
    scope,
    known,
  );
  const { unreadable, unavailable } = initiativeRequests(
    projection,
    environmentId,
    initiative,
    threads,
    scope,
  );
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
    own,
    needsYou: needsYou.length,
    blocked: blocked.length,
    stop,
    unsure: unreadable !== null || unavailable.some(({ reason }) => reason !== "not loaded"),
    unloaded: unavailable.some(({ reason }) => reason === "not loaded"),
  };
}

/** Reads every arc as the list shows it. Only those a changed thread is about are read again. */
export const createArcViews = () =>
  createArcReader(({ environmentId, projection, arc, threads, scope, known, label }) =>
    arcView(
      initiativeSection(environmentId, projection, arc, threads, scope, label),
      threads,
      scope,
      known,
    ),
  );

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
  const every = finishedShown || rows.every(({ goal }) => goalSettled(goal));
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

/** Also by what it opens: an approval can follow another under the same words. */
const sameAsk = (a: GoalAsk, b: GoalAsk) => Equal.equals(a, b);

function sameNote(a: GoalNote | null, b: GoalNote | null) {
  if (a?.kind === "ask" && b?.kind === "ask")
    return a.need === b.need && same(a.asks, b.asks, sameAsk);
  return Equal.equals(a, b);
}

function sameView(a: ArcView, b: ArcView) {
  return (
    a.section.key === b.section.key &&
    a.section.closed === b.section.closed &&
    a.section.environmentLabel === b.section.environmentLabel &&
    a.unsure === b.unsure &&
    a.needsYou === b.needsYou &&
    a.blocked === b.blocked &&
    a.stop?.at === b.stop?.at &&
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
