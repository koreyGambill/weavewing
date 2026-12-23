import { useAtomValue } from "@effect/atom-react";
import { Link, useSearch } from "@tanstack/react-router";
import { FlagIcon } from "lucide-react";
import {
  type EnvironmentId,
  type Group,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { goalsAsks } from "@weave/client-runtime/goal-brief";
import {
  canLeadInitiative,
  goalFinished,
  goalInitiative,
  goalStripCounts,
  initiativeGoalTree,
  sameThread,
  siblingOrders,
  threadGoals,
  type InitiativeGoalRow,
  type ThreadGoalsView,
} from "@weave/client-runtime/goals";
import { useThreadShell, useThreadShells } from "../../state/entities";
import { environmentsAtom } from "../../state/environments";
import { groupProjectionsAtom } from "../../state/groups";
import { ComposerLocalArea } from "../chat/ComposerLocalArea";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { GoalRow, GoalStatusBadge } from "./GoalRows";
import { InitiativeBrowser } from "./InitiativeBrowser";
import { initiativeKey, initiativeSections } from "./initiativeBrowser.logic";
import { openInitiative } from "./openInitiative";
import { useGoalRequestScope, useGroupProjection } from "./state";

/** A thread's goals as `threadGoals` finds them, with what the lead view renders from. */
export type ThreadGoals =
  | Extract<ThreadGoalsView, { kind: "helping" }>
  | (Extract<ThreadGoalsView, { kind: "lead" }> & {
      readonly projection: GroupProjection;
      /** The goal the URL asks to reveal, when it is one of these. */
      readonly focusedGoal: string | undefined;
    });

export function useThreadGoals(ref: ScopedThreadRef | null): ThreadGoals | null {
  const focusedGoal = useSearch({ strict: false, select: (search) => search.focusGoal });
  const { data } = useGroupProjection(ref?.environmentId ?? null);
  const thread = useThreadShell(data ? ref : null);
  if (!data || !thread || !ref) return null;
  const view = threadGoals(data, ref, thread);
  if (view?.kind === "helping") return view;
  const finished = canLeadInitiative(thread)
    ? data.groups.filter(
        (group) =>
          group.kind === "initiative" &&
          goalFinished(group.status) &&
          sameThread(group.leadThread, ref),
      )
    : [];
  const initiatives = [
    ...(view?.initiatives ?? []),
    ...finished.filter((group) => !view?.initiatives.includes(group)),
  ];
  const goals = initiatives.flatMap((initiative) =>
    initiativeGoalTree(data.groups, initiative).map(({ goal }) => goal),
  );
  if (goals.length === 0) return null;
  return {
    kind: "lead",
    initiatives,
    goals,
    projection: data,
    focusedGoal: goals.find((goal) => goal.id === focusedGoal)?.id,
  };
}

/** The Goals content of the area above the composer. */
export function ThreadGoalsArea({
  id,
  threadRef,
  goals,
}: {
  id: string;
  threadRef: ScopedThreadRef;
  goals: ThreadGoals;
}) {
  const { environmentId } = threadRef;
  const threads = useThreadShells();
  const environments = useAtomValue(environmentsAtom);
  const connected = useAtomValue(groupProjectionsAtom);
  const scope = useGoalRequestScope();
  const projections =
    goals.kind === "lead" ? new Map([[environmentId, goals.projection], ...connected]) : connected;
  const sections = [...projections].flatMap(([id, projection]) =>
    initiativeSections(
      id,
      projection,
      threads,
      scope,
      threadRef,
      projections.size > 1
        ? environments.find((environment) => environment.environmentId === id)?.label
        : undefined,
    ),
  );
  const leadIds = new Set(goals.kind === "lead" ? goals.initiatives.map(({ id }) => id) : []);
  const own = sections.filter(
    (section) => section.environmentId === environmentId && leadIds.has(section.initiative.id),
  );
  const openRows = own.filter(({ closed }) => !closed).flatMap(({ rows }) => rows);
  const counts = goalStripCounts(openRows);
  const onYou = goalsAsks(openRows, { threads, live: scope.live }).length;
  const focusedGoal = goals.kind === "lead" ? goals.focusedGoal : undefined;
  const focused = goals.kind === "lead" && goals.goals.find((goal) => goal.id === focusedGoal);
  const current =
    goals.kind === "helping"
      ? goals.initiative
      : (focused && goalInitiative(goals.projection.groups, focused)) || goals.initiatives[0];
  const currentKey = current ? initiativeKey(environmentId, current) : undefined;
  const orderedSections = sections.toSorted(
    (a, b) => Number(b.key === currentKey) - Number(a.key === currentKey),
  );
  return (
    <ComposerLocalArea
      threadRef={threadRef}
      id={id}
      label="Goals"
      regionLabel="Arc goals"
      icon={<FlagIcon />}
      note={
        goals.kind === "helping" ? undefined : (
          <span className="flex flex-wrap items-center gap-1">
            {counts.open === 0 && <span className="text-muted-foreground">none open</span>}
            {(onYou > 0 || counts.incomplete) && (
              <GoalStatusBadge status="needs_you">
                {onYou === 0
                  ? "on you: can't check all"
                  : `${onYou}${counts.incomplete ? "+" : ""} on you`}
              </GoalStatusBadge>
            )}
            {counts.marked > 0 && (
              <GoalStatusBadge status={null}>{counts.marked} marked</GoalStatusBadge>
            )}
            {counts.working > 0 && (
              <Badge size="sm" variant="info">
                {counts.working} {counts.working === 1 ? "thread" : "threads"} working
              </Badge>
            )}
            {counts.open > 0 && (
              <GoalStatusBadge status={null}>
                {counts.open} open {counts.open === 1 ? "goal" : "goals"}
              </GoalStatusBadge>
            )}
            {counts.recorded.map(({ status, count, label }) => (
              <GoalStatusBadge key={status ?? ""} status={status}>
                {count} {label}
              </GoalStatusBadge>
            ))}
          </span>
        )
      }
      onOpenInPanel={current && (() => openInitiative(environmentId, current.id))}
    >
      {goals.kind === "helping" && (
        <p className="wrap-anywhere px-2 pb-1 text-xs text-muted-foreground">
          Helping:{" "}
          <Link
            className="hover:underline"
            to="/$environmentId/$threadId"
            params={goals.lead}
            search={{ focusGoal: goals.goal.id }}
          >
            {goals.goal.name}
          </Link>
        </p>
      )}
      <InitiativeBrowser
        sections={orderedSections}
        threads={threads}
        scope={scope}
        scoped
        initialKey={goals.kind === "lead" ? currentKey : undefined}
        focusedGoal={focusedGoal}
        onSelect={openInitiative}
        empty="No arcs yet."
      />
    </ComposerLocalArea>
  );
}

export function GoalList({
  environmentId,
  initiative,
  threads,
  rows,
  allRows,
  onAdd,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  threads: readonly EnvironmentThreadShell[];
  rows: readonly InitiativeGoalRow[];
  allRows: readonly InitiativeGoalRow[];
  onAdd: (() => void) | undefined;
}) {
  return (
    <>
      {onAdd && (
        <div className="px-3 pt-1">
          <Button size="xs" variant="ghost" onClick={onAdd}>
            Add goal
          </Button>
        </div>
      )}
      {rows.length === 0 && (
        <p className="px-3 py-2 text-sm text-muted-foreground">No goals to show.</p>
      )}
      {rows.map((row) => (
        <GoalRow
          key={row.goal.id}
          {...{ row, initiative, environmentId, threads }}
          move={siblingOrders(allRows, row)}
        />
      ))}
    </>
  );
}
