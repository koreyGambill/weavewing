import { useAtomValue } from "@effect/atom-react";
import { Link, useParams } from "@tanstack/react-router";
import type {
  EnvironmentId,
  Group,
  GroupId,
  ThreadId,
  GroupCommand,
  ScopedThreadRef,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { openInitiative } from "./openInitiative";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  ChevronRightIcon,
  FlagIcon,
  MessageCircleQuestionIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import {
  connectedGroupReadStatesAtom,
  groupReadStateAtom,
  groupProjectionsAtom,
} from "../../state/groups";
import { useProjects, useThreadShells } from "../../state/entities";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { SideToolStrip } from "../SideToolFrame";
import { RelativeTime } from "../RelativeTime";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { GoalHistory } from "./GoalHistory";
import { GoalEditor } from "./GoalRows";
import { ThreadLink } from "./GoalAssignments";
import { GoalList } from "./GoalsStrip";
import { InitiativeBlock as Block } from "./InitiativeBlock";
import { InitiativeCloseBanner } from "./InitiativeCloseBanner";
import { InitiativeTrackerLinks } from "./InitiativeTrackerLinks";
import {
  goalLinkedThreads,
  initiativeGoals,
  initiativeRequests,
  sameThread,
} from "@weave/client-runtime/goals";
import { useOpenGoalRequest } from "./GoalRequestList";
import {
  initiativeProjects,
  initiativeThreadRows,
  relatedInitiatives,
  type InitiativeThreadRow,
} from "./initiativePage.logic";
import {
  useCanEditGoals,
  useGoalMutation,
  useInitiativesEnabled,
  useLinkedThreadFamilies,
  useGoalRequestScope,
} from "./state";

const initiativeStatuses = [
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "done", label: "Done" },
];

const noConnections = Atom.make<never[]>([]);

export function InitiativeTool({ thread }: { thread: ScopedThreadRef | null }) {
  const projections = useAtomValue(groupProjectionsAtom);
  const enabled = useInitiativesEnabled();
  const origin = resolveThreadRouteRef(useParams({ strict: false }));
  const section = useToolSidebarStore((state) => state.revealSection);
  const [kind, encodedEnvironment, encodedGroup, add] = section?.split(":") ?? [];
  const choices = [...projections].flatMap(([environmentId, projection]) => {
    const memberships = new Set(
      projection.memberships
        .filter(
          ({ thread: member, relation }) =>
            thread && relation === "member" && sameThread(member, thread),
        )
        .map(({ groupId }) => groupId),
    );
    return projection.groups
      .filter(
        (group) =>
          group.kind === "initiative" &&
          (memberships.has(group.id) || (thread && sameThread(group.leadThread, thread))),
      )
      .map((group) => ({ environmentId, group, value: JSON.stringify([environmentId, group.id]) }));
  });
  const requested =
    kind === "initiative" && encodedEnvironment && encodedGroup
      ? [...projections].flatMap(([environmentId, projection]) =>
          encodeURIComponent(environmentId) === encodedEnvironment
            ? projection.groups
                .filter(
                  (group) =>
                    group.kind === "initiative" && encodeURIComponent(group.id) === encodedGroup,
                )
                .map((group) => ({
                  environmentId,
                  group,
                  value: JSON.stringify([environmentId, group.id]),
                }))
            : [],
        )[0]
      : undefined;
  const selected = requested ?? choices[0];
  if (!enabled || !selected) {
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        {enabled ? "This thread has no initiatives." : "Initiatives are turned off."}
      </p>
    );
  }
  const items = choices.some(({ value }) => value === selected.value)
    ? choices
    : [selected, ...choices];
  const { environmentId, group } = selected;
  return (
    <section aria-label="Initiative" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SideToolStrip
        name="Initiative"
        search={null}
        filter={null}
        actions={null}
        overflowActions={null}
        views={
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
            {items.length > 1 ? (
              <div className="grid min-w-0 flex-1">
                <Select<string>
                  items={items.map(({ value, group }) => ({ value, label: group.name }))}
                  value={selected.value}
                  onValueChange={(value) => {
                    const next = items.find((item) => item.value === value);
                    if (next) openInitiative(next.environmentId, next.group.id);
                  }}
                >
                  <SelectTrigger size="xs" variant="ghost" aria-label="Choose initiative">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {items.map(({ value, group }) => (
                      <SelectItem key={value} value={value}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={<h2 className="min-w-0 flex-1 truncate text-sm font-semibold" />}
                >
                  {group.name}
                </TooltipTrigger>
                <TooltipPopup>{group.name}</TooltipPopup>
              </Tooltip>
            )}
            <Button
              size="xs"
              variant="ghost-muted"
              render={
                <Link
                  to="/initiatives/$groupId"
                  params={{ groupId: group.id }}
                  search={{
                    initiativeEnvironment: environmentId,
                    ...(origin
                      ? { returnEnvironment: origin.environmentId, returnThread: origin.threadId }
                      : {}),
                  }}
                />
              }
            >
              Open as page
            </Button>
          </div>
        }
      />
      <InitiativeDetails
        groupId={group.id}
        environmentId={environmentId}
        add={requested !== undefined && add === "true"}
        onCloseAdd={() => openInitiative(environmentId, group.id)}
        panel
      />
    </section>
  );
}

export function InitiativePage({
  groupId,
  environmentId,
  returnTo,
}: {
  groupId: GroupId | null;
  environmentId: EnvironmentId | undefined;
  returnTo: ScopedThreadRef | null;
}) {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <InitiativeDetails groupId={groupId} environmentId={environmentId} returnTo={returnTo} />
    </SidebarInset>
  );
}

function InitiativeBack({ thread }: { thread: ScopedThreadRef | null }) {
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      render={
        thread ? (
          <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(thread)} />
        ) : (
          <Link to="/" />
        )
      }
    >
      Back
    </Button>
  );
}

function InitiativeDetails({
  groupId,
  environmentId,
  add = false,
  onCloseAdd,
  panel = false,
  returnTo = null,
}: {
  groupId: GroupId | null;
  environmentId: EnvironmentId | undefined;
  add?: boolean;
  onCloseAdd?: () => void;
  panel?: boolean;
  returnTo?: ScopedThreadRef | null;
}) {
  const enabled = useInitiativesEnabled();
  const explicit = useAtomValue(
    groupReadStateAtom(enabled && groupId ? (environmentId ?? null) : null),
  );
  const connected = useAtomValue(
    enabled && groupId && !environmentId ? connectedGroupReadStatesAtom : noConnections,
  );
  const candidates = environmentId ? [{ environmentId, state: explicit }] : connected;
  const match = candidates.flatMap(({ environmentId: id, state }) => {
    if (state.kind !== "readable") return [];
    const projection = AsyncResult.getOrElse(state.result, () => null);
    const initiative = projection?.groups.find(
      (group) => group.kind === "initiative" && group.id === groupId,
    );
    return projection && initiative ? [{ environmentId: id, projection, initiative }] : [];
  })[0];
  const loading =
    candidates.length === 0 ||
    candidates.some(
      ({ state }) =>
        state.kind === "loading" || (state.kind === "readable" && state.result._tag === "Initial"),
    );
  const readable = candidates.some(({ state }) => state.kind === "readable");
  const failed = candidates.some(
    ({ state }) => state.kind === "readable" && state.result._tag === "Failure",
  );
  const message = !enabled
    ? "Initiatives are turned off."
    : !groupId
      ? "Initiative not found."
      : loading
        ? "Loading initiative…"
        : !readable
          ? "You need read access to view this initiative."
          : failed
            ? "Could not load the initiative."
            : "Initiative not found.";

  return (
    <>
      {match ? (
        <InitiativeContent
          key={`${match.environmentId}:${match.initiative.id}`}
          {...match}
          {...{ add, onCloseAdd, panel, returnTo }}
        />
      ) : (
        <>
          {!panel && (
            <WorkspacePageHeader electron={isElectron}>
              <InitiativeBack thread={returnTo} />
              <h1 className="min-w-0 truncate text-sm font-semibold">Initiative</h1>
            </WorkspacePageHeader>
          )}
          <p role="status" className="mx-auto max-w-4xl px-4 py-6 text-sm text-muted-foreground">
            {message}
          </p>
        </>
      )}
    </>
  );
}

function InitiativeContent({
  environmentId,
  initiative,
  projection,
  add,
  onCloseAdd,
  panel,
  returnTo,
}: {
  environmentId: EnvironmentId;
  initiative: Parameters<typeof initiativeGoals>[2];
  projection: Parameters<typeof initiativeGoals>[0];
  add: boolean;
  onCloseAdd: (() => void) | undefined;
  panel: boolean;
  returnTo: ScopedThreadRef | null;
}) {
  const threads = useThreadShells();
  const projects = useProjects();
  const canEdit = useCanEditGoals(environmentId);
  const mutation = useGoalMutation(environmentId);
  const handleNewThread = useNewThreadHandler();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [history, setHistory] = useState(false);
  const [showSettled, setShowSettled] = useState(false);
  const status = initiative.status ?? "active";
  const scope = useGoalRequestScope();
  useLinkedThreadFamilies(goalLinkedThreads(projection, initiative), threads, scope.live);
  const goals = initiativeGoals(projection, environmentId, initiative, threads, scope);
  const rows = initiativeThreadRows(projection, initiative, threads);
  const all = [...rows.active, ...rows.settled];
  const { requests: questions, incomplete } = initiativeRequests(
    projection,
    environmentId,
    initiative,
    threads,
    scope,
  );
  const openRequest = useOpenGoalRequest();
  const related = relatedInitiatives(projection, initiative);
  const chips = initiativeProjects(
    initiative,
    all.map((row) => row.shell),
  ).flatMap((ref) => {
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === ref.environmentId && candidate.id === ref.projectId,
    );
    return project ? [project] : [];
  });
  const lead = all.find((row) => row.lead);
  const newThread = () =>
    void handleNewThread(initiative.homeProject, { groupSource: { groupId: initiative.id } });
  const shown = showSettled ? all : rows.active;

  const Header = panel ? "header" : WorkspacePageHeader;
  return (
    <>
      <Header
        {...(panel ? {} : { electron: isElectron })}
        className={
          panel ? "flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-2" : "gap-1.5"
        }
      >
        {!panel && <InitiativeBack thread={returnTo} />}
        {!panel && (
          <>
            <FlagIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <Tooltip>
              <TooltipTrigger render={<h1 className="min-w-0 truncate text-sm font-semibold" />}>
                {initiative.name}
              </TooltipTrigger>
              <TooltipPopup side="bottom">{initiative.name}</TooltipPopup>
            </Tooltip>
          </>
        )}
        {(!canEdit || status === "done") && (
          <Badge variant="outline" size="sm">
            {initiativeStatuses.find(({ value }) => value === status)?.label ?? "Dropped"}
          </Badge>
        )}
        {canEdit &&
          (status === "done" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={mutation.pending}
              onClick={() =>
                void mutation.change({
                  type: "group.set-status",
                  groupId: initiative.id,
                  status: "active",
                })
              }
            >
              Reopen initiative
            </Button>
          ) : (
            <div className="w-fit shrink-0">
              <Select<string>
                items={initiativeStatuses}
                value={status}
                disabled={mutation.pending}
                onValueChange={(value) => {
                  if (value === "active" || value === "paused" || value === "done")
                    void mutation.change({
                      type: "group.set-status",
                      groupId: initiative.id,
                      status: value,
                    });
                }}
              >
                <SelectTrigger
                  size="xs"
                  variant={panel ? "ghost" : "default"}
                  aria-label="Initiative status"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {initiativeStatuses.map(({ value, label }) => (
                    <SelectItem value={value} key={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ))}
        <ul
          aria-label="Projects"
          className={cn(
            "min-w-0 items-center gap-1 overflow-hidden",
            panel ? "flex" : "hidden md:flex",
          )}
        >
          {chips.map((project) => (
            <li key={`${project.environmentId}:${project.id}`} className="min-w-0 max-w-40">
              <Tooltip>
                <TooltipTrigger
                  render={<Badge variant="outline" size="sm" className="max-w-full" />}
                >
                  <span className="truncate">{project.title}</span>
                </TooltipTrigger>
                <TooltipPopup side="bottom">{project.title}</TooltipPopup>
              </Tooltip>
            </li>
          ))}
        </ul>
        <span className="flex-1" />
        <Button size="xs" variant="outline" onClick={newThread}>
          <PlusIcon />
          New thread
        </Button>
        {canEdit && (
          <Menu>
            <MenuTrigger
              render={
                <Button size="icon-xs" variant="ghost-muted" aria-label="Initiative actions" />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => setEditing(true)}>Edit initiative</MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </Header>
      {mutation.error && (
        <p role="alert" className="px-4 py-1 text-sm text-destructive-foreground">
          {mutation.error}
        </p>
      )}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-auto scrollbar-gutter-both",
          !panel && "@container/initiative",
        )}
      >
        <div className="mx-auto max-w-[600px] @3xl/initiative:max-w-6xl">
          <InitiativeCloseBanner
            environmentId={environmentId}
            initiative={initiative}
            goals={goals.map(({ goal }) => goal)}
          />
        </div>
        <div className="mx-auto flex max-w-[600px] flex-col pb-6 @3xl/initiative:max-w-6xl @3xl/initiative:flex-row @3xl/initiative:items-start">
          <div className="contents @3xl/initiative:flex @3xl/initiative:min-w-0 @3xl/initiative:flex-[1.55] @3xl/initiative:flex-col @3xl/initiative:border-r @3xl/initiative:border-border">
            <InitiativeObjective {...{ environmentId, initiative, canEdit }} />
            <Block
              title="Threads"
              count={rows.active.length}
              className="order-3"
              action={
                rows.settled.length > 0 && (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    aria-expanded={showSettled}
                    onClick={() => setShowSettled(!showSettled)}
                  >
                    {showSettled ? "Hide settled" : `Show ${rows.settled.length} settled`}
                  </Button>
                )
              }
            >
              {all.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-3 py-4 text-center text-sm text-muted-foreground">
                  <p>
                    {initiative.leadThread
                      ? "No threads yet. Start one here, or add an existing thread from its header."
                      : "No threads yet. The first thread you start here becomes the lead."}
                  </p>
                  <Button size="xs" variant="outline" onClick={newThread}>
                    <PlusIcon />
                    New thread
                  </Button>
                </div>
              ) : shown.length === 0 ? (
                <p className="text-sm text-muted-foreground">Every thread here has settled.</p>
              ) : (
                <ul>
                  {shown.map((row) => (
                    <InitiativeThreadItem key={row.member.id} row={row} />
                  ))}
                </ul>
              )}
            </Block>
            {(canEdit || goals.length > 0) && (
              <Block
                title="Goals"
                count={goals.length}
                className="order-4"
                action={
                  canEdit && (
                    <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
                      Add goal
                    </Button>
                  )
                }
              >
                <GoalList
                  environmentId={environmentId}
                  initiative={initiative}
                  threads={threads}
                  rows={goals}
                  allRows={goals}
                  onAdd={undefined}
                />
              </Block>
            )}
            <section
              aria-label="Initiative history"
              className="order-8 px-4 py-3 @3xl/initiative:order-none"
            >
              <Button
                size="xs"
                variant="ghost-muted"
                aria-expanded={history}
                onClick={() => setHistory(!history)}
              >
                History
              </Button>
              {history && (
                <GoalHistory
                  environmentId={environmentId}
                  initiativeId={initiative.id}
                  threads={threads}
                />
              )}
            </section>
          </div>
          <div className="contents @3xl/initiative:flex @3xl/initiative:min-w-0 @3xl/initiative:flex-1 @3xl/initiative:flex-col">
            <Block title="Lead" className="order-5">
              {lead ? (
                <ThreadOpenLink
                  thread={lead.member.thread}
                  className="flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-2 text-sm hover:bg-accent/50"
                >
                  <ThreadStatusDot row={lead} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {lead.shell?.title ?? "Open lead thread"}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      <ThreadStatusText row={lead} />
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
                </ThreadOpenLink>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {canEdit ? "No lead thread. Choose one in Edit initiative." : "No lead thread."}
                </p>
              )}
            </Block>
            <Block
              title="Needs you"
              count={incomplete ? `${questions.length}+` : questions.length}
              className="order-2"
            >
              {incomplete && (
                <p className="text-xs text-muted-foreground">
                  Some threads here can't be checked, so this may be incomplete.
                </p>
              )}
              {questions.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {incomplete
                    ? "No tagged question found in the threads that can be checked."
                    : "No question tagged with this initiative or its goals waits on you."}
                </p>
              ) : (
                <ul>
                  {questions.map((question) => (
                    <li key={question.id} className="border-t border-border first:border-t-0">
                      <button
                        type="button"
                        className="flex w-full gap-2 py-1.5 text-left text-sm hover:bg-accent/40"
                        onClick={() => openRequest(question)}
                      >
                        <MessageCircleQuestionIcon
                          aria-hidden
                          className={cn(
                            "mt-0.5 size-3.5 shrink-0",
                            question.blocking ? "text-warning-foreground" : "text-muted-foreground",
                          )}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words">{`${question.ref} ${question.title}`}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {question.threadTitle}
                            {question.since && (
                              <>
                                {" · "}
                                <RelativeTime timestamp={question.since} />
                              </>
                            )}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
            <InitiativeTrackerLinks {...{ environmentId, initiative }} />
            {related.length > 0 && (
              <Block title="Related" className="order-7">
                <ul className="space-y-1 text-sm">
                  {related.map(({ group, shared }) => (
                    <li key={group.id} className="flex items-center gap-2">
                      <FlagIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <button
                        type="button"
                        onClick={() => openInitiative(environmentId, group.id)}
                        className="min-w-0 flex-1 truncate text-left hover:underline"
                      >
                        {group.name}
                      </button>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        shares {shared} {shared === 1 ? "thread" : "threads"}
                      </span>
                    </li>
                  ))}
                </ul>
              </Block>
            )}
          </div>
        </div>
      </div>
      {editing && canEdit && (
        <InitiativeEditor
          {...{ environmentId, initiative }}
          candidates={all.flatMap(({ member, shell }) =>
            member.relation === "member" &&
            shell &&
            shell.environmentId === environmentId &&
            shell.lineage.parentThreadId === null &&
            !shell.lineage.sideChat &&
            !shell.delegatedFrom
              ? [shell]
              : [],
          )}
          onClose={() => setEditing(false)}
        />
      )}
      {(adding || add) && canEdit && (
        <GoalEditor
          environmentId={environmentId}
          initiative={initiative}
          onClose={() => {
            setAdding(false);
            if (add) onCloseAdd?.();
          }}
        />
      )}
    </>
  );
}

function InitiativeObjective({
  environmentId,
  initiative,
  canEdit,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  canEdit: boolean;
}) {
  const mutation = useGoalMutation(environmentId);
  // Null while not editing; an empty objective stays open so a new initiative asks for one.
  const [draft, setDraft] = useState<string | null>(null);
  // Escape blurs before the cleared draft renders, so the blur must know not to save.
  const discarding = useRef(false);
  const empty = initiative.notes.trim() === "";
  const editing = canEdit && (draft !== null || empty);
  const save = async () => {
    if (draft === null) return;
    if (draft === initiative.notes) setDraft(null);
    else if (
      await mutation.change({ type: "group.set-notes", groupId: initiative.id, notes: draft })
    )
      setDraft(null);
  };
  return (
    <Block
      title="Objective"
      className="order-1"
      action={
        initiative.notesEditedAt &&
        !empty && (
          <Tooltip>
            <TooltipTrigger render={<span className="text-xs font-normal text-muted-foreground" />}>
              edited <RelativeTime timestamp={initiative.notesEditedAt} />
            </TooltipTrigger>
            <TooltipPopup side="top">
              {new Date(initiative.notesEditedAt).toLocaleString()}
            </TooltipPopup>
          </Tooltip>
        )
      }
    >
      {editing ? (
        <>
          <Textarea
            aria-label="Objective"
            maxLength={2000}
            autoFocus={draft !== null && !empty}
            placeholder="What should be true when this is done? Agents read this first."
            value={draft ?? initiative.notes}
            disabled={mutation.pending}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (discarding.current) discarding.current = false;
              else void save();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                discarding.current = true;
                setDraft(null);
                event.currentTarget.blur();
              } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
          />
          {mutation.error && (
            <p role="alert" className="mt-1 text-xs text-destructive-foreground">
              {mutation.error}
            </p>
          )}
        </>
      ) : canEdit ? (
        <button
          type="button"
          aria-label="Edit objective"
          className="-mx-2 block w-[calc(100%+1rem)] whitespace-pre-wrap break-words rounded-md border border-transparent px-2 py-1.5 text-left text-sm hover:border-border hover:bg-card"
          onClick={() => setDraft(initiative.notes)}
        >
          {initiative.notes}
        </button>
      ) : (
        <p className="whitespace-pre-wrap break-words text-sm">
          {empty ? (
            <span className="text-muted-foreground">No objective yet.</span>
          ) : (
            initiative.notes
          )}
        </p>
      )}
    </Block>
  );
}

function ThreadStatusDot({ row }: { row: InitiativeThreadRow<EnvironmentThreadShell> }) {
  const pill = row.shell ? resolveThreadStatusPill({ thread: row.shell }) : null;
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        pill?.dotClass ?? "bg-muted-foreground/50",
        pill?.pulse && "motion-safe:animate-status-pulse",
      )}
    />
  );
}

function ThreadStatusText({ row }: { row: InitiativeThreadRow<EnvironmentThreadShell> }) {
  const pill = row.shell ? resolveThreadStatusPill({ thread: row.shell }) : null;
  const settled =
    !row.shell || row.shell.archivedAt !== null || row.shell.settledOverride === "settled";
  return (
    <>
      {pill?.label ?? (settled ? "Settled" : "Idle")}
      {row.activity && (
        <>
          {" · "}
          <RelativeTime timestamp={row.activity} />
        </>
      )}
    </>
  );
}

function InitiativeThreadItem({ row }: { row: InitiativeThreadRow<EnvironmentThreadShell> }) {
  return (
    <li className="flex items-center gap-2 border-t border-border py-1.5 text-sm first:border-t-0">
      <ThreadStatusDot row={row} />
      <span className="min-w-0 flex-1 truncate">
        <ThreadLink thread={row.member.thread} title={row.shell?.title ?? "Open thread"} />
      </span>
      {row.lead && (
        <Badge variant="outline" size="sm">
          lead
        </Badge>
      )}
      {row.member.relation === "watches" && (
        <Badge variant="outline" size="sm">
          watching
        </Badge>
      )}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        <ThreadStatusText row={row} />
      </span>
    </li>
  );
}

function InitiativeEditor({
  environmentId,
  initiative,
  candidates,
  onClose,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  candidates: readonly EnvironmentThreadShell[];
  onClose: () => void;
}) {
  const mutation = useGoalMutation(environmentId);
  const [initial] = useState(initiative);
  const [name, setName] = useState(initial.name);
  const [lead, setLead] = useState<ThreadId | null>(initial.leadThread?.threadId ?? null);
  const leadId = useId();
  const leadItems = [
    { value: "", label: "No lead" },
    ...candidates.map((thread) => ({ value: thread.id, label: thread.title })),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            const groupId = initiative.id;
            const commands: GroupCommand[] = [];
            if (name.trim() !== initial.name)
              commands.push({ type: "group.rename", groupId, name: name.trim() });
            if (lead !== (initial.leadThread?.threadId ?? null))
              commands.push({ type: "group.set-lead", groupId, threadId: lead });
            if (commands.length === 0 || (await mutation.change(...commands))) onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit initiative</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <label className="grid gap-1.5 text-sm">
              Name
              <Input
                required
                maxLength={512}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={leadId}>Lead thread</label>
              <Select<string>
                items={leadItems}
                value={lead ?? ""}
                onValueChange={(value) =>
                  setLead(candidates.find((thread) => thread.id === value)?.id ?? null)
                }
              >
                <SelectTrigger id={leadId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {leadItems.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {mutation.error && <p role="alert">{mutation.error}</p>}
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || !mutation.allowed || mutation.pending}>
              Save initiative
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
