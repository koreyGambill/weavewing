import { Link, useSearch } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleDotIcon,
  CircleHelpIcon,
  CircleSlashIcon,
  FlagIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import {
  type EnvironmentId,
  type Group,
  type GroupProjection,
  type ThreadId,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useState } from "react";
import { useThreadShell, useThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { GoalEditor, GoalRow } from "./GoalRows";
import { GoalHistory } from "./GoalHistory";
import {
  goalLinkedThreads,
  initiativeGoals,
  mostPressing,
  sameThread,
  type InitiativeGoalRow,
} from "./goals";
import {
  useCanEditGoals,
  useGroupProjection,
  useLinkedThreadFamilies,
  useLiveShellEnvironments,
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
  const initiative = data.groups.find(
    (group) => group.kind === "initiative" && sameThread(group.leadThread, ref),
  );
  const isSubagent =
    thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom != null;
  if (
    initiative &&
    !isSubagent &&
    !thread.lineage.sideChat &&
    thread.lineage.parentThreadId == null
  ) {
    const selectedGoal = data.groups.find(
      (group) =>
        group.id === focusedGoal && group.kind === "goal" && group.parentId === initiative.id,
    );
    return (
      <LeadGoalsStrip
        key={`${initiative.id}:${selectedGoal?.id ?? ""}`}
        environmentId={environmentId}
        initiative={initiative}
        projection={data}
        focusedGoal={selectedGoal?.id}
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
    </p>
  );
}

const counts = [
  ["on you", "On you", UserRoundIcon],
  ["blocked", "Blocked", CircleSlashIcon],
  ["working", "Working", MoreHorizontalIcon],
  ["active", "Active", CircleDotIcon],
  ["all finished", "All finished", CheckIcon],
  ["failed", "Failed", XIcon],
  ["unknown", "Unknown", CircleHelpIcon],
] as const;

function LeadGoalsStrip({
  environmentId,
  initiative,
  projection,
  focusedGoal,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  projection: GroupProjection;
  focusedGoal: string | undefined;
}) {
  const threads = useThreadShells();
  const live = useLiveShellEnvironments();
  useLinkedThreadFamilies(goalLinkedThreads(projection, initiative), threads, live);
  const rows = initiativeGoals(projection, initiative, threads, live);
  const [view, setView] = useState<"goals" | "history" | null>(focusedGoal ? "goals" : null);
  const [filter, setFilter] = useState<string | null>(null);
  const [selectedGoal, setSelectedGoal] = useState(focusedGoal);
  const [showDone, setShowDone] = useState(false);
  const [adding, setAdding] = useState(false);
  const canEdit = useCanEditGoals(environmentId);
  const pressing = mostPressing(rows);
  const active = rows.filter(({ status }) => status.kind !== "done" && status.kind !== "dropped");
  const openSelectedGoal = active.some(({ goal }) => goal.id === selectedGoal)
    ? selectedGoal
    : undefined;
  if (selectedGoal !== openSelectedGoal) setSelectedGoal(openSelectedGoal);
  const visible = rows
    .filter(({ status }) =>
      showDone
        ? status.kind === "done" || status.kind === "dropped"
        : status.kind !== "done" &&
          status.kind !== "dropped" &&
          (!filter || status.kind === filter),
    )
    .filter(({ goal }) => !selectedGoal || goal.id === selectedGoal);
  return (
    <section aria-label="Initiative goals" className="@container shrink-0 border-t border-border">
      {view && (
        <div className="max-h-[min(50cqh,20rem)] overflow-y-auto">
          {view === "history" ? (
            <GoalHistory
              environmentId={environmentId}
              initiativeId={initiative.id}
              threads={threads}
            />
          ) : (
            <GoalList
              environmentId={environmentId}
              initiative={initiative}
              threads={threads}
              rows={visible}
              allRows={rows}
              onAdd={canEdit && !showDone ? () => setAdding(true) : undefined}
            />
          )}
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-1 px-2 py-1 text-xs @min-[36rem]:flex-nowrap">
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                className="grid size-8 shrink-0 place-items-center"
                to="/initiatives/$groupId"
                params={{ groupId: initiative.id }}
                search={{ initiativeEnvironment: environmentId }}
                aria-label={initiative.name}
              >
                <FlagIcon className="size-4" />
              </Link>
            }
          />
          <TooltipPopup>{initiative.name}</TooltipPopup>
        </Tooltip>
        <p
          data-goal-summary
          className="order-first line-clamp-2 min-w-0 basis-full break-words @min-[36rem]:order-none @min-[36rem]:flex-1"
        >
          {pressing ? (
            <>
              <strong>{pressing.goal.name}</strong>
              {pressing.goal.notes && ` · ${pressing.goal.notes}`}
            </>
          ) : (
            "No open goals"
          )}
        </p>
        <div className="flex min-w-0 flex-1 flex-wrap justify-end @min-[36rem]:max-w-[42%] @min-[36rem]:flex-none">
          {counts.map(([kind, label, Icon]) => {
            const matches = active.filter((row) => row.status.kind === kind);
            return (
              matches.length > 0 && (
                <Tooltip key={kind}>
                  <TooltipTrigger
                    render={
                      <Button
                        size="micro-touch"
                        variant="ghost-toggle"
                        aria-label={`${label} (${matches.length})`}
                        aria-pressed={view === "goals" && filter === kind && !showDone}
                        onClick={() => {
                          setSelectedGoal(undefined);
                          setFilter(filter === kind && view === "goals" && !showDone ? null : kind);
                          setShowDone(false);
                          setView("goals");
                        }}
                      >
                        <span className="hidden @xl:inline">{label}</span>
                        <span aria-hidden className="@xl:hidden">
                          <Icon className="size-3" />
                        </span>
                        {matches.length}
                      </Button>
                    }
                  />
                  <TooltipPopup>{matches.map((row) => row.goal.name).join(", ")}</TooltipPopup>
                </Tooltip>
              )
            );
          })}
        </div>
        <Button
          size="micro-touch"
          variant="ghost-toggle"
          aria-pressed={view === "goals" && showDone}
          onClick={() => {
            setSelectedGoal(undefined);
            setShowDone(!(view === "goals" && showDone));
            setFilter(null);
            setView("goals");
          }}
        >
          Done
        </Button>
        <Button
          size="icon-sm"
          variant="ghost-toggle"
          aria-pressed={view === "history"}
          aria-label="History"
          onClick={() => setView(view === "history" ? null : "history")}
        >
          <HistoryIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-expanded={view !== null}
          aria-label={view ? "Collapse goals" : "Expand goals"}
          onClick={() => {
            setSelectedGoal(undefined);
            setFilter(null);
            setShowDone(false);
            setView(view ? null : "goals");
          }}
        >
          {view ? <ChevronDownIcon /> : <ChevronUpIcon />}
        </Button>
      </div>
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
