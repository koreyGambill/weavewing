import { openInitiative } from "./openInitiative";
import { Link, useSearch } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon, HistoryIcon, PlusIcon } from "lucide-react";
import {
  type EnvironmentId,
  type Group,
  type GroupProjection,
  type ThreadId,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useState } from "react";
import { useThreadShell, useThreadShells } from "../../state/entities";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { GoalEditor, GoalRow, GoalStatusBadge } from "./GoalRows";
import { GoalHistory } from "./GoalHistory";
import {
  goalFinished,
  goalLinkedThreads,
  goalStripCounts,
  initiativeGoals,
  sameThread,
  type InitiativeGoalRow,
} from "./goals";
import {
  useCanEditGoals,
  useGroupProjection,
  useLinkedThreadFamilies,
  useGoalRequestScope,
} from "./state";

export function GoalsStrip({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const ref = { environmentId, threadId };
  const focusedGoal = useSearch({ strict: false, select: (search) => search.focusGoal });
  const { data } = useGroupProjection(environmentId);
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
    const goals = data.groups.filter(
      (group) =>
        group.kind === "goal" && initiatives.some((initiative) => initiative.id === group.parentId),
    );
    if (goals.length === 0) return null;
    const selectedGoal = goals.find((goal) => goal.id === focusedGoal)?.id;
    return (
      <LeadGoalsStrip
        key={selectedGoal ?? ""}
        environmentId={environmentId}
        initiatives={initiatives}
        goals={goals}
        projection={data}
        focusedGoal={selectedGoal}
      />
    );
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
  const parent = goal && data.groups.find((group) => group.id === goal.parentId);
  if (!goal || !parent?.leadThread) return null;
  return (
    <p className="px-3 py-1 text-xs text-muted-foreground">
      Helping:{" "}
      <Link
        className="hover:underline"
        to="/$environmentId/$threadId"
        params={parent.leadThread}
        search={{ focusGoal: goal.id }}
      >
        {goal.name}
      </Link>
      <WorkmapButton environmentId={environmentId} initiative={parent} />
    </p>
  );
}

function WorkmapButton({
  environmentId,
  initiative,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
}) {
  return (
    <button
      type="button"
      className="shrink-0 cursor-pointer px-3 py-1 text-xs text-muted-foreground hover:underline"
      onClick={() =>
        useToolSidebarStore.getState().dispatch({
          type: "show",
          view: "thread-map",
          section: `thread-map:${environmentId}:${initiative.id}`,
        })
      }
    >
      Open in Workmap
    </button>
  );
}

function LeadGoalsStrip({
  environmentId,
  initiatives,
  goals,
  projection,
  focusedGoal,
}: {
  environmentId: EnvironmentId;
  initiatives: readonly Group[];
  goals: readonly Group[];
  projection: GroupProjection;
  focusedGoal: string | undefined;
}) {
  const threads = useThreadShells();
  const scope = useGoalRequestScope();
  useLinkedThreadFamilies(
    initiatives.flatMap((initiative) => goalLinkedThreads(projection, initiative)),
    threads,
    scope.live,
  );
  const [open, setOpen] = useState(focusedGoal !== undefined);
  const sections = initiatives.map((initiative) => ({
    initiative,
    rows: initiativeGoals(projection, environmentId, initiative, threads, scope),
  }));
  const counts = goalStripCounts(sections.flatMap(({ rows }) => rows));
  return (
    <section aria-label="Initiative goals" className="@container shrink-0 border-t border-border">
      {open && (
        <div className="max-h-[min(50cqh,22rem)] overflow-y-auto px-1 pt-1">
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
      )}
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-8 w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 text-left text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="font-medium text-foreground">Goals</span>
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
          {counts.recorded.map(({ status, count, label }) => (
            <GoalStatusBadge key={status ?? ""} status={status}>
              {count} {label}
            </GoalStatusBadge>
          ))}
          <span className="ms-auto text-muted-foreground">
            {open ? <ChevronDownIcon className="size-4" /> : <ChevronUpIcon className="size-4" />}
          </span>
        </button>
        <WorkmapButton
          environmentId={environmentId}
          initiative={
            initiatives.find((initiative) =>
              goals.some((goal) => goal.id === focusedGoal && goal.parentId === initiative.id),
            ) ?? initiatives[0]!
          }
        />
      </div>
    </section>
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
  const shown = showFinished ? rows : rows.filter((row) => !goalFinished(row.goal.status));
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
            {shown.map((row, index) => (
              <GoalRow
                key={row.goal.id}
                {...{ row, initiative, environmentId, threads }}
                previousOrder={shown[index - 1]?.goal.order}
                nextOrder={shown[index + 1]?.goal.order}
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
      {rows.map((row) => {
        const index = allRows.indexOf(row);
        return (
          <GoalRow
            key={row.goal.id}
            {...{ row, initiative, environmentId, threads }}
            previousOrder={allRows[index - 1]?.goal.order}
            nextOrder={allRows[index + 1]?.goal.order}
          />
        );
      })}
    </>
  );
}
