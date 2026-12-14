import { useAtomValue } from "@effect/atom-react";
import { Tabs } from "@base-ui/react/tabs";
import { Link, useSearch } from "@tanstack/react-router";
import { minuteTickMs } from "@weave/client-runtime/clock";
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
  CircleCheckIcon,
  CircleIcon,
  FolderIcon,
  LayersIcon,
  MapIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useId, useState, type CSSProperties, type ReactNode } from "react";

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
import { goalReason } from "../../components/initiative/goals";
import { groupProjectionsAtom } from "../../state/groups";
import { useOpenGoalRequest } from "../../components/initiative/GoalRequestList";
import { goalRequestIndex, type GoalRequest } from "../../components/initiative/goalRequests";
import { useGoalRequestScope } from "../../components/initiative/state";
import { environmentSummaries } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { sideAreaOpenRequests, useToolSidebarStore } from "../../toolSidebarStore";
import type { ViewHost } from "../viewRegistry";
import {
  buildInitiativeRows,
  buildWorkmap,
  isFinishedGoal,
  NO_INITIATIVE_LANE_KEY,
  WORKMAP_STALL_LIMIT_MS,
  type WorkmapModel,
  type WorkmapThread,
  type WorkmapThreadState,
  type WorkmapWait,
} from "./workmap.logic";
import { workmapTarget, type WorkmapTarget } from "./openInWorkmap";
import { layoutWorkmapCanvas, WORKMAP_CANVAS } from "./workmapCanvas.logic";

const WorkmapMode = Schema.Literals(["canvas", "list"]);
type WorkmapMode = typeof WorkmapMode.Type;
const ALL_PROJECTS = "all";

const STATE_LABELS: Record<WorkmapThreadState, string> = {
  working: "Working",
  waiting: "Waiting",
  "needs-you": "Needs you",
  idle: "Idle",
  settled: "Settled",
};

const STATE_DOTS: Record<WorkmapThreadState, string> = {
  working: "bg-primary",
  waiting: "bg-warning",
  "needs-you": "bg-info",
  idle: "bg-muted-foreground",
  settled: "bg-muted-foreground/50",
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
export function WorkmapView({ host }: { host: ViewHost }) {
  const pageInitiative = useSearch({ strict: false, select: (search) => search.initiative });
  const panelTarget = workmapTarget(
    useToolSidebarStore((state) =>
      host === "panel" && state.view === "thread-map" ? state.revealSection : null,
    ),
  );
  const focusRequest = useToolSidebarStore((state) =>
    host === "panel" && state.open && state.view === "thread-map" ? sideAreaOpenRequests() : 0,
  );
  const target =
    host === "page"
      ? pageInitiative === undefined
        ? undefined
        : ({ kind: "initiative", key: pageInitiative } as const)
      : panelTarget;
  return (
    <WorkmapContent
      key={
        panelTarget
          ? `${panelTarget.kind}:${panelTarget.key}:${focusRequest}`
          : (pageInitiative ?? "")
      }
      target={target}
    />
  );
}

function WorkmapContent({ target }: { target: WorkmapTarget | undefined }) {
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
    "weave:workmap:scope:v1",
    ALL_PROJECTS,
    Schema.String,
  );
  const [showTarget, setShowTarget] = useState(target !== undefined);
  const mode = showTarget ? "canvas" : preferredMode;
  const scopeKey = showTarget ? ALL_PROJECTS : preferredScope;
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
  const model = buildWorkmap({ threads, groups, scope, showSettled, now });
  const requests = goalRequestIndex(threads, requestScope);
  const canvas =
    mode === "canvas" ? buildInitiativeRows({ threads, groups, scope, requests }) : null;
  const looseThreads = canvas
    ? model.lanes.flatMap((lane) =>
        lane.threads.filter((thread) => !canvas.groupedThreadKeys.has(thread.key)),
      )
    : [];
  const selectedThreadMissing =
    selectedThreadKey !== undefined &&
    !(canvas?.rows ?? []).some((row) =>
      [...row.goals.flatMap((goal) => goal.threads), ...row.unassigned].some(
        (thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === selectedThreadKey,
      ),
    ) &&
    !looseThreads.some((thread) => thread.key === selectedThreadKey);
  const scopeLabel = scopedProject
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
          value={scope ? scopeKey : ALL_PROJECTS}
          onValueChange={(value) => setScopeKey(String(value))}
        >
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
              { value: "canvas", label: "Canvas" },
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
      {selectedThreadMissing ? <MissingThreadNotice targetKey={selectedThreadKey} /> : null}
      {(
        canvas ? canvas.rows.length === 0 && looseThreads.length === 0 : model.lanes.length === 0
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
      ) : canvas === null ? (
        <WorkmapList model={model} now={now} />
      ) : (
        <div role="group" aria-label="Workmap canvas" className="min-h-0 flex-1 overflow-auto">
          {canvas.rows.map((row) => (
            <InitiativeRow
              key={row.key}
              row={row}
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
        <EmptyDescription>No initiatives or visible threads match this view.</EmptyDescription>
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

function StateDot({ state, stalled }: { state: WorkmapThreadState; stalled: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", stalled ? "bg-destructive" : STATE_DOTS[state])}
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
        <Badge variant={thread.stalled ? "error" : "warning"} size="sm">
          waits on a thread · {age}
        </Badge>
      ) : null}
      {thread.waits.map((wait) => (
        <Badge
          key={wait.key}
          variant={thread.stalled ? "error" : "warning"}
          size="sm"
          className="max-w-48"
        >
          <span className="truncate">waits on {waitTargetLabel(wait)}</span>
          {age ? <span className="shrink-0">· {age}</span> : null}
        </Badge>
      ))}
      {thread.openQuestions > 0 ? (
        <Badge variant="info" size="sm">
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
    `${thread.title} · ${STATE_LABELS[thread.state]}`,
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
          <Link
            ref={selected ? scrollSelectedIntoView : undefined}
            to="/$environmentId/$threadId"
            params={thread.ref}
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

function WorkmapList({ model, now }: { model: WorkmapModel; now: number }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {model.lanes.map((lane) => (
        <section key={lane.key} aria-label={lane.initiative?.name ?? "No initiative"}>
          <h3
            className={cn(
              "flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 font-medium",
              lane.initiative === null && "text-muted-foreground",
            )}
          >
            <span className="truncate">{lane.initiative?.name ?? "No initiative"}</span>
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
                    <StateDot state={thread.state} stalled={thread.stalled} />
                    <span className="min-w-0 truncate font-medium">{thread.title}</span>
                    {meta ? <span className="shrink-0 text-muted-foreground">· {meta}</span> : null}
                    <span className="flex-1" />
                    <ThreadChips thread={thread} now={now} />
                    <span className="shrink-0 text-muted-foreground">
                      {STATE_LABELS[thread.state]}
                    </span>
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
                          {item.done ? (
                            <CircleCheckIcon aria-label="Done" className="size-3 shrink-0" />
                          ) : (
                            <CircleIcon aria-hidden className="size-3 shrink-0" />
                          )}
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
    </div>
  );
}

type InitiativeRowModel = ReturnType<typeof buildInitiativeRows>["rows"][number];

const GOAL_DOTS: Partial<Record<string, string>> = {
  active: "bg-info",
  // Hollow: the goal is open but not moving.
  paused: "border border-muted-foreground",
  blocked: "border border-muted-foreground",
  done: "bg-success",
  dropped: "bg-muted-foreground/50",
};

function GoalBox({
  title,
  status,
  reason,
  leadKey,
  threads,
  requests = [],
  selectedThreadKey,
}: {
  title: string;
  status?: string | null;
  reason?: ReturnType<typeof goalReason>;
  leadKey?: string | null;
  threads: InitiativeRowModel["unassigned"];
  /** Open questions explicitly tagged with this goal. */
  requests?: readonly GoalRequest[];
  selectedThreadKey: string | undefined;
}) {
  const openRequest = useOpenGoalRequest();
  // A tagged question is what puts a goal on the user; a needs-you mark without one is shown hollow.
  const dot =
    requests.length > 0
      ? {
          label: `${requests.length} ${requests.length === 1 ? "question" : "questions"} on you`,
          className: "bg-warning",
        }
      : status === "needs_you"
        ? { label: "marked needs you, no question tagged", className: "border border-warning" }
        : status
          ? { label: status.replaceAll("_", " "), className: GOAL_DOTS[status] }
          : undefined;
  const [first] = requests;
  return (
    <section aria-label={title} className="min-w-0 rounded-md border bg-card p-2.5">
      <h4 className="flex items-start gap-2 font-medium break-words">
        {dot?.className ? (
          <span
            role="img"
            aria-label={dot.label}
            className={cn("mt-1 size-2 shrink-0 rounded-full", dot.className)}
          />
        ) : null}
        <span className="min-w-0">{title}</span>
      </h4>
      {reason ? (
        <p className="mt-1 text-xs break-words text-muted-foreground">
          {`${reason.label}: ${reason.reason}`}
        </p>
      ) : null}
      {first ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="mt-1 block w-full cursor-pointer truncate rounded-sm text-left text-xs text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => openRequest(first)}
              />
            }
          >
            {`${first.ref} ${first.title}`}
            {requests.length > 1 ? (
              <span className="text-muted-foreground">{` · +${requests.length - 1} more`}</span>
            ) : null}
          </TooltipTrigger>
          <TooltipPopup>{`${first.ref} ${first.title} · ${first.threadTitle}`}</TooltipPopup>
        </Tooltip>
      ) : null}
      {threads.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {threads.map((thread) => {
            const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
            const selected = key === selectedThreadKey;
            return (
              <li key={key} className="min-w-0 max-w-full">
                <Link
                  ref={selected ? scrollSelectedIntoView : undefined}
                  to="/$environmentId/$threadId"
                  params={{ environmentId: thread.environmentId, threadId: thread.id }}
                  data-selected={selected ? "" : undefined}
                  className={cn(
                    "flex items-baseline gap-1 rounded-md border bg-muted/50 px-1.5 py-1 break-words hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                    selected && SELECTED_THREAD_CLASS,
                  )}
                >
                  <span className="min-w-0">{thread.title}</span>
                  {leadKey === key ? (
                    <span className="shrink-0 text-2xs text-muted-foreground">lead</span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

function InitiativeRow({
  row,
  targeted,
  selectedThreadKey,
}: {
  row: InitiativeRowModel;
  targeted: boolean;
  selectedThreadKey: string | undefined;
}) {
  const [showFinished, setShowFinished] = useState(() => {
    const holdsSelection = ({ threads }: { threads: InitiativeRowModel["unassigned"] }) =>
      threads.some(
        (thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === selectedThreadKey,
      );
    return (
      row.goals.some((goal) => isFinishedGoal(goal.goal.status) && holdsSelection(goal)) &&
      !row.goals.some((goal) => !isFinishedGoal(goal.goal.status) && holdsSelection(goal)) &&
      !holdsSelection({ threads: row.unassigned })
    );
  });
  const finishedCount = row.goals.filter(({ goal }) => isFinishedGoal(goal.status)).length;
  return (
    <section
      ref={
        targeted ? (node) => node?.scrollIntoView({ block: "start", inline: "nearest" }) : undefined
      }
      aria-label={row.initiative.name}
      className="grid gap-2 border-b px-3 py-3 @xl/side-tool:grid-cols-[10rem_minmax(0,1fr)]"
    >
      <div className="min-w-0">
        <h3 className="font-semibold break-words">{row.initiative.name}</h3>
        {finishedCount > 0 ? (
          <div className="mt-1">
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
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] items-start gap-2 @xl/side-tool:grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))]">
        {row.goals
          .filter(({ goal }) => showFinished || !isFinishedGoal(goal.status))
          .map(({ goal, leadKey, threads, requests }) => (
            <GoalBox
              key={goal.id}
              title={goal.name}
              status={goal.status}
              reason={goalReason(goal)}
              leadKey={leadKey}
              threads={threads}
              requests={requests}
              selectedThreadKey={selectedThreadKey}
            />
          ))}
        {row.unassigned.length > 0 ? (
          <GoalBox title="No goal" threads={row.unassigned} selectedThreadKey={selectedThreadKey} />
        ) : null}
      </div>
    </section>
  );
}

const EDGE_CLASSES = {
  item: "stroke-border",
  subagent: "stroke-border",
  waits: "stroke-warning",
  stalled: "stroke-destructive",
} as const;

function LooseThreadCanvas({
  model,
  now,
  selectedThreadKey,
}: {
  model: WorkmapModel;
  now: number;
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
                    className={kind === "stalled" ? "fill-destructive" : "fill-warning"}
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
                <StateDot state={node.thread.state} stalled={node.thread.stalled} />
                <span className="min-w-0 flex-1 truncate font-medium">{node.thread.title}</span>
                {node.thread.openQuestions > 0 ? (
                  <Badge variant="info" size="sm">
                    {node.thread.openQuestions}
                  </Badge>
                ) : null}
                {age ? (
                  <Badge variant={node.thread.stalled ? "error" : "warning"} size="sm">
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
                {node.item.done ? (
                  <CircleCheckIcon aria-label="Done" className="size-3 shrink-0" />
                ) : (
                  <CircleIcon aria-hidden className="size-3 shrink-0" />
                )}
                <span className="min-w-0 truncate">{node.item.title}</span>
              </TooltipTrigger>
              <TooltipPopup>
                {node.item.title}
                {node.item.done ? " · done" : ""}
              </TooltipPopup>
            </Tooltip>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-t px-3 py-1.5 text-muted-foreground">
        <LegendSwatch className="stroke-warning" label="waits on" />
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
