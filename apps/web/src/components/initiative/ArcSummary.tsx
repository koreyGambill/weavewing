import { ExactTime } from "../ExactTime";
import { useAtomValue } from "@effect/atom-react";
import type { GoalAsk } from "@weave/client-runtime/goal-brief";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import { goalCappedFlagThreads, goalFlags } from "@weave/client-runtime/state/thread-flags";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { threadWorkStatus, WORK_STATUS } from "@weave/client-runtime/work-status";
import type { EnvironmentId, Group, GroupId } from "@weave/contracts";
import {
  CheckIcon,
  DotIcon,
  FileTextIcon,
  FlagIcon,
  MoreHorizontalIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { GoalFlagList } from "../flags/GoalFlagList";
import { goalFlagIndexAtom } from "../flags/threadFlags-web-state";
import { RelativeTime } from "../RelativeTime";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { SidebarArcMark } from "../sidebar/SidebarHeadingMarks";
import { useOpenGoals } from "../sidebar/useOpenGoals";
import { knownGroupsAtom } from "../../state/groups";
import { useThreadActivity } from "../../state/threadStandings";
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
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import { latestArcChanges, type ArcChange } from "./arcChanges.logic";
import { Clip } from "./ArcList";
import { ArcNews } from "./ArcNews";
import { arcView, arcWaiting } from "./arcView.logic";
import { confirmCloseArc } from "./closeArc";
import {
  arcProgress,
  initiativeProjects,
  initiativeThreadRows,
  relatedInitiatives,
  type InitiativeThreadRow,
} from "./arcPage.logic";
import { AskButton, AskGlance, AskText, GoalAge } from "./GoalAnswers";
import { ThreadLink } from "./GoalAssignments";
import { GoalDecisionRecord } from "./GoalDecisions";
import { GoalHistory } from "./GoalHistory";
import { GoalMore } from "./GoalMore";
import { GoalEditor } from "./GoalRows";
import { GroupDocuments } from "./GroupDocuments";
import type { InitiativeSection } from "./initiativeBrowser.logic";
import { InitiativeCloseBanner } from "./InitiativeCloseBanner";
import { InitiativeTrackerLinks } from "./InitiativeTrackerLinks";
import { groupTimeline, useCanEditGoals, useGoalMutation, useLiveShellEnvironments } from "./state";

const CHANGE_LIMIT = 3;

/** An arc as a whole: its aim, how far it is, what happened last and, behind More, the rest. */
export function ArcSummary({
  section,
  threads,
  scope,
  addsGoal,
  onAdded,
  onArc,
  onGoal,
}: {
  section: InitiativeSection;
  threads: readonly EnvironmentThreadShell[];
  scope: GoalRequestScope;
  /** Opens with the form that adds a goal. */
  addsGoal: boolean;
  onAdded: () => void;
  onArc: (environmentId: EnvironmentId, groupId: GroupId) => void;
  onGoal: (goalId: string, report?: number) => void;
}) {
  const { environmentId, initiative, projection, rows: goals } = section;
  const canEdit = useCanEditGoals(environmentId);
  const [adding, setAdding] = useState(false);
  const [moreOpen, setMoreOpen] = useState<string | null>(null);
  const [pointed, setPointed] = useState(false);
  const canRead = useAtomValue(groupTimeline.permissionAtom(environmentId));
  const flagIndex = useAtomValue(goalFlagIndexAtom);
  const progress = arcProgress(goals);
  const working = new Set(
    goals.flatMap(({ assignments }) =>
      assignments
        .filter(({ relation, state }) => relation === "member" && state === "running")
        .map(({ link }) => link.thread.threadId),
    ),
  ).size;
  const { active, settled } = initiativeThreadRows(
    projection,
    new Set([initiative.id, ...goals.map(({ goal }) => goal.id)]),
    threads,
  );
  const related = relatedInitiatives(projection, initiative);
  const goalThreadIds = [
    ...new Set(
      [
        ...active.concat(settled).map(({ member }) => member.thread),
        ...(initiative.leadThread ? [initiative.leadThread] : []),
      ]
        .filter((thread) => thread.environmentId === environmentId)
        .map(({ threadId }) => threadId),
    ),
  ];
  const flags = goalFlags(flagIndex, environmentId, initiative.id);
  const hasFlags =
    flags.length > 0 ||
    goalCappedFlagThreads(flagIndex, environmentId, initiative.id, goalThreadIds).length > 0;
  const decisions = [initiative, ...goals.map(({ goal }) => goal)]
    .flatMap((group) =>
      (group.decisions ?? [])
        .filter(({ withdrawn }) => !withdrawn)
        .map((record) => ({ group, record })),
    )
    .toSorted((a, b) => Date.parse(b.record.recordedAt) - Date.parse(a.record.recordedAt));
  const offline = section.activity === "Activity offline";
  const view = arcView(section, threads, scope, useAtomValue(knownGroupsAtom));
  const { stop, unsure, unloaded } = view;
  const waiting = arcWaiting(view);
  return (
    <article
      aria-label={initiative.name}
      className="min-w-0 space-y-6"
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
    >
      <header>
        <div className="flex min-w-0 flex-wrap items-start gap-x-2.5 gap-y-1">
          <h2 className="min-w-0 flex-1 text-xl leading-7 font-semibold tracking-tight wrap-anywhere text-sidebar-arc-name">
            {initiative.name}
          </h2>
          <span className="flex h-7 items-center">
            <SidebarArcMark
              goals={progress}
              status={progress.total > 0 ? [progress.text] : []}
              onClick={() => {}}
            />
          </span>
          <ArcControls {...{ environmentId, initiative, canEdit }} />
        </div>
        <div>
          <Objective {...{ environmentId, initiative, canEdit }} />
          <p className="pt-1 text-sm text-muted-foreground">
            <span className="inline-block first-letter:uppercase">{progress.text}</span>
            {working > 0 &&
              ` · ${working === 1 ? "1 thread working" : `${working} threads working`} now`}
          </p>
          {stop && (
            <p className="flex items-center gap-1.5 pt-1 text-sm text-muted-foreground">
              <WorkStatusMark status="paused" decorative />
              {stop.text} · <GoalAge at={stop.at} />
            </p>
          )}
          {offline ? (
            <p className="pt-1 text-sm text-muted-foreground">
              Some of its threads are on a computer that is offline, so what they do and ask now is
              unknown.
            </p>
          ) : (
            (unsure || (unloaded && !section.closed)) && (
              <p className="pt-1 text-sm text-muted-foreground">
                Some threads here can't be checked, so questions may be missing.
              </p>
            )
          )}
          <div className="hidden @min-[44rem]/arcs:block">
            {view.own.map((ask) => (
              <OwnAsk key={ask.id} ask={ask} />
            ))}
          </div>
        </div>
      </header>
      <InitiativeCloseBanner
        environmentId={environmentId}
        initiative={initiative}
        goals={goals.map(({ goal }) => goal)}
      />
      <div className="space-y-4 empty:hidden @min-[44rem]/arcs:hidden">
        <Waiting {...waiting} steady={pointed} onGoal={onGoal} />
      </div>
      {canRead && (
        <ArcNews
          key={`${environmentId}:${initiative.id}`}
          environmentId={environmentId}
          arcId={initiative.id}
          goals={goals}
          blockedAbove={new Set(waiting.blocked.map(({ goal }) => goal.id))}
          onGoal={onGoal}
          quiet={
            <LatestChanges
              environmentId={environmentId}
              groups={[initiative, ...goals.map(({ goal }) => goal)]}
              onGoal={onGoal}
            />
          }
        />
      )}
      <GoalMore
        goalName={initiative.name}
        sections={[
          {
            key: "threads",
            label: "Threads",
            count: active.length,
            content: <ArcThreads {...{ initiative, active, settled }} />,
          },
          ...(hasFlags
            ? [
                {
                  key: "flagged",
                  label: "Flagged",
                  count: flags.length,
                  content: (
                    <GoalFlagList {...{ environmentId, goalThreadIds }} groupId={initiative.id} />
                  ),
                },
              ]
            : []),
          {
            key: "decisions",
            label: "Decisions",
            count: decisions.length,
            content:
              decisions.length === 0 ? (
                <p className="text-muted-foreground">
                  No decisions yet. Record one under a goal's More.
                </p>
              ) : (
                <ul className="space-y-3">
                  {decisions.map(({ group, record }) => (
                    <li key={record.id}>
                      {group !== initiative && (
                        <GroupLink name={group.name} onPress={() => onGoal(group.id)} />
                      )}
                      <GoalDecisionRecord
                        record={record}
                        threads={threads}
                        goal={{ environmentId, goalId: group.id }}
                        relative
                      />
                    </li>
                  ))}
                </ul>
              ),
          },
          ...(canEdit || (initiative.documentLinks?.length ?? 0) > 0
            ? [
                {
                  key: "documents",
                  label: "Documents",
                  count: initiative.documentLinks?.length ?? 0,
                  content: <GroupDocuments environmentId={environmentId} group={initiative} />,
                },
              ]
            : []),
          {
            key: "links",
            label: "Tracker links",
            count: initiative.trackerLinks.length,
            content: <InitiativeTrackerLinks {...{ environmentId, initiative }} />,
          },
          ...(related.length > 0
            ? [
                {
                  key: "related",
                  label: "Related arcs",
                  count: related.length,
                  content: (
                    <ul className="space-y-1">
                      {related.map(({ group, shared }) => (
                        <li key={group.id} className="flex items-center gap-2">
                          <FlagIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                          <GroupLink
                            name={group.name}
                            onPress={() => onArc(environmentId, group.id)}
                          />
                          <span className="shrink-0 text-muted-foreground">
                            shares {shared} {shared === 1 ? "thread" : "threads"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ),
                },
              ]
            : []),
          {
            key: "history",
            label: "History",
            content: (
              <GoalHistory
                environmentId={environmentId}
                initiativeId={initiative.id}
                threads={threads}
              />
            ),
          },
        ]}
        open={moreOpen}
        onOpen={setMoreOpen}
        actions={
          canEdit && (
            <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
              <PlusIcon />
              Add goal
            </Button>
          )
        }
      />
      {(adding || addsGoal) && canEdit && (
        <GoalEditor
          environmentId={environmentId}
          initiative={initiative}
          onClose={() => {
            setAdding(false);
            if (addsGoal) onAdded();
          }}
        />
      )}
    </article>
  );
}

const statuses = [
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "done", label: "Done" },
];

function ArcControls({
  environmentId,
  initiative,
  canEdit,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  canEdit: boolean;
}) {
  const mutation = useGoalMutation(environmentId);
  const [renaming, setRenaming] = useState(false);
  const status = initiative.status ?? "active";
  const setStatus = async (next: "active" | "paused" | "done") => {
    if (next === "done" && !(await confirmCloseArc(environmentId, initiative.id))) return;
    void mutation.change({ type: "group.set-status", groupId: initiative.id, status: next });
  };
  return (
    <div className="flex min-h-7 shrink-0 items-center gap-1 @max-lg/detail:order-last @max-lg/detail:w-full @max-lg/detail:-ms-2">
      {(!canEdit || status === "done") && (
        <Badge variant="outline" size="sm">
          {statuses.find(({ value }) => value === status)?.label ?? "Dropped"}
        </Badge>
      )}
      {canEdit &&
        (status === "done" ? (
          <Button
            size="xs"
            variant="outline"
            disabled={mutation.pending}
            onClick={() => void setStatus("active")}
          >
            Reopen arc
          </Button>
        ) : (
          <Select<string>
            items={statuses}
            value={status}
            disabled={mutation.pending}
            onValueChange={(value) => {
              if (value === "active" || value === "paused" || value === "done")
                void setStatus(value);
            }}
          >
            <SelectTrigger size="xs" variant="ghost" aria-label="Arc status">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {statuses.map(({ value, label }) => (
                <SelectItem value={value} key={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ))}
      {canEdit && (
        <Menu>
          <MenuTrigger
            render={<Button size="icon-xs" variant="ghost-muted" aria-label="Arc actions" />}
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => setRenaming(true)}>Rename arc</MenuItem>
          </MenuPopup>
        </Menu>
      )}
      {mutation.error && (
        <p role="alert" className="text-xs text-destructive-foreground">
          {mutation.error}
        </p>
      )}
      {renaming && canEdit && (
        <ArcNameDialog {...{ environmentId, initiative }} onClose={() => setRenaming(false)} />
      )}
    </div>
  );
}

/** The arc's aim, which agents read first. Someone who may change it chooses it to edit. */
function Objective({
  environmentId,
  initiative,
  canEdit,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  canEdit: boolean;
}) {
  const mutation = useGoalMutation(environmentId);
  // Null while not editing.
  const [draft, setDraft] = useState<string | null>(null);
  // Escape blurs before the cleared draft renders, so the blur must know not to save.
  const discarding = useRef(false);
  const empty = initiative.notes.trim() === "";
  const save = async () => {
    if (draft === null) return;
    if (draft === initiative.notes) setDraft(null);
    else if (
      await mutation.change({ type: "group.set-notes", groupId: initiative.id, notes: draft })
    )
      setDraft(null);
  };
  if (draft !== null && canEdit)
    return (
      <>
        <Textarea
          aria-label="Objective"
          maxLength={2000}
          autoFocus
          placeholder="What should be true when this is done? Agents read this first."
          value={draft}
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
    );
  if (canEdit)
    return (
      <button
        type="button"
        aria-label="Edit objective"
        className="-mx-1 cursor-pointer rounded-sm px-1 text-start text-sm whitespace-pre-wrap text-muted-foreground wrap-anywhere outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => setDraft(initiative.notes)}
      >
        {empty ? "Say what should be true when this is done" : initiative.notes}
      </button>
    );
  return (
    <p className="text-sm whitespace-pre-wrap text-muted-foreground wrap-anywhere">
      {empty ? "No objective yet." : initiative.notes}
    </p>
  );
}

/** A question about the arc as a whole, which no goal shows. */
function OwnAsk({ ask }: { ask: GoalAsk }) {
  return (
    <div className="flex items-start gap-3 pt-3 text-sm">
      <p className="min-w-0 flex-1 wrap-anywhere">
        <AskText ask={ask} amber={false} />
      </p>
      <AskButton ask={ask} />
    </div>
  );
}

const WAITING_LIMIT = 3;

/** While `steady`, rows that are gone keep their place and new ones join at the end. */
function useSteadyRows<T extends { readonly id: string }>(items: readonly T[], steady: boolean) {
  const [held, setHeld] = useState<readonly T[] | null>(null);
  const now = new Map(items.map((item) => [item.id, item]));
  const rows =
    steady && held
      ? [
          ...held.map((item) => now.get(item.id) ?? item),
          ...items.filter(({ id }) => !held.some((item) => item.id === id)),
        ]
      : items;
  if (steady ? rows.length !== held?.length : held !== null) setHeld(steady ? rows : null);
  return rows.map((item) => ({ item, gone: !now.has(item.id) }));
}

/** One kind of thing an arc waits on, under a heading that is there only while there is one. */
function WaitingList<T extends { readonly id: string }>({
  heading,
  status,
  items,
  steady,
  children,
}: {
  heading: string;
  status: "needs you" | "blocked";
  items: readonly T[];
  steady: boolean;
  children: (item: T) => ReactNode;
}) {
  const id = useId();
  const [all, setAll] = useState(false);
  const rows = useSteadyRows(items, steady);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="pb-1 text-sm font-semibold">
        {heading}
      </h3>
      <ul aria-labelledby={id}>
        {(all ? rows : rows.slice(0, WAITING_LIMIT)).map(({ item, gone }) => (
          <li
            key={item.id}
            inert={gone}
            className={cn("flex items-start gap-2.5 py-1.5 text-sm", gone && "opacity-40")}
          >
            <span className="flex h-5 items-center">
              <WorkStatusMark status={status} size="md" decorative />
            </span>
            {children(item)}
          </li>
        ))}
      </ul>
      {rows.length > WAITING_LIMIT && (
        <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      )}
    </section>
  );
}

/** What the list of goals says at a glance, for where that list is not beside the arc. */
function Waiting({
  needsYou,
  blocked,
  steady,
  onGoal,
}: ReturnType<typeof arcWaiting> & { steady: boolean; onGoal: (goalId: string) => void }) {
  return (
    <>
      <WaitingList heading="Needs you" status="needs you" items={needsYou} steady={steady}>
        {({ goal, ask, need }) => (
          <>
            <div className="min-w-0 flex-1 wrap-anywhere">
              {ask ? (
                <AskGlance ask={ask} />
              ) : (
                <p className={cn("font-medium", workStatusTextClass("needs you"))}>
                  {need ?? "Marked as needing you, without saying why"}
                </p>
              )}
              <p className="flex min-w-0 items-baseline gap-1 text-xs leading-5 text-muted-foreground">
                <GoalAge at={ask ? ask.at : (goal?.statusChangedAt ?? null)} />
                {goal && (
                  <>
                    <span aria-hidden>·</span>
                    <button
                      type="button"
                      className="flex min-w-0 cursor-pointer rounded-sm text-start outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() => onGoal(goal.id)}
                    >
                      <Clip text={goal.name} className="truncate" />
                    </button>
                  </>
                )}
              </p>
            </div>
            {ask && <AskButton ask={ask} />}
          </>
        )}
      </WaitingList>
      <WaitingList
        heading="Blocked"
        status="blocked"
        steady={steady}
        items={blocked.map(({ goal, reason }) => ({ id: goal.id, name: goal.name, reason }))}
      >
        {({ id, name, reason }) => (
          <div className="min-w-0 flex-1 wrap-anywhere">
            <GroupLink name={name} onPress={() => onGoal(id)} />
            {reason && <p className="text-muted-foreground">{reason}</p>}
          </div>
        )}
      </WaitingList>
    </>
  );
}

const OTHER_CHANGE = {
  failed: { icon: XIcon, tone: "text-destructive" },
  passed: { icon: CheckIcon, tone: "text-success" },
  note: { icon: FileTextIcon, tone: "text-muted-foreground" },
  plain: { icon: DotIcon, tone: "text-muted-foreground" },
} as const;

function ChangeMark({ kind }: { kind: ArcChange["kind"] }) {
  if (kind === "done" || kind === "blocked" || kind === "paused" || kind === "dropped")
    return <WorkStatusMark status={kind} size="md" decorative />;
  const { icon: Icon, tone } = OTHER_CHANGE[kind];
  return <Icon aria-hidden className={`size-4 ${tone}`} />;
}

function LatestChanges({
  environmentId,
  groups,
  onGoal,
}: {
  environmentId: EnvironmentId;
  /** The arc first, then its goals. */
  groups: readonly [Group, ...Group[]];
  onGoal: (goalId: string) => void;
}) {
  const id = useId();
  const { data: history, error } = useEnvironmentQuery(
    groupTimeline({ environmentId, input: { initiativeId: groups[0].id, limit: 100 } }),
  );
  const changes = latestArcChanges(history?.entries ?? [], groups, CHANGE_LIMIT);
  let content: ReactNode;
  if (changes.length > 0)
    content = (
      <ol aria-labelledby={id}>
        {changes.map(({ id, kind, group, lead, text, at }) => (
          <li key={id} className="flex items-start gap-2.5 py-1.5 text-sm">
            <span className="flex h-5 items-center">
              <ChangeMark kind={kind} />
            </span>
            <div className="min-w-0 flex-1 wrap-anywhere">
              {group.kind === "goal" ? (
                <GroupLink name={group.name} onPress={() => onGoal(group.id)} />
              ) : (
                <span className="font-medium">The whole arc</span>
              )}
              <p className="text-muted-foreground">
                {lead}
                {text ? `: ${text}` : ""}
              </p>
            </div>
            <span className="flex h-5 items-center">
              <GoalAge at={at} />
            </span>
          </li>
        ))}
      </ol>
    );
  else
    content = (
      <p role="status" className="text-sm text-muted-foreground">
        {error !== null
          ? "Could not load the latest changes."
          : history === null
            ? "Loading the latest changes…"
            : "Nothing has happened yet."}
      </p>
    );
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="pb-1 text-sm font-semibold">
        Latest changes
      </h3>
      {content}
    </section>
  );
}

function GroupLink({ name, onPress }: { name: string; onPress: () => void }) {
  return (
    <button
      type="button"
      className="min-w-0 cursor-pointer rounded-sm text-start font-medium wrap-anywhere outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onPress}
    >
      {name}
    </button>
  );
}

type ThreadRow = InitiativeThreadRow<EnvironmentThreadShell>;

function ArcThreads({
  initiative,
  active,
  settled,
}: {
  initiative: Group;
  active: readonly ThreadRow[];
  settled: readonly ThreadRow[];
}) {
  const [showSettled, setShowSettled] = useState(false);
  const projects = useProjects();
  const names = initiativeProjects(
    initiative,
    [...active, ...settled].map(({ shell }) => shell),
  ).flatMap(
    (ref) =>
      projects.find(
        (project) => project.environmentId === ref.environmentId && project.id === ref.projectId,
      )?.title ?? [],
  );
  const shown = showSettled ? [...active, ...settled] : active;
  return (
    <div className="space-y-1">
      {names.length > 0 && (
        <p className="text-muted-foreground wrap-anywhere">In {names.join(", ")}</p>
      )}
      {shown.length === 0 ? (
        <p className="text-muted-foreground">
          {settled.length === 0 ? "No threads yet." : "Every thread here has settled."}
        </p>
      ) : (
        <ul>
          {shown.map((row) => (
            <ThreadItem key={row.member.id} row={row} />
          ))}
        </ul>
      )}
      {settled.length > 0 && (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={showSettled}
          onClick={() => setShowSettled(!showSettled)}
        >
          {showSettled ? "Hide settled" : `Show ${settled.length} settled`}
        </Button>
      )}
    </div>
  );
}

function ThreadItem({ row: { member, shell, activity: activeAt } }: { row: ThreadRow }) {
  const goals = useOpenGoals(shell);
  const activity = useThreadActivity(shell);
  const pill = shell ? resolveThreadStatusPill({ thread: shell, activity }) : null;
  const status = threadWorkStatus({
    needsYou: pill?.status === "needs you",
    activity,
    finished: pill?.status === "new reply",
    goals,
    live: useLiveShellEnvironments().has(member.thread.environmentId),
  });
  const settled = !shell || shell.archivedAt !== null || shell.settledOverride === "settled";
  // A held-up goal says more than what its thread last did.
  const word =
    status === "blocked" || status === "paused"
      ? WORK_STATUS[status].word
      : status === "open"
        ? "State unknown"
        : (pill?.label ?? (settled ? "Settled" : "Idle"));
  return (
    <li className="flex items-center gap-2 py-1 text-sm">
      <WorkStatusMark status={status ?? "open"} text={word} />
      <span className="min-w-0 flex-1 truncate">
        <ThreadLink thread={member.thread} title={shell?.title ?? "Open thread"} />
      </span>
      {member.relation === "watches" && (
        <Badge variant="outline" size="sm">
          watching
        </Badge>
      )}
      <Tooltip>
        <TooltipTrigger
          render={<span className="shrink-0 text-xs tabular-nums text-muted-foreground" />}
        >
          {word}
          {activeAt && (
            <>
              {" · "}
              <RelativeTime timestamp={activeAt} />
            </>
          )}
        </TooltipTrigger>
        <TooltipPopup>{activeAt ? <ExactTime at={activeAt} /> : "Not loaded here"}</TooltipPopup>
      </Tooltip>
    </li>
  );
}

function ArcNameDialog({
  environmentId,
  initiative,
  onClose,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  onClose: () => void;
}) {
  const mutation = useGoalMutation(environmentId);
  const [initial] = useState(initiative.name);
  const [name, setName] = useState(initial);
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
            if (
              name.trim() === initial ||
              (await mutation.change({
                type: "group.rename",
                groupId: initiative.id,
                name: name.trim(),
              }))
            )
              onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename arc</DialogTitle>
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
            {mutation.error && <p role="alert">{mutation.error}</p>}
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || !mutation.allowed || mutation.pending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
