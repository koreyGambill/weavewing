import {
  MAX_GOAL_CHECKS,
  type GoalCheckStatus,
  type EnvironmentId,
  type Group,
  type GroupId,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Tabs } from "@base-ui/react/tabs";
import { ThreadOpenLink } from "~/components/ThreadOpenLink";
import { formatDuration } from "@weave/shared/orchestrationTiming";
import { minuteTickMs, secondTick } from "@weave/client-runtime/clock";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import type { EnvironmentProject } from "@weave/client-runtime/state/models";
import * as Schema from "effect/Schema";
import {
  ChevronDownIcon,
  FolderIcon,
  LayersIcon,
  MapIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useId, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

import { SideToolStrip, SideToolTabs } from "../../components/SideToolFrame";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { Toggle } from "../../components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { threadKey } from "@weave/client-runtime/state/entities";
import {
  useAllEnvironmentShellsBootstrapped,
  useHiddenThreadKeys,
  useThreadShells,
} from "../../state/entities";
import { createArcReader, type ArcInput } from "@weave/client-runtime/arc-reader";
import {
  goalBrief,
  goalIsLive,
  goalWorkStatus,
  goalWorkStatusText,
} from "@weave/client-runtime/goal-brief";
import {
  isLastKnown,
  LAST_KNOWN,
  WORK_STATUS,
  type WorkStatus,
  workStatusText,
} from "@weave/client-runtime/work-status";
import { WorkStatusMark, workStatusTextClass } from "../../components/WorkStatusMark";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import { initiativeGoals } from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { groupProjectionsAtom } from "../../state/groups";
import { threadStandings, useArcAttention } from "../../state/threadStandings";
import { arcNeedsText } from "../../components/sidebar/sidebarArcs.logic";
import { useSeenThreads } from "./useSeenThreads";
import { GoalAnswers } from "../../components/initiative/GoalAnswers";
import { goalRequestIndex } from "@weave/client-runtime/goal-requests";
import {
  useArchivedGoalThreads,
  useCanEditGoals,
  useLiveShellEnvironments,
  useGoalRequestScope,
} from "../../components/initiative/state";
import { environmentSummaries } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { sideAreaOpenRequests, useToolSidebarStore } from "../../toolSidebarStore";
import type { ViewHost } from "../viewRegistry";
import {
  buildInitiativeRows,
  buildWorkmap,
  isFinishedGoal,
  hasLiveRunTiming,
  latestRunTimeline,
  NO_INITIATIVE_LANE_KEY,
  WORKMAP_STALL_LIMIT_MS,
  type WorkmapModel,
  type WorkmapThread,
  type WorkmapThreadState,
  type WorkmapWait,
  type WorkmapWorkItem,
} from "./workmap.logic";
import { workmapTarget, type WorkmapTarget } from "./openInWorkmap";
import { LatestRunUsage } from "./LatestRunUsage";
import { GoalCheckStarterCue } from "./GoalCheckStarters";
import { GoalChecks } from "./GoalChecks";
import {
  buildThreadFlow,
  layoutThreadFlowEdges,
  layoutWorkmapCanvas,
  WORKMAP_CANVAS,
} from "./workmapCanvas.logic";

const WorkmapMode = Schema.Literals(["canvas", "list"]);
type WorkmapMode = typeof WorkmapMode.Type;
const THIS_THREAD = "this-thread";
const ALL_PROJECTS = "all";

const STATE_LABELS: Record<WorkmapThreadState, string> = {
  working: "Working",
  waiting: "Waiting",
  "needs-you": "Needs you",
  idle: "Idle",
  unknown: "State unknown",
  settled: "Settled",
};

const STALL_LIMIT_LABEL = `${WORKMAP_STALL_LIMIT_MS / 60_000} minutes`;

function formatAge(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function waitAge(thread: WorkmapThread, now: number): string | null {
  return thread.waitingSince === null ? null : formatAge(now - Date.parse(thread.waitingSince));
}

function waitTargetLabel(wait: WorkmapWait): string {
  return wait.title ?? (wait.delegated ? "a delegated task" : "a thread");
}

function projectOptionLabel(
  project: EnvironmentProject,
  projects: ReadonlyArray<EnvironmentProject>,
) {
  const shared = projects.some((other) => other !== project && other.title === project.title);
  return shared ? `${project.title} (${project.environmentId})` : project.title;
}

/** Initiatives as swimlanes of their threads, work items and waits, as a canvas or a list. */
export function WorkmapView({ host, thread }: { host: ViewHost; thread: ScopedThreadRef | null }) {
  const threadKey = host === "panel" && thread ? scopedThreadKey(thread) : undefined;
  const panelTarget = workmapTarget(
    useToolSidebarStore((state) =>
      host === "panel" && state.view === "work-map" ? state.revealSection : null,
    ),
  );
  const focusRequest = useToolSidebarStore((state) =>
    host === "panel" && state.open && state.view === "work-map" ? sideAreaOpenRequests() : 0,
  );
  return (
    <WorkmapContent
      key={
        panelTarget ? `${panelTarget.kind}:${panelTarget.key}:${focusRequest}` : (threadKey ?? "")
      }
      target={panelTarget}
      threadKey={threadKey}
    />
  );
}

function WorkmapContent({
  target,
  threadKey,
}: {
  target: WorkmapTarget | undefined;
  threadKey: string | undefined;
}) {
  const initiative = target?.kind === "initiative" ? target.key : undefined;
  const targetThreadKey = target?.kind === "thread" ? target.key : undefined;
  const threads = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const groups = useAtomValue(groupProjectionsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const machines = useAtomValue(environmentSummaries.identitiesAtom);
  const now = minuteTickMs(useNowMinute());
  const requestScope = useGoalRequestScope();
  const handleNewThread = useNewThreadHandler();
  const [preferredMode, setPreferredMode] = useLocalStorage<WorkmapMode, WorkmapMode>(
    "weave:workmap:mode:v1",
    "canvas",
    WorkmapMode,
  );
  const [preferredScope, setPreferredScope] = useLocalStorage<string, string>(
    threadKey ? "weave:workmap:panel-scope:v1" : "weave:workmap:scope:v1",
    threadKey ? THIS_THREAD : ALL_PROJECTS,
    Schema.String,
  );
  const [showTarget, setShowTarget] = useState(target !== undefined);
  const scopeKey = showTarget ? ALL_PROJECTS : preferredScope;
  const focusKey = scopeKey === THIS_THREAD ? threadKey : undefined;
  const mode = showTarget ? "canvas" : preferredMode;
  const setMode = (value: WorkmapMode) => {
    setShowTarget(false);
    setPreferredMode(value);
  };
  const setScopeKey = (value: string) => {
    setShowTarget(false);
    setPreferredScope(value);
  };
  const [preferShowSettled, setPreferShowSettled] = useState(false);
  const selectedThreadKey = showTarget ? targetThreadKey : undefined;
  // A settled target stays visible, even when it loads after the panel opened.
  const showSettled =
    preferShowSettled ||
    (selectedThreadKey !== undefined &&
      threads.some(
        (thread) =>
          thread.settledOverride === "settled" &&
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === selectedThreadKey,
      ));
  const setShowSettled = (value: boolean) => {
    if (!value) setShowTarget(false);
    setPreferShowSettled(value);
  };

  const listedProjects = projects
    .filter((project) => project.isScratch !== true)
    .toSorted((left, right) => left.title.localeCompare(right.title));
  const scopedProject =
    listedProjects.find(
      (project) =>
        scopedProjectKey(scopeProjectRef(project.environmentId, project.id)) === scopeKey,
    ) ?? null;
  const machine = machines.find(({ environmentId }) => scopeKey === `machine:${environmentId}`);
  const scope = scopedProject
    ? { environmentId: scopedProject.environmentId, projectId: scopedProject.id }
    : (machine ?? null);
  const fullModel = buildWorkmap({
    threads: useSeenThreads(threads),
    groups,
    scope,
    showSettled,
    now,
    focusKey,
    activities: useAtomValue(threadStandings.activitiesAtom),
    questionsOn: requestScope.questionsOn,
    live: requestScope.live,
  });
  const allThreads = fullModel.lanes.flatMap((lane) => lane.threads);
  const levels = focusKey ? buildThreadFlow(allThreads, focusKey) : [];
  const flowKeys = new Set(levels.flat().map(({ key }) => key));
  const model = focusKey
    ? {
        lanes: fullModel.lanes
          .map((lane) => ({
            ...lane,
            threads: lane.threads.filter(({ key }) => flowKeys.has(key)),
          }))
          .filter((lane) => lane.threads.length > 0),
        stalledCount: levels.flat().filter(({ stalled }) => stalled).length,
        hiddenSettledCount: 0,
      }
    : fullModel;
  const requests = goalRequestIndex(threads, requestScope);
  const canvas =
    mode === "canvas" || focusKey
      ? buildInitiativeRows({
          threads,
          groups,
          scope,
          requests,
          showSettled,
          focusKey,
          ...(focusKey && { flowKeys }),
        })
      : null;
  const goalSource = { groups, threads, scope: requestScope };
  const [readStandings] = useState(() => createArcReader(goalStandings));
  const standings: GoalStandings = new Map(
    [
      ...readStandings(
        Array.from(groups, ([environmentId, projection]) => ({ environmentId, projection })),
        threads,
        requestScope,
      ).values(),
    ].flat(),
  );
  const activity = new Map(
    model.lanes.flatMap((lane) => lane.threads.map((thread) => [thread.key, thread] as const)),
  );
  const looseThreads = canvas
    ? model.lanes.flatMap((lane) =>
        lane.threads.filter((thread) => !canvas.groupedThreadKeys.has(thread.key)),
      )
    : [];
  const selectedThreadMissing =
    selectedThreadKey !== undefined &&
    !(canvas?.rows ?? []).some((row) =>
      [row.lead, ...row.goals.flatMap((goal) => goal.threads), ...row.unassigned].some(
        (thread) =>
          thread &&
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === selectedThreadKey,
      ),
    ) &&
    !looseThreads.some((thread) => thread.key === selectedThreadKey);
  const scopeLabel = focusKey
    ? "This thread"
    : scopedProject
      ? projectOptionLabel(scopedProject, listedProjects)
      : (machine?.label ?? "All projects");

  const projectPicker = (
    <Menu>
      <MenuTrigger
        render={<Button variant="outline" size="xs" aria-label={`Project: ${scopeLabel}`} />}
      >
        {scopedProject ? <FolderIcon /> : <LayersIcon />}
        <span className="max-w-40 truncate">{scopeLabel}</span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={scope || focusKey ? scopeKey : ALL_PROJECTS}
          onValueChange={(value) => setScopeKey(String(value))}
        >
          {threadKey ? <MenuRadioItem value={THIS_THREAD}>This thread</MenuRadioItem> : null}
          <MenuRadioItem value={ALL_PROJECTS}>All projects</MenuRadioItem>
          {machines.length > 1 || machine
            ? machines.map(({ environmentId, label }) => (
                <MenuRadioItem key={environmentId} value={`machine:${environmentId}`}>
                  All projects on {label}
                </MenuRadioItem>
              ))
            : null}
          {listedProjects.map((project) => {
            const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
            return (
              <MenuRadioItem key={key} value={key}>
                {projectOptionLabel(project, listedProjects)}
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );

  const stalledChip =
    model.stalledCount > 0 ? (
      <Tooltip>
        <TooltipTrigger render={<Badge variant="error" />}>
          <TriangleAlertIcon aria-hidden />
          {model.stalledCount} stalled
        </TooltipTrigger>
        <TooltipPopup>
          Threads waiting longer than {STALL_LIMIT_LABEL}, or on a thread that failed
        </TooltipPopup>
      </Tooltip>
    ) : null;
  const settledLabel = showSettled ? "Hide settled threads" : "Show settled threads";

  return (
    <Tabs.Root
      value={mode}
      onValueChange={(value) => setMode(value === "list" ? "list" : "canvas")}
      className="@container/side-tool flex min-h-0 min-w-0 flex-1 flex-col text-xs"
    >
      <SideToolStrip
        name="Workmap"
        views={
          <SideToolTabs
            label="Workmap view"
            tabs={[
              { value: "canvas", label: focusKey ? "Flow" : "Canvas" },
              { value: "list", label: "List" },
            ]}
            value={mode}
            onChange={(value) => setMode(value === "list" ? "list" : "canvas")}
          />
        }
        search={null}
        filter={
          <>
            {projectPicker}
            {stalledChip}
          </>
        }
        actions={
          <Toggle
            size="compact"
            variant="outline"
            pressed={showSettled}
            onPressedChange={setShowSettled}
            aria-label={settledLabel}
          >
            Settled
            {!showSettled && model.hiddenSettledCount > 0 ? (
              <span className="tabular-nums opacity-75">{model.hiddenSettledCount}</span>
            ) : null}
          </Toggle>
        }
        overflowActions={
          <MenuItem onClick={() => setShowSettled(!showSettled)}>{settledLabel}</MenuItem>
        }
      />
      {focusKey && !levels.length ? <MissingThreadNotice targetKey={focusKey} /> : null}
      {selectedThreadMissing ? <MissingThreadNotice targetKey={selectedThreadKey} /> : null}
      {focusKey && levels.length > 0 ? (
        <ThreadFlow
          list={mode === "list" ? model : null}
          levels={levels}
          rows={canvas?.rows ?? []}
          activity={activity}
          goalSource={goalSource}
          standings={standings}
          now={now}
        />
      ) : (
          focusKey || !canvas
            ? model.lanes.length === 0
            : canvas.rows.length === 0 && looseThreads.length === 0
        ) ? (
        <WorkmapEmpty
          scopeLabel={scope ? scopeLabel : null}
          hiddenSettledCount={model.hiddenSettledCount}
          onShowSettled={() => setShowSettled(true)}
          onNewThread={
            scopedProject
              ? () =>
                  void handleNewThread(
                    scopeProjectRef(scopedProject.environmentId, scopedProject.id),
                  )
              : null
          }
        />
      ) : mode === "list" || canvas === null ? (
        <WorkmapList {...{ model, now, standings }} />
      ) : (
        <div role="group" aria-label="Workmap canvas" className="min-h-0 flex-1 overflow-auto">
          {canvas.rows.map((row) => (
            <InitiativeRow
              key={row.key}
              row={row}
              activity={activity}
              goalSource={goalSource}
              standings={standings}
              now={now}
              showSettled={showSettled}
              targeted={showTarget && row.key === initiative}
              selectedThreadKey={selectedThreadKey}
            />
          ))}
          {looseThreads.length > 0 ? (
            <LooseThreadCanvas
              model={{
                ...model,
                lanes: [{ key: NO_INITIATIVE_LANE_KEY, initiative: null, threads: looseThreads }],
              }}
              now={now}
              standings={standings}
              selectedThreadKey={selectedThreadKey}
            />
          ) : null}
        </div>
      )}
    </Tabs.Root>
  );
}

function MissingThreadNotice({ targetKey }: { targetKey: string }) {
  const thread =
    useThreadShells().find(
      (shell) => scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)) === targetKey,
    ) ?? null;
  const hidden = useHiddenThreadKeys();
  const loaded = useAllEnvironmentShellsBootstrapped();
  // A thread the tag filter hides keeps its title off screen here too.
  const shown =
    thread !== null &&
    !hidden.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))
      ? thread
      : null;
  const reason =
    thread === null
      ? loaded
        ? "It is not available on this client."
        : "It is still loading."
      : shown === null
        ? "A thread tag filter hides it."
        : shown.deletedAt !== null
          ? "Deleted threads are not mapped."
          : shown.archivedAt !== null
            ? "Archived threads are not mapped."
            : shown.lineage.sideChat === true
              ? "Side chats are not mapped."
              : "It is not available on this client.";
  return (
    <p role="status" className="shrink-0 border-b bg-muted/40 px-3 py-1.5 text-muted-foreground">
      {shown ? `“${shown.title}”` : "This thread"} is not on the Workmap. {reason}
    </p>
  );
}

function WorkmapEmpty({
  scopeLabel,
  hiddenSettledCount,
  onShowSettled,
  onNewThread,
}: {
  scopeLabel: string | null;
  hiddenSettledCount: number;
  onShowSettled: () => void;
  onNewThread: (() => void) | null;
}) {
  return (
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MapIcon />
        </EmptyMedia>
        <EmptyTitle>Nothing to map {scopeLabel ? `in ${scopeLabel}` : ""} yet</EmptyTitle>
        <EmptyDescription>No arcs or visible threads match this view.</EmptyDescription>
      </EmptyHeader>
      {onNewThread || hiddenSettledCount > 0 ? (
        <EmptyContent className="flex-row justify-center">
          {onNewThread ? (
            <Button size="sm" onClick={onNewThread}>
              <PlusIcon />
              New thread
            </Button>
          ) : null}
          {hiddenSettledCount > 0 ? (
            <Button size="sm" variant="ghost" onClick={onShowSettled}>
              Show {hiddenSettledCount} settled
            </Button>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/** What a thread is doing, in one word. */
function threadWord({ state, status, stalled }: WorkmapThread) {
  if (state === "needs-you") return STATE_LABELS[state];
  if (stalled) return "Stalled";
  return status === "blocked" || status === "paused" || status === "new reply"
    ? WORK_STATUS[status].word
    : STATE_LABELS[state];
}

function ThreadMark({ thread }: { thread: WorkmapThread }) {
  return (
    <WorkStatusMark
      status={thread.status}
      decorative
      lastKnown={isLastKnown(thread.status, thread.live)}
    />
  );
}

interface GoalStanding {
  readonly status: WorkStatus;
  readonly text: string;
  readonly word: string;
  readonly lastKnown: boolean;
}
/** By work item key. */
type GoalStandings = ReadonlyMap<string, GoalStanding>;

/** How an arc's goals stand, as their rows in the goals panel say it. */
function goalStandings({ projection, environmentId, arc, threads, scope }: ArcInput) {
  return initiativeGoals(projection, environmentId, arc, threads, scope).map((row) => {
    const status = goalWorkStatus(row, { threads, live: scope.live });
    const live = goalIsLive(row.goal, scope.live);
    return [
      `goal:${row.goal.id}`,
      {
        status,
        text: goalWorkStatusText(row, status, scope.live),
        word: status === "open" && !live ? STATE_LABELS.unknown : WORK_STATUS[status].word,
        lastKnown: isLastKnown(status, live),
      },
    ] as const;
  });
}

/** A goal's mark beside its name on the map. */
function WorkItemMark({ item, standings }: { item: WorkmapWorkItem; standings: GoalStandings }) {
  const standing = standings.get(item.key);
  return (
    <WorkStatusMark
      status={standing?.status ?? item.status}
      text={standing?.text}
      size="xs"
      lastKnown={standing?.lastKnown}
    />
  );
}

function threadMeta(thread: WorkmapThread): string | null {
  const parts = [
    thread.lead ? "lead" : null,
    thread.childCount > 0
      ? `${thread.childCount} ${thread.childCount === 1 ? "subagent" : "subagents"}`
      : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function ThreadChips({ thread, now }: { thread: WorkmapThread; now: number }) {
  const age = waitAge(thread, now);
  return (
    <>
      {thread.waits.length === 0 && age !== null ? (
        <Badge variant={thread.stalled ? "error" : "outline"} size="sm">
          waits on a thread · {age}
        </Badge>
      ) : null}
      {thread.waits.map((wait) => (
        <Badge
          key={wait.key}
          variant={thread.stalled ? "error" : "outline"}
          size="sm"
          className="max-w-48"
        >
          <span className="truncate">waits on {waitTargetLabel(wait)}</span>
          {age ? <span className="shrink-0">· {age}</span> : null}
        </Badge>
      ))}
      {thread.openQuestions > 0 ? (
        <Badge variant="warning" size="sm">
          {thread.openQuestions} {thread.openQuestions === 1 ? "question" : "questions"}
        </Badge>
      ) : null}
    </>
  );
}

/** The thread's full title and state, with what it waits on and for how long. */
function describeThread(thread: WorkmapThread, now: number): string {
  const age = waitAge(thread, now);
  const waits = thread.waits.map(
    (wait) => `${waitTargetLabel(wait)}${wait.failing ? ", which failed" : ""}`,
  );
  return [
    `${thread.title} · ${workStatusText(thread.status, thread.live, threadWord(thread))}`,
    age === null ? null : `Waiting ${age} on ${waits.join("; ") || "a thread"}`,
    thread.openQuestions > 0
      ? `${thread.openQuestions} open ${thread.openQuestions === 1 ? "question" : "questions"}`
      : null,
  ]
    .filter((line) => line !== null)
    .join(". ");
}

function scrollSelectedIntoView(node: HTMLElement | null) {
  node?.scrollIntoView({ block: "center", inline: "nearest" });
}

const SELECTED_THREAD_CLASS = "ring-2 ring-primary";

function ThreadLink({
  thread,
  now,
  className,
  style,
  selected = false,
  children,
}: {
  thread: WorkmapThread;
  now: number;
  className: string;
  style?: CSSProperties;
  selected?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ThreadOpenLink
            ref={selected ? scrollSelectedIntoView : undefined}
            thread={thread.ref}
            data-selected={selected ? "" : undefined}
            className={cn(className, selected && SELECTED_THREAD_CLASS)}
            style={style}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{describeThread(thread, now)}</TooltipPopup>
    </Tooltip>
  );
}

function WorkmapList({
  model,
  now,
  standings,
  children,
}: {
  model: WorkmapModel;
  standings: GoalStandings;
  now: number;
  children?: ReactNode;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {model.lanes.map((lane) => (
        <section key={lane.key} aria-label={lane.initiative?.name ?? "Not in an arc"}>
          <h3
            className={cn(
              "flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 font-medium",
              lane.initiative === null && "text-muted-foreground",
            )}
          >
            <span className="truncate">{lane.initiative?.name ?? "Not in an arc"}</span>
            <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
              {lane.threads.length} {lane.threads.length === 1 ? "thread" : "threads"}
            </span>
          </h3>
          <ul>
            {lane.threads.map((thread) => {
              const meta = threadMeta(thread);
              return (
                <li key={thread.key} className="border-b">
                  <ThreadLink
                    thread={thread}
                    now={now}
                    className="flex min-w-0 items-center gap-2 py-1.5 pr-3 hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring"
                    style={{
                      paddingLeft: 12 + Math.min(thread.depth, WORKMAP_CANVAS.maxIndentDepth) * 16,
                    }}
                  >
                    <ThreadMark thread={thread} />
                    <span className="min-w-0 truncate font-medium">{thread.title}</span>
                    {meta ? <span className="shrink-0 text-muted-foreground">· {meta}</span> : null}
                    <span className="flex-1" />
                    <ThreadChips thread={thread} now={now} />
                    <span className="shrink-0 text-muted-foreground">{threadWord(thread)}</span>
                  </ThreadLink>
                  {thread.workItems.length > 0 ? (
                    <ul aria-label={`${thread.title} work items`} className="pb-1">
                      {thread.workItems.map((item) => (
                        <li
                          key={item.key}
                          className={cn(
                            "flex min-w-0 items-center gap-1.5 py-0.5 pr-3",
                            item.done && "text-muted-foreground",
                          )}
                          style={{
                            paddingLeft:
                              30 + Math.min(thread.depth, WORKMAP_CANVAS.maxIndentDepth) * 16,
                          }}
                        >
                          <span className="flex h-4 shrink-0 items-center">
                            <WorkItemMark {...{ item, standings }} />
                          </span>
                          <span className="min-w-0 break-words">{item.title}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {children}
    </div>
  );
}

type InitiativeRowModel = ReturnType<typeof buildInitiativeRows>["rows"][number];

const CHECK_COLORS: Record<GoalCheckStatus, string> = {
  pending: "bg-muted-foreground/40",
  running: "bg-info",
  passed: "bg-success",
  failed: "bg-destructive",
  waived: "bg-muted-foreground/70",
  skipped: "border border-muted-foreground",
};

type GoalRowModel = InitiativeRowModel["goals"][number];
type GoalSource = {
  readonly groups: ReadonlyMap<EnvironmentId, GroupProjection>;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scope: GoalRequestScope;
};
type ActivityProps = {
  /** What an opened goal builds its answers from, as the goals panel does. */
  goalSource: GoalSource;
  standings: GoalStandings;
  activity: ReadonlyMap<string, WorkmapThread>;
  now: number;
  selectedThreadKey: string | undefined;
};

function activityKey(thread: InitiativeRowModel["unassigned"][number]) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

type ActivityRowsProps = ActivityProps & {
  threads: InitiativeRowModel["unassigned"];
  leadKey?: string | null;
  timeline?: ReturnType<typeof latestRunTimeline>;
};

const subscribeToStaticTime = () => () => {};
const staticTime = () => 0;

function GoalLatestRuns(props: ActivityRowsProps) {
  const live = props.threads.some((thread) => hasLiveRunTiming(thread.latestRun));
  const now = useSyncExternalStore(
    live ? secondTick.subscribe : subscribeToStaticTime,
    live ? secondTick.getSnapshot : staticTime,
  );
  return <ActivityRows {...props} timeline={latestRunTimeline(props.threads, now)} />;
}

function ActivityRows({
  threads,
  leadKey,
  activity,
  now,
  selectedThreadKey,
  timeline,
}: ActivityRowsProps) {
  return (
    <ul className={cn("grid gap-1.5", timeline === undefined && "@lg/side-tool:grid-cols-2")}>
      {threads.map((thread) => {
        const key = activityKey(thread);
        const entry = activity.get(key);
        const interval = timeline?.get(key);
        return (
          <li
            key={key}
            className={cn(
              "min-w-0",
              timeline &&
                "rounded-md border @2xl/side-tool:grid @2xl/side-tool:grid-cols-[minmax(0,1fr)_10rem] @2xl/side-tool:items-center",
            )}
          >
            <ThreadOpenLink
              ref={key === selectedThreadKey ? scrollSelectedIntoView : undefined}
              thread={scopeThreadRef(thread.environmentId, thread.id)}
              aria-label={thread.title}
              data-selected={key === selectedThreadKey ? "" : undefined}
              className={cn(
                "block rounded-md px-2 py-1.5 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                timeline
                  ? "@2xl/side-tool:grid @2xl/side-tool:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @2xl/side-tool:items-center @2xl/side-tool:gap-3"
                  : "border bg-muted/30",
                key === selectedThreadKey && SELECTED_THREAD_CLASS,
              )}
            >
              <span className="block min-w-0">
                <span className="block font-medium break-words">{thread.title}</span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                  {leadKey === key ? <span>lead</span> : null}
                  {thread.delegateRole ? (
                    <span className="capitalize">{thread.delegateRole}</span>
                  ) : thread.delegatedFrom ? (
                    <span>Delegated</span>
                  ) : null}
                  {!thread.delegateRole && thread.lineage.relationshipToParent === "subagent" ? (
                    <span>Subagent</span>
                  ) : null}
                  {thread.runtime?.providerName ? <span>{thread.runtime.providerName}</span> : null}
                  {thread.modelSelection?.model ? (
                    <span className="break-all">{thread.modelSelection.model}</span>
                  ) : null}
                  {entry ? (
                    <span className="flex items-center gap-1">
                      <ThreadMark thread={entry} />
                      {threadWord(entry)}
                    </span>
                  ) : null}
                  {entry ? <ThreadChips thread={entry} now={now} /> : null}
                </span>
              </span>
              {timeline?.size ? (
                <span className="mt-1.5 grid min-w-0 items-center gap-1.5 text-muted-foreground @2xl/side-tool:mt-0 @2xl/side-tool:grid-cols-[minmax(0,1fr)_6rem]">
                  {interval ? (
                    <>
                      <span className="relative block h-2 rounded-sm bg-muted" aria-hidden>
                        <span
                          data-run-interval
                          className={cn(
                            "absolute h-full rounded-sm",
                            interval.active ? "bg-info" : "bg-muted-foreground/50",
                          )}
                          style={{ left: `${interval.offset}%`, width: `${interval.width}%` }}
                        />
                      </span>
                      <span className="tabular-nums @2xl/side-tool:text-right">
                        {interval.durationMs === 0 ? "0ms" : formatDuration(interval.durationMs)}
                        {interval.active ? " elapsed" : null}
                      </span>
                    </>
                  ) : (
                    "Duration unknown"
                  )}
                </span>
              ) : null}
            </ThreadOpenLink>
            {timeline && thread.latestRun ? (
              <LatestRunUsage
                key={thread.latestRun.runId}
                thread={scopeThreadRef(thread.environmentId, thread.id)}
                runId={thread.latestRun.runId}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** One opened goal's answers. Its row is built here, so closed goals cost nothing. */
function OpenedGoalAnswers({
  source: { groups, threads, scope },
  environmentId,
  initiativeId,
  goal,
  now,
}: {
  source: GoalSource;
  environmentId: EnvironmentId;
  initiativeId: GroupId;
  goal: Group;
  now: number;
}) {
  const projection = groups.get(environmentId);
  const initiative = projection?.groups.find((group) => group.id === initiativeId);
  const row =
    projection && initiative
      ? initiativeGoals(projection, environmentId, initiative, threads, scope, goal.id)[0]
      : undefined;
  const archived = useArchivedGoalThreads(row ?? null);
  if (!row) return null;
  const brief = goalBrief(row, { now, threads, live: scope.live, archived });
  return <GoalAnswers {...{ row, brief, environmentId }} />;
}

function GoalRow({
  item,
  environmentId,
  initiativeId,
  standing,
  ...activityProps
}: ActivityProps & {
  item: GoalRowModel;
  standing: GoalStanding | undefined;
  environmentId: InitiativeRowModel["environmentId"];
  initiativeId: GroupId;
}) {
  const { goal, threads, leadKey, requests, offerCheckStarters } = item;
  const canEditGoals = useCanEditGoals(environmentId);
  const [expanded, setExpanded] = useState<boolean>();
  const [activityOpen, setActivityOpen] = useState(true);
  const open =
    expanded ??
    (threads.some((thread) => activityKey(thread) === activityProps.selectedThreadKey) ||
      requests.length > 0);
  const workingCount = open
    ? threads.filter(
        (thread) =>
          thread.runtime?.status === "running" &&
          activityProps.activity.get(activityKey(thread))?.state === "working",
      ).length
    : 0;
  const checks = goal.checks?.filter((check) => !check.withdrawn) ?? [];
  const panelId = useId();
  return (
    <section
      aria-label={goal.name}
      className={cn(
        "min-w-0 rounded-md border bg-card",
        item.depth > 0 && "ml-2 @lg/side-tool:ml-4",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-2.5 py-2 text-left hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => setExpanded(!open)}
      >
        <ChevronDownIcon aria-hidden className={cn("size-3.5 shrink-0", !open && "-rotate-90")} />
        <span data-goal-title className="min-w-0 flex-1 basis-32 font-medium break-words">
          {goal.name}
        </span>
        {!open && offerCheckStarters && canEditGoals ? (
          <GoalCheckStarterCue
            environmentId={goal.homeProject.environmentId}
            projectId={goal.homeProject.projectId}
            remaining={MAX_GOAL_CHECKS - (goal.checks?.length ?? 0)}
          />
        ) : null}
        {!open && checks.length ? (
          <span className="flex max-w-32 flex-wrap gap-1" aria-label="Recorded checks" role="group">
            {checks.map((check) => (
              <span
                key={check.id}
                role="img"
                aria-label={`${check.title}: ${check.status}`}
                className={cn("h-1.5 w-3 rounded-sm", CHECK_COLORS[check.status])}
              />
            ))}
          </span>
        ) : null}
        {!open && checks.some((entry) => entry.status === "failed") && (
          <span className="text-destructive">Check failed</span>
        )}
        {standing ? (
          <span
            className={cn(
              "flex items-center gap-1.5",
              workStatusTextClass(standing.lastKnown ? "open" : standing.status),
            )}
          >
            <WorkStatusMark
              status={standing.status}
              text={standing.text}
              lastKnown={standing.lastKnown}
            />
            <span aria-hidden>{standing.word}</span>
          </span>
        ) : null}
        {requests.length ? (
          <Badge variant="warning" size="sm">
            {requests.length} {requests.length === 1 ? "question" : "questions"}
          </Badge>
        ) : null}
      </button>
      {open ? (
        <div id={panelId} className="grid gap-2 border-t p-2.5">
          <OpenedGoalAnswers
            source={activityProps.goalSource}
            now={activityProps.now}
            {...{ environmentId, initiativeId, goal }}
          />
          <GoalChecks
            environmentId={environmentId}
            initiativeId={initiativeId}
            goal={goal}
            allowCheckStarters={item.allowCheckStarters}
          />
          {threads.length ? (
            <details
              open={activityOpen}
              onToggle={(event) => setActivityOpen(event.currentTarget.open)}
            >
              <summary className="mb-1.5 cursor-pointer rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
                Latest runs · {threads.length} {threads.length === 1 ? "thread" : "threads"}
                {workingCount > 1 ? ` · ${workingCount} working` : null}
              </summary>
              {activityOpen ? (
                <GoalLatestRuns threads={threads} leadKey={leadKey} {...activityProps} />
              ) : null}
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function InitiativeRow({
  row,
  targeted,
  showSettled,
  ...activityProps
}: ActivityProps & { row: InitiativeRowModel; targeted: boolean; showSettled: boolean }) {
  const selectedGoal = row.goals.find(({ threads }) =>
    threads.some((thread) => activityKey(thread) === activityProps.selectedThreadKey),
  );
  const [showFinished, setShowFinished] = useState(false);
  const [open, setOpen] = useState(true);
  const finishedCount = row.goals.filter(({ goal }) => isFinishedGoal(goal.status)).length;
  const asks = useArcAttention(row.environmentId, row.initiative.id);
  const needsYou = asks.needsYou.length;
  const blocked = asks.blocked.length;
  const failing = row.goals.filter(
    ({ goal }) =>
      !isFinishedGoal(goal.status) &&
      goal.status !== "paused" &&
      goal.checks?.some((item) => !item.withdrawn && item.status === "failed"),
  ).length;
  const live = useLiveShellEnvironments().has(row.environmentId);
  const panelId = useId();
  const lead = row.lead;
  return (
    <section
      ref={
        targeted ? (node) => node?.scrollIntoView({ block: "start", inline: "nearest" }) : undefined
      }
      aria-label={row.initiative.name}
      className="border-b px-3 py-2"
    >
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen(!open)}
          className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-sm py-1.5 text-left hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronDownIcon aria-hidden className={cn("size-3.5 shrink-0", !open && "-rotate-90")} />
          <span className="min-w-0 flex-1 basis-32 font-semibold break-words">
            {row.initiative.name}
          </span>
          <span className="text-muted-foreground">
            {row.goals.length} {row.goals.length === 1 ? "goal" : "goals"}
          </span>
          {needsYou > 0 ? (
            <Badge variant="warning" size="sm">
              {arcNeedsText(needsYou)}
            </Badge>
          ) : null}
          {live ? null : <span className="text-muted-foreground">{LAST_KNOWN}</span>}
          {blocked > 0 ? (
            <Badge variant={live ? "error" : "outline"} size="sm">
              {blocked} blocked
            </Badge>
          ) : null}
          {failing > 0 ? (
            <Badge variant={live ? "error" : "outline"} size="sm">
              {failing} with a failed check
            </Badge>
          ) : null}
        </button>
      </h3>
      {open ? (
        <div id={panelId} className="grid gap-1.5 pb-1">
          {lead && (showSettled || lead.settledOverride !== "settled") ? (
            <ActivityRows threads={[lead]} leadKey={activityKey(lead)} {...activityProps} />
          ) : null}
          {row.goals
            .filter(
              (item) => showFinished || item === selectedGoal || !isFinishedGoal(item.goal.status),
            )
            .map((item) => (
              <GoalRow
                key={item.goal.id}
                item={item}
                environmentId={row.environmentId}
                initiativeId={row.initiative.id}
                standing={activityProps.standings.get(`goal:${item.goal.id}`)}
                {...activityProps}
              />
            ))}
          {finishedCount > 0 ? (
            <div>
              <Toggle
                size="compact"
                variant="outline"
                pressed={showFinished}
                onPressedChange={setShowFinished}
              >
                {finishedCount} {finishedCount === 1 ? "finished goal" : "finished goals"}
              </Toggle>
            </div>
          ) : null}
          {row.unassigned.length ? (
            <details
              open={row.unassigned.some(
                (thread) => activityKey(thread) === activityProps.selectedThreadKey,
              )}
            >
              <summary className="mb-1.5 cursor-pointer rounded-sm py-1 text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
                No goal · {row.unassigned.length}
              </summary>
              <ActivityRows threads={row.unassigned} {...activityProps} />
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ThreadFlow({
  list,
  levels,
  rows,
  activity,
  goalSource,
  standings,
  now,
}: {
  list: WorkmapModel | null;
  levels: ReadonlyArray<ReadonlyArray<WorkmapThread>>;
  rows: ReadonlyArray<InitiativeRowModel>;
  activity: ActivityProps["activity"];
  goalSource: GoalSource;
  standings: GoalStandings;
  now: number;
}) {
  const flowId = useId();
  const threads = levels.flat();
  const byKey = new Map(
    threads.map((thread, index) => [thread.key, { thread, id: `${flowId}-${index}` }]),
  );
  const goals = rows.flatMap((row) =>
    row.goals.flatMap((item) => {
      const related =
        [...item.directThreadKeys].some((key) => byKey.has(key)) ||
        item.threads.some((thread) => byKey.has(activityKey(thread)));
      return related ? [{ row, item }] : [];
    }),
  );

  const checks =
    goals.length > 0 ? (
      <section
        id={`${flowId}-checks`}
        tabIndex={-1}
        aria-label="Goal checks"
        className="grid gap-1.5 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <h3 className="font-medium">Goal checks</h3>
        {goals.map(({ row, item }) => (
          <GoalRow
            key={`${row.key}/${item.goal.id}`}
            item={item}
            environmentId={row.environmentId}
            initiativeId={row.initiative.id}
            standing={standings.get(`goal:${item.goal.id}`)}
            standings={standings}
            activity={activity}
            goalSource={goalSource}
            now={now}
            selectedThreadKey={undefined}
          />
        ))}
      </section>
    ) : null;
  if (list)
    return (
      <WorkmapList model={list} now={now} standings={standings}>
        {checks && <div className="p-3">{checks}</div>}
      </WorkmapList>
    );
  const edges = layoutThreadFlowEdges(threads);
  const trackCount = edges.reduce((count, edge) => Math.max(count, edge.track + 1), 0);
  const gutter = Math.min(72, 14 + trackCount * 8);
  const outgoing = new Map<number, (typeof edges)[number][]>();
  for (const edge of edges) {
    const sourceEdges = outgoing.get(edge.from) ?? [];
    sourceEdges.push(edge);
    outgoing.set(edge.from, sourceEdges);
  }
  const jumpTo = (key: string, label: string) => {
    const target = byKey.get(key);
    if (!target) return null;
    return (
      <button
        type="button"
        className="text-left font-medium wrap-anywhere hover:underline focus-visible:underline"
        onClick={() => document.getElementById(target.id)?.focus()}
      >
        {label}
      </button>
    );
  };

  return (
    <div role="group" aria-label="Thread flow" className="min-h-0 flex-1 overflow-auto p-3">
      <div className="grid gap-3">
        {edges.length > 0 ? (
          <div
            className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground"
            aria-hidden="true"
          >
            <span>
              Delegates <span className="text-foreground">━▸</span>
            </span>
            <span>
              Waits on <span className="text-foreground">╌▸</span>
            </span>
            <span>
              Stalled wait <span className="text-destructive">╌▸</span>
            </span>
          </div>
        ) : null}
        <div role="group" aria-label="Flow threads">
          <ul
            className="grid gap-y-3"
            style={{
              gridTemplateColumns: edges.length ? `${gutter}px minmax(0, 1fr)` : "minmax(0, 1fr)",
            }}
          >
            {threads.map((thread, index) => {
              const age = waitAge(thread, now);
              return (
                <li
                  key={thread.key}
                  id={byKey.get(thread.key)?.id}
                  tabIndex={-1}
                  style={{ gridRow: index + 1, gridColumn: edges.length ? 2 : 1 }}
                  className={cn(
                    "min-w-0 rounded-md border bg-card p-2.5 focus-visible:outline-2 focus-visible:outline-ring",
                    index === 0 && "border-primary",
                    thread.stalled && "border-destructive",
                  )}
                >
                  <ThreadLink
                    thread={thread}
                    now={now}
                    className="block rounded-sm font-semibold wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {thread.title}
                  </ThreadLink>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-muted-foreground">
                    <ThreadMark thread={thread} />
                    {threadWord(thread)}
                    {age !== null ? ` · ${age}` : null}
                    {thread.openQuestions > 0
                      ? ` · ${thread.openQuestions} open ${thread.openQuestions === 1 ? "question" : "questions"}`
                      : null}
                  </div>
                  {index === 0 && goals.length > 0 ? (
                    <button
                      type="button"
                      className="mt-1.5 text-left font-medium hover:underline focus-visible:underline"
                      onClick={() => document.getElementById(`${flowId}-checks`)?.focus()}
                    >
                      Inspect goal checks
                    </button>
                  ) : null}
                  {(outgoing.get(index) ?? []).map((edge) => {
                    const target = threads[edge.to];
                    if (!target) return null;
                    const action = edge.kind === "delegation" ? "Delegates to" : "Waits on";
                    const state = edge.kind === "stalled" ? " (stalled)" : "";
                    return (
                      <div key={edge.key} className="sr-only focus-within:not-sr-only">
                        {jumpTo(
                          target.key,
                          `${action} ${target.title}${state}${edge.failing ? " (failed)" : ""}`,
                        )}
                      </div>
                    );
                  })}
                  {thread.waits
                    .filter((wait) => wait.targetKey === null || !byKey.has(wait.targetKey))
                    .map((wait) => (
                      <div
                        key={wait.key}
                        className={cn(
                          "mt-1.5 wrap-anywhere",
                          thread.stalled ? "text-destructive" : "text-muted-foreground",
                        )}
                      >
                        Waits on {waitTargetLabel(wait)}
                        {wait.failing ? " (failed)" : null}
                      </div>
                    ))}
                  {age !== null && thread.waits.length === 0 ? (
                    <div className="mt-1.5 text-muted-foreground">Waits on a thread</div>
                  ) : null}
                  {thread.workItems
                    .filter(({ key }) => key === "provider-goal")
                    .map((item) => (
                      <div key={item.key} className="mt-1.5 wrap-anywhere text-muted-foreground">
                        {item.done ? "Completed goal" : "Goal"} · {item.title}
                      </div>
                    ))}
                </li>
              );
            })}
            {edges.map((edge) => {
              const down = edge.from <= edge.to;
              const loop = edge.first === edge.last;
              const dashed = edge.kind !== "delegation";
              const low = dashed ? 35 : 19;
              const high = dashed ? 46 : 30;
              return (
                <li
                  key={edge.key}
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none relative z-10",
                    edge.kind !== "stalled" && "text-muted-foreground",
                    edge.kind === "stalled" && "text-destructive",
                  )}
                  style={{
                    gridColumn: 1,
                    gridRow: `${edge.first + 1} / ${edge.last + (loop ? 2 : 1)}`,
                  }}
                >
                  <span
                    className={cn(
                      "absolute -right-px border-y-2 border-l-2",
                      dashed && "border-dashed",
                    )}
                    style={{
                      borderColor: "currentColor",
                      left: `calc(100% - ${10 + (edge.track * (gutter - 14)) / trackCount}px)`,
                      top: low,
                      ...(loop ? { height: high - low } : { bottom: -(high + 12) }),
                    }}
                  >
                    <span
                      className={cn(
                        "absolute -right-px size-[7px] rotate-45 border-t-2 border-r-2",
                        down ? "-bottom-[4.5px]" : "-top-[4.5px]",
                      )}
                      style={{ borderColor: "currentColor" }}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
        {checks}
      </div>
    </div>
  );
}

const EDGE_CLASSES = {
  item: "stroke-border",
  subagent: "stroke-border",
  waits: "stroke-muted-foreground",
  stalled: "stroke-destructive",
} as const;

function LooseThreadCanvas({
  model,
  now,
  standings,
  selectedThreadKey,
}: {
  model: WorkmapModel;
  now: number;
  standings: GoalStandings;
  selectedThreadKey: string | undefined;
}) {
  const layout = layoutWorkmapCanvas(model);
  const markerId = useId();
  const c = WORKMAP_CANVAS;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="relative" style={{ width: layout.width, height: layout.height }}>
          <span className="absolute top-1 text-muted-foreground" style={{ left: c.threadX }}>
            Threads
          </span>
          <span className="absolute top-1 text-muted-foreground" style={{ left: c.itemX }}>
            Work items
          </span>
          {layout.lanes.map((lane) => (
            <div
              key={lane.key}
              className="absolute inset-x-0 border-t"
              style={{ top: lane.y, height: lane.height }}
            >
              <div
                className={cn(
                  "px-3 pt-2.5 font-medium break-words",
                  lane.muted && "text-muted-foreground",
                )}
                style={{ width: c.laneLabelWidth }}
              >
                {lane.title}
              </div>
            </div>
          ))}
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-0"
            fill="none"
            width={layout.width}
            height={layout.height}
          >
            <defs>
              {(["waits", "stalled"] as const).map((kind) => (
                <marker
                  key={kind}
                  id={`${markerId}-${kind}`}
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path
                    d="M0 0 8 4 0 8z"
                    className={kind === "stalled" ? "fill-destructive" : "fill-muted-foreground"}
                  />
                </marker>
              ))}
            </defs>
            {layout.edges.map((edge) => (
              <path
                key={edge.key}
                d={edge.d}
                className={EDGE_CLASSES[edge.kind]}
                strokeWidth={edge.kind === "stalled" ? 2 : 1.25}
                markerEnd={
                  edge.kind === "waits" || edge.kind === "stalled"
                    ? `url(#${markerId}-${edge.kind})`
                    : undefined
                }
              />
            ))}
          </svg>
          {layout.threads.map((node) => {
            const age = waitAge(node.thread, now);
            return (
              <ThreadLink
                key={node.thread.key}
                thread={node.thread}
                now={now}
                selected={node.thread.key === selectedThreadKey}
                className={cn(
                  "absolute flex items-center gap-1.5 rounded-md border bg-card px-2 shadow-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                  node.thread.stalled && "border-destructive/60",
                )}
                style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
              >
                <ThreadMark thread={node.thread} />
                <span className="min-w-0 flex-1 truncate font-medium">{node.thread.title}</span>
                {node.thread.openQuestions > 0 ? (
                  <Badge variant="warning" size="sm">
                    {node.thread.openQuestions}
                  </Badge>
                ) : null}
                {age ? (
                  <Badge variant={node.thread.stalled ? "error" : "outline"} size="sm">
                    {age}
                  </Badge>
                ) : null}
              </ThreadLink>
            );
          })}
          {layout.items.map((node) => (
            <Tooltip key={node.key}>
              <TooltipTrigger
                render={
                  <div
                    className={cn(
                      "absolute flex items-center gap-1.5 rounded-md border bg-background px-2",
                      node.item.done && "text-muted-foreground",
                    )}
                    style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
                  />
                }
              >
                <WorkItemMark item={node.item} standings={standings} />
                <span className="min-w-0 truncate">{node.item.title}</span>
              </TooltipTrigger>
              <TooltipPopup>{node.item.title}</TooltipPopup>
            </Tooltip>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-t px-3 py-1.5 text-muted-foreground">
        <LegendSwatch className="stroke-muted-foreground" label="waits on" />
        <LegendSwatch className="stroke-destructive" label="stalled" wide />
        <LegendSwatch className="stroke-border" label="subagent or work item" />
      </div>
    </div>
  );
}

function LegendSwatch({
  className,
  label,
  wide = false,
}: {
  className: string;
  label: string;
  wide?: boolean;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <svg aria-hidden viewBox="0 0 24 8" className="h-2 w-6">
        <path d="M1 4H23" className={className} strokeWidth={wide ? 2.5 : 1.5} />
      </svg>
      {label}
    </span>
  );
}
