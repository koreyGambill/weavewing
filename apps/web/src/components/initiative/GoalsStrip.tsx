import { openInitiative } from "./openInitiative";
import { Link, useSearch } from "@tanstack/react-router";
import { FlagIcon, HistoryIcon, PlusIcon } from "lucide-react";
import {
  type EnvironmentId,
  type Group,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useState } from "react";
import { useThreadShell, useThreadShells } from "../../state/entities";
import { openInitiativeInWorkmap } from "../../views/workmap/openInWorkmap";
import { ComposerLocalArea } from "../chat/ComposerLocalArea";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { GoalEditor, GoalRow, GoalStatusBadge } from "./GoalRows";
import { GoalHistory } from "./GoalHistory";
import { prioritizeGoalRows } from "./goalRuntime";
import {
  goalFinished,
  goalInitiative,
  goalLinkedThreads,
  goalStripCounts,
  initiativeGoalTree,
  initiativeGoals,
  sameThread,
  siblingOrders,
  visibleGoalRows,
  type InitiativeGoalRow,
} from "./goals";
import {
  useCanEditGoals,
  useGroupProjection,
  useLinkedThreadFamilies,
  useGoalRequestScope,
} from "./state";

/**
 * The goals a thread shows above its composer: those of the open initiatives it leads, or, for a
 * helper, the one goal it works on. Null when it has neither.
 */
export type ThreadGoals =
  | {
      readonly kind: "lead";
      readonly initiatives: readonly Group[];
      readonly goals: readonly Group[];
      readonly projection: GroupProjection;
      /** The goal the URL asks to reveal, when it is one of these. */
      readonly focusedGoal: string | undefined;
    }
  | {
      readonly kind: "helping";
      readonly goal: Group;
      readonly initiative: Group;
      readonly lead: NonNullable<Group["leadThread"]>;
    };

export function useThreadGoals(ref: ScopedThreadRef): ThreadGoals | null {
  const focusedGoal = useSearch({ strict: false, select: (search) => search.focusGoal });
  const { data } = useGroupProjection(ref.environmentId);
  const thread = useThreadShell(data ? ref : null);
  if (!data || !thread) return null;
  const initiatives = data.groups
    .filter(
      (group) =>
        group.kind === "initiative" && group.status !== "done" && sameThread(group.leadThread, ref),
    )
    .toSorted((a, b) => a.order - b.order);
  const isSubagent =
    thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom != null;
  if (
    initiatives.length > 0 &&
    !isSubagent &&
    !thread.lineage.sideChat &&
    thread.lineage.parentThreadId == null
  ) {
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
  if (!isSubagent) return null;
  const goal = data.groups.find(
    (group) =>
      group.kind === "goal" &&
      group.status !== "done" &&
      group.status !== "dropped" &&
      data.memberships.some(
        (link) =>
          link.groupId === group.id && link.relation === "member" && sameThread(link.thread, ref),
      ),
  );
  const initiative = goal && goalInitiative(data.groups, goal);
  if (!goal || !initiative?.leadThread) return null;
  return { kind: "helping", goal, initiative, lead: initiative.leadThread };
}

function WorkmapButton({
  environmentId,
  initiative,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
}) {
  return (
    <Button
      size="xs"
      variant="ghost"
      onClick={() => openInitiativeInWorkmap(environmentId, initiative.id)}
    >
      Open in Workmap
    </Button>
  );
}

/** The Goals content of the area above the composer. */
export function ThreadGoalsArea({
  id,
  environmentId,
  goals,
  onClose,
}: {
  id: string;
  environmentId: EnvironmentId;
  goals: ThreadGoals;
  onClose: () => void;
}) {
  if (goals.kind === "helping") {
    const { goal, initiative } = goals;
    return (
      <ComposerLocalArea
        id={id}
        label="Goals"
        regionLabel="Initiative goals"
        icon={<FlagIcon />}
        actions={<WorkmapButton environmentId={environmentId} initiative={initiative} />}
        onClose={onClose}
      >
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          Helping:{" "}
          <Link
            className="hover:underline"
            to="/$environmentId/$threadId"
            params={goals.lead}
            search={{ focusGoal: goal.id }}
          >
            {goal.name}
          </Link>
        </p>
      </ComposerLocalArea>
    );
  }
  return <LeadGoalsArea id={id} environmentId={environmentId} goals={goals} onClose={onClose} />;
}

function LeadGoalsArea({
  id,
  environmentId,
  goals: { initiatives, goals, projection, focusedGoal },
  onClose,
}: {
  id: string;
  environmentId: EnvironmentId;
  goals: Extract<ThreadGoals, { kind: "lead" }>;
  onClose: () => void;
}) {
  const threads = useThreadShells();
  const scope = useGoalRequestScope();
  useLinkedThreadFamilies(
    initiatives.flatMap((initiative) => goalLinkedThreads(projection, initiative)),
    threads,
    scope.live,
  );
  const sections = initiatives.map((initiative) => ({
    initiative,
    rows: initiativeGoals(projection, environmentId, initiative, threads, scope),
  }));
  const counts = goalStripCounts(sections.flatMap(({ rows }) => rows));
  const focused = goals.find((goal) => goal.id === focusedGoal);
  return (
    <ComposerLocalArea
      id={id}
      label="Goals"
      regionLabel="Initiative goals"
      icon={<FlagIcon />}
      note={
        <span className="flex flex-wrap items-center gap-1">
          {counts.recorded.length === 0 && counts.marked === 0 && counts.onYou === 0 && (
            <span className="text-muted-foreground">none open</span>
          )}
          {(counts.onYou > 0 || counts.incomplete) && (
            <GoalStatusBadge status="needs_you">
              {counts.onYou === 0
                ? "on you: can't check all"
                : `${counts.onYou}${counts.incomplete ? "+" : ""} on you`}
            </GoalStatusBadge>
          )}
          {counts.marked > 0 && (
            <GoalStatusBadge status={null}>{counts.marked} marked</GoalStatusBadge>
          )}
          {counts.running > 0 && (
            <Badge size="sm" variant="info">
              {counts.running} {counts.running === 1 ? "helper" : "helpers"} running
            </Badge>
          )}
          {counts.recorded.map(({ status, count, label }) => (
            <GoalStatusBadge key={status ?? ""} status={status}>
              {count} {label}
            </GoalStatusBadge>
          ))}
        </span>
      }
      actions={
        <WorkmapButton
          environmentId={environmentId}
          initiative={(focused && goalInitiative(projection.groups, focused)) ?? initiatives[0]!}
        />
      }
      onClose={onClose}
    >
      <div className="@container max-h-[min(50cqh,22rem)] overflow-y-auto">
        {sections.map(({ initiative, rows }) => (
          <InitiativeGoals
            key={initiative.id}
            environmentId={environmentId}
            initiative={initiative}
            rows={rows}
            threads={threads}
            focusedGoal={focusedGoal}
          />
        ))}
      </div>
    </ComposerLocalArea>
  );
}

function InitiativeGoals({
  environmentId,
  initiative,
  rows,
  threads,
  focusedGoal,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  rows: readonly InitiativeGoalRow[];
  threads: readonly EnvironmentThreadShell[];
  focusedGoal: string | undefined;
}) {
  const [expanded, setExpanded] = useState(focusedGoal);
  const finished = rows.filter((row) => goalFinished(row.goal.status));
  const [showFinished, setShowFinished] = useState(
    finished.some((row) => row.goal.id === focusedGoal),
  );
  const visible = visibleGoalRows(rows, showFinished);
  // Current work sorts first here, so moving by recorded order lives on the initiative page.
  const shown = visible.map(({ row }) => row);
  const contextRows = new Set(visible.filter(({ context }) => context).map(({ row }) => row));
  const prioritized = prioritizeGoalRows(shown);
  const [history, setHistory] = useState(false);
  const [adding, setAdding] = useState(false);
  const canEdit = useCanEditGoals(environmentId);
  return (
    <section aria-label={initiative.name} className="pb-1">
      <div className="flex h-7 items-center gap-1 ps-2.5 pe-1">
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
          onClick={() => openInitiative(environmentId, initiative.id)}
        >
          {initiative.name}
        </button>
        {canEdit && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Add goal to ${initiative.name}`}
                  onClick={() => setAdding(true)}
                />
              }
            >
              <PlusIcon />
            </TooltipTrigger>
            <TooltipPopup>Add goal</TooltipPopup>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-toggle"
                aria-pressed={history}
                aria-label={`History of ${initiative.name}`}
                onClick={() => setHistory(!history)}
              />
            }
          >
            <HistoryIcon />
          </TooltipTrigger>
          <TooltipPopup>History</TooltipPopup>
        </Tooltip>
      </div>
      {history ? (
        <GoalHistory environmentId={environmentId} initiativeId={initiative.id} threads={threads} />
      ) : (
        <>
          <ul className="m-0 p-0">
            {prioritized.map((row) => (
              <GoalRow
                key={row.goal.id}
                {...{ row, initiative, environmentId, threads }}
                context={contextRows.has(row)}
                line={{
                  expanded: expanded === row.goal.id,
                  onToggle: () => setExpanded(expanded === row.goal.id ? undefined : row.goal.id),
                }}
              />
            ))}
          </ul>
          {finished.length > 0 && (
            <div className="ps-2.5 pt-0.5">
              <Toggle
                size="segmented"
                variant="segmented"
                pressed={showFinished}
                onPressedChange={setShowFinished}
              >
                {finished.length} {finished.length === 1 ? "finished goal" : "finished goals"}
              </Toggle>
            </div>
          )}
        </>
      )}
      {adding && (
        <GoalEditor
          environmentId={environmentId}
          initiative={initiative}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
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
