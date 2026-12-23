import { useAtomValue } from "@effect/atom-react";
import {
  goalBrief,
  goalWorkStatus,
  goalWorkStatusText,
  type GoalBrief,
} from "@weave/client-runtime/goal-brief";
import { WORK_STATUS, type WorkStatus } from "@weave/client-runtime/work-status";
import { goalCappedFlagThreads, goalFlags } from "@weave/client-runtime/state/thread-flags";
import { GroupDocuments } from "./GroupDocuments";
import { cn, randomUUID } from "../../lib/utils";
import { ChevronDownIcon, CircleCheckIcon, ClockIcon, MoreHorizontalIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { GroupId, type EnvironmentId, type Group, type GroupTrackerLink } from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { goalContextRecord } from "@weave/shared/composerContextReferences";
import { useState, type ReactNode } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { RelativeTime } from "../RelativeTime";
import { Alert, AlertAction, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import {
  goalCheckedAt,
  goalReason,
  goalStale,
  goalStatusLabel,
  goalNow,
  subgoalFinishOffer,
  subgoalProgress,
  subgoalSummary,
  type GoalNowKind,
  type InitiativeGoalRow,
  type ReasonStatus,
} from "@weave/client-runtime/goals";
import { citeGoalInComposer, useGoalCiteTarget } from "./goalCitation";
import { GoalFlagList } from "../flags/GoalFlagList";
import { goalFlagIndexAtom } from "../flags/threadFlags-web-state";
import { GoalAnswers } from "./GoalAnswers";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import { GoalMore, GoalTimeline, type GoalMoreSection } from "./GoalMore";
import { GoalDoubtList, GoalRequestSummary } from "./GoalRequestList";
import { GoalAssignments, LiveElapsed, ThreadLink } from "./GoalAssignments";
import { GoalDecisions } from "./GoalDecisions";
import { GoalCompletion } from "./GoalCompletion";
import { GoalHistory } from "./GoalHistory";
import { useArchivedGoalThreads, useGoalMutation, useLiveShellEnvironments } from "./state";
import { GoalReasonDialog, GoalStatusReason } from "./GoalStatusReason";

import { TrackerLink } from "./TrackerLink";

function TrackerLinks({ links }: { links: readonly GroupTrackerLink[] }) {
  return (
    links.length > 0 && (
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {links.map((link) => (
          <li key={link.id}>
            <TrackerLink link={link} />
          </li>
        ))}
      </ul>
    )
  );
}

export function GoalEditor({
  environmentId,
  initiative,
  goal,
  parentGoal,
  onClose,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  goal?: Group;
  /** Creates the new goal as a subgoal of this goal. */
  parentGoal?: Group;
  onClose: () => void;
}) {
  const mutation = useGoalMutation(environmentId);
  const [name, setName] = useState(goal?.name ?? "");
  const [notes, setNotes] = useState(goal?.notes ?? "");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{goal ? "Edit goal" : parentGoal ? "Add part" : "Add goal"}</DialogTitle>
          {!goal && parentGoal && (
            <p className="break-words text-sm text-muted-foreground">Under {parentGoal.name}</p>
          )}
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!name.trim()) return;
            const groupId = goal?.id ?? GroupId.make(randomUUID());
            const saved = await mutation.change(
              goal
                ? { type: "group.rename", groupId, name: name.trim() }
                : {
                    type: "group.create",
                    groupId,
                    kind: "goal",
                    parentId: parentGoal?.id ?? initiative.id,
                    name: name.trim(),
                  },
              ...(notes !== (goal?.notes ?? "")
                ? [{ type: "group.set-notes" as const, groupId, notes }]
                : []),
            );
            if (saved) onClose();
          }}
        >
          <DialogPanel>
            <div className="space-y-3">
              <label className="block text-sm">
                Name
                <Input
                  required
                  maxLength={512}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="block text-sm">
                Summary
                <Textarea
                  maxLength={2000}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
              </label>
              {mutation.error && <p role="alert">{mutation.error}</p>}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" disabled={!mutation.allowed || mutation.pending || !name.trim()}>
              {goal ? "Save" : parentGoal ? "Add part" : "Add goal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const NOW_TONE: Partial<Record<GoalNowKind, string>> = {
  working: workStatusTextClass("working"),
  "needs you": workStatusTextClass("needs you"),
};

/**
 * Recorded statuses the line never badges: no status and `active` say nothing beyond the line, and
 * the request summary speaks `needs_you`. Others are badged unless the now line already says them.
 */
const UNBADGED_STATUSES: ReadonlySet<string | null> = new Set([null, "active", "needs_you"]);

const BADGE_TONE = {
  warning: "warning",
  error: "error",
  info: "info",
  success: "success",
  quiet: "outline",
} as const;

export function GoalStatusBadge({ status, children }: { status: WorkStatus; children: ReactNode }) {
  return (
    <Badge size="sm" variant={BADGE_TONE[WORK_STATUS[status].tone]}>
      {children}
    </Badge>
  );
}

/** Deeper subgoals keep this indent so names stay readable in a narrow strip. */
const MAX_INDENT_DEPTH = 4;
const INDENT_REM = 0.875;

function GoalGuides({ depth }: { depth: number }) {
  return Array.from({ length: Math.min(depth, MAX_INDENT_DEPTH) }, (_, level) => (
    <span
      key={level}
      aria-hidden
      className="pointer-events-none absolute inset-y-1 border-s border-border"
      style={{ insetInlineStart: `${0.875 + level * INDENT_REM}rem` }}
    />
  ));
}

/** Inline start padding for a row at this depth. */
function goalIndent(depth: number) {
  return { paddingInlineStart: `${Math.min(depth, MAX_INDENT_DEPTH) * INDENT_REM}rem` };
}

function SubgoalProgress({ subgoals }: { subgoals: InitiativeGoalRow["subgoals"] }) {
  if (subgoals.length === 0) return null;
  const progress = subgoalProgress(subgoals);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
            {progress.label}
          </span>
        }
      />
      <TooltipPopup>{progress.detail}</TooltipPopup>
    </Tooltip>
  );
}

const DismissedOffer = Schema.NullOr(Schema.String);

/** Asks before finishing a goal whose subgoals are all settled; finishing never happens on its own. */
function SubgoalFinishOffer({
  environmentId,
  row,
}: {
  environmentId: EnvironmentId;
  row: InitiativeGoalRow;
}) {
  const mutation = useGoalMutation(environmentId);
  const [dismissed, setDismissed] = useLocalStorage<string | null, string | null>(
    `weave:subgoal-offer-dismissed:${environmentId}:${row.goal.id}`,
    null,
    DismissedOffer,
  );
  const offer = mutation.allowed ? subgoalFinishOffer(row, dismissed) : null;
  if (!offer) return null;
  return (
    <Alert variant="success" role="status">
      <CircleCheckIcon />
      <AlertTitle className="break-words">
        {subgoalSummary(offer)} Finish {row.goal.name} too?
      </AlertTitle>
      <AlertAction className="flex-wrap">
        <Button
          size="xs"
          disabled={mutation.pending}
          onClick={() =>
            void mutation.change({
              type: "group.set-status",
              groupId: row.goal.id,
              status: "done",
            })
          }
        >
          Finish goal
        </Button>
        <Button size="xs" variant="ghost" onClick={() => setDismissed(offer.signature)}>
          Not yet
        </Button>
      </AlertAction>
    </Alert>
  );
}

export function GoalRow({
  row,
  initiative,
  environmentId,
  threads,
  move,
  line,
  heading,
  context = false,
}: {
  row: InitiativeGoalRow;
  initiative: Group;
  environmentId: EnvironmentId;
  threads: readonly EnvironmentThreadShell[];
  /** Recorded orders of the neighbours, offered only where rows show in recorded order. */
  move?: { previousOrder: number | undefined; nextOrder: number | undefined };
  /** Renders one line that opens the goal's details in place. */
  line?: { expanded: boolean; onToggle: () => void; attribution?: ReactNode };
  /** Without a line, the goal has a panel of its own under this heading. */
  heading?: ReactNode;
  /** A finished goal shown dimmed only because an open subgoal sits beneath it. */
  context?: boolean;
}) {
  const { goal, links, activityAt, status, requests, unavailable, unreadable } = row;
  const doubts = { environmentId, unreadable, unavailable, links };
  // The summary after the name speaks the status itself for these, so it is not said twice.
  const summarized = requests.length > 0 || status.kind === "marked";
  const now = minuteTickMs(useNowMinute());
  const mutation = useGoalMutation(environmentId);
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const [reasonFor, setReasonFor] = useState<ReasonStatus | null>(null);
  const { copyToClipboard } = useCopyToClipboard({
    target: "goal name",
    onCopy: () => toastManager.add({ type: "success", title: "Copied goal name" }),
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: "Could not copy goal name",
        description: error.message,
      }),
  });
  const citeTarget = useGoalCiteTarget(environmentId);
  const [addingSubgoal, setAddingSubgoal] = useState(false);
  const groupId = goal.id;
  const halted = goalReason(goal);
  const closed = status.kind === "done" || status.kind === "dropped";
  const stale = goalStale(goal, activityAt, now);
  const confirmed = goal.confirmed;
  const confirmedBy = confirmed?.by.kind === "thread" ? confirmed.by : null;
  const confirmer = threads.find(
    (thread) =>
      thread.environmentId === confirmedBy?.environmentId && thread.id === confirmedBy.threadId,
  );
  const updatedAt =
    goal.notesEditedAt !== null && goal.notesEditedAt !== confirmed?.at ? goal.notesEditedAt : null;
  const recordedStatus: string | null = goal.status;
  const statusLabel = goalStatusLabel(recordedStatus);
  const menu = (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`Actions for ${goal.name}`}
            title="Goal actions"
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel className="max-w-64 break-words">{goal.name}</MenuGroupLabel>
          <MenuItem onClick={() => copyToClipboard(goal.name)}>Copy name</MenuItem>
          <MenuItem
            disabled={"unavailable" in citeTarget}
            onClick={() => {
              if ("unavailable" in citeTarget) return;
              citeGoalInComposer(
                citeTarget.threadRef,
                citeTarget.draft,
                goalContextRecord({
                  environmentId,
                  groupId,
                  name: goal.name,
                  initiative: { groupId: initiative.id, name: initiative.name },
                }),
              );
            }}
          >
            <span className="flex flex-col">
              Cite in chat
              {"unavailable" in citeTarget && (
                <>
                  {" "}
                  <span className="text-xs text-muted-foreground">{citeTarget.unavailable}</span>
                </>
              )}
            </span>
          </MenuItem>
          {mutation.allowed && (
            <>
              <MenuItem disabled={mutation.pending} onClick={() => setEditing(true)}>
                Edit
              </MenuItem>
              {!closed && (
                <MenuItem disabled={mutation.pending} onClick={() => setAddingSubgoal(true)}>
                  Add part
                </MenuItem>
              )}
              <MenuItem disabled={mutation.pending} onClick={() => setLinking(true)}>
                Link thread
              </MenuItem>
              <MenuItem
                disabled={mutation.pending}
                onClick={() =>
                  void mutation.change({
                    type: "group.set-status",
                    groupId,
                    status: closed ? null : "done",
                  })
                }
              >
                {closed ? "Reopen" : "Mark done"}
              </MenuItem>
              {!closed && halted && (
                <MenuItem
                  disabled={mutation.pending}
                  onClick={() =>
                    void mutation.change({ type: "group.set-status", groupId, status: "active" })
                  }
                >
                  Resume
                </MenuItem>
              )}
              {!closed && halted?.status !== "paused" && (
                <MenuItem disabled={mutation.pending} onClick={() => setReasonFor("paused")}>
                  Pause…
                </MenuItem>
              )}
              {!closed && halted?.status !== "blocked" && (
                <MenuItem disabled={mutation.pending} onClick={() => setReasonFor("blocked")}>
                  Mark blocked…
                </MenuItem>
              )}
              {!closed && (
                <MenuItem
                  disabled={mutation.pending}
                  onClick={() =>
                    void mutation.change({
                      type: "group.set-status",
                      groupId,
                      status: "dropped",
                    })
                  }
                >
                  Drop
                </MenuItem>
              )}
              {(move
                ? [
                    { label: "Move up", order: move.previousOrder },
                    { label: "Move down", order: move.nextOrder },
                  ]
                : []
              ).map(({ label, order }) => (
                <MenuItem
                  key={label}
                  disabled={mutation.pending || order === undefined}
                  onClick={() => {
                    if (order !== undefined)
                      void mutation.change({
                        type: "group.move",
                        groupId,
                        parentId: goal.parentId ?? initiative.id,
                        order,
                      });
                  }}
                >
                  {label}
                </MenuItem>
              ))}
            </>
          )}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
  const reason = (
    <GoalStatusReason
      goal={goal}
      actions={
        mutation.allowed
          ? {
              pending: mutation.pending,
              onEdit: setReasonFor,
              onResume: () =>
                void mutation.change({ type: "group.set-status", groupId, status: "active" }),
            }
          : null
      }
    />
  );
  const confirmation = (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <Tooltip>
        <TooltipTrigger render={<p className="text-xs text-muted-foreground" />}>
          {stale && <ClockIcon aria-label="Stale goal" className="mr-1 inline size-3" />}
          {updatedAt && (
            <>
              Updated <RelativeTime timestamp={updatedAt} />
              {confirmed && " · "}
            </>
          )}
          {confirmed ? (
            <>
              {updatedAt ? "confirmed" : "Confirmed"} <RelativeTime timestamp={confirmed.at} /> by{" "}
              {confirmedBy ? (
                <ThreadLink
                  thread={{
                    environmentId: confirmedBy.environmentId,
                    threadId: confirmedBy.threadId,
                  }}
                  title={confirmer?.title ?? "an agent thread"}
                />
              ) : (
                "you"
              )}
            </>
          ) : (
            !updatedAt && (
              <>
                Never confirmed · added <RelativeTime timestamp={goal.createdAt} />
              </>
            )
          )}
        </TooltipTrigger>
        <TooltipPopup>{`${new Date(goalCheckedAt(goal)).toLocaleString()}${stale ? " · Not confirmed for 24 hours while the arc had activity." : ""}`}</TooltipPopup>
      </Tooltip>
      {stale && mutation.allowed && (
        <Button
          size="xs"
          variant="ghost"
          disabled={mutation.pending}
          onClick={() => void mutation.change({ type: "group.confirm", groupId })}
        >
          Confirm
        </Button>
      )}
    </div>
  );
  const details = (
    <>
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {editing && (
        <GoalEditor
          environmentId={environmentId}
          initiative={initiative}
          goal={goal}
          onClose={() => setEditing(false)}
        />
      )}
      {reasonFor && (
        <GoalReasonDialog
          environmentId={environmentId}
          goal={goal}
          status={reasonFor}
          onClose={() => setReasonFor(null)}
        />
      )}
      {addingSubgoal && (
        <GoalEditor
          environmentId={environmentId}
          initiative={initiative}
          parentGoal={goal}
          onClose={() => setAddingSubgoal(false)}
        />
      )}
      {linking && (
        <LinkThreadDialog
          environmentId={environmentId}
          groupId={groupId}
          threads={threads.filter(
            (thread) =>
              thread.environmentId === environmentId &&
              thread.archivedAt === null &&
              !links.some(({ link }) => link.thread.threadId === thread.id),
          )}
          onClose={() => setLinking(false)}
        />
      )}
    </>
  );
  const live = useLiveShellEnvironments();
  // Only an opened goal works out its answers; a closed row reads none of this.
  const isOpen = !line || line.expanded;
  const archived = useArchivedGoalThreads(isOpen ? row : null);
  const brief = isOpen ? goalBrief(row, { now, threads, live, archived }) : null;
  const opened = brief && (
    <OpenedGoal
      everyAsk={!line}
      {...{ row, brief, initiative, environmentId, threads, mutation, menu, confirmation, reason }}
    >
      {details}
    </OpenedGoal>
  );
  const current = goalNow(row);
  const workStatus = brief?.status ?? goalWorkStatus(row, { threads, live });
  const workStatusText = goalWorkStatusText(row, workStatus);
  if (line) {
    const depth = line.attribution ? 0 : row.depth;
    const hideSummary = summarized && (current.kind === "note" || current.kind === "idle");
    return (
      <li className="relative list-none text-sm" style={goalIndent(depth)}>
        <GoalGuides depth={depth} />
        {/* Not a button, so the name can be selected; a click ending a selection leaves the row. */}
        <div
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("button")) return;
            if (window.getSelection()?.isCollapsed === false) return;
            line.onToggle();
          }}
          className={cn(
            "flex min-h-8 w-full cursor-pointer items-start gap-2.5 rounded-lg ps-2.5 pe-1 hover:bg-accent/60",
            context && "opacity-60",
          )}
        >
          <span className="mt-2.25 flex shrink-0">
            <WorkStatusMark status={workStatus} text={workStatusText} />
          </span>
          <span className="flex min-h-8 min-w-0 flex-1 flex-wrap content-center items-baseline gap-x-2 gap-y-0.5 py-1">
            <span
              className={cn(
                "max-w-full shrink-0 wrap-anywhere font-medium select-text",
                closed ? "text-muted-foreground" : "text-foreground/85",
              )}
            >
              {goal.name}
            </span>
            {/* Dragging across the name stops at the name, not the summary after it. */}
            <span className="contents select-none">
              {/* An opened goal answers in full below, so its summary would only repeat it. */}
              {!line.expanded && (
                <>
                  <GoalRequestSummary {...{ status, requests, doubts }} />
                  {!hideSummary && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span
                            className={cn(
                              "min-w-0 truncate text-xs",
                              NOW_TONE[current.kind] ?? "text-muted-foreground",
                            )}
                          />
                        }
                      >
                        {current.text}
                      </TooltipTrigger>
                      <TooltipPopup className="max-w-80 break-words">
                        {current.kind === "note" ? goal.notes : current.text}
                      </TooltipPopup>
                    </Tooltip>
                  )}
                  <SubgoalProgress subgoals={row.subgoals} />
                  {statusLabel &&
                    !UNBADGED_STATUSES.has(recordedStatus) &&
                    current.kind !== recordedStatus && (
                      <Tooltip>
                        <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
                          <GoalStatusBadge status={workStatus}>{statusLabel}</GoalStatusBadge>
                        </TooltipTrigger>
                        <TooltipPopup className="max-w-80 break-words">
                          {halted ? `${halted.label}: ${halted.reason}` : `Recorded ${statusLabel}`}
                        </TooltipPopup>
                      </Tooltip>
                    )}
                  {stale && (
                    <Tooltip>
                      <TooltipTrigger
                        render={<span className="inline-flex shrink-0 text-muted-foreground" />}
                      >
                        <ClockIcon aria-label="Stale goal" className="size-3" />
                      </TooltipTrigger>
                      <TooltipPopup>{`Lead note last checked ${new Date(goalCheckedAt(goal)).toLocaleString()}, not confirmed for 24 hours while the initiative had activity.`}</TooltipPopup>
                    </Tooltip>
                  )}
                  {current.at && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="ms-auto text-2xs tabular-nums text-muted-foreground" />
                        }
                      >
                        {current.live ? (
                          <LiveElapsed
                            environmentId={current.environmentId ?? environmentId}
                            at={current.at}
                          />
                        ) : (
                          <RelativeTime timestamp={current.at} />
                        )}
                      </TooltipTrigger>
                      <TooltipPopup>{`${current.live ? "Started" : "At"} ${new Date(current.at).toLocaleString()}`}</TooltipPopup>
                    </Tooltip>
                  )}
                </>
              )}
              {line.attribution && (
                <span className="basis-full wrap-anywhere text-2xs text-muted-foreground">
                  {line.attribution}
                </span>
              )}
            </span>
          </span>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            className="mt-0.5 sm:mt-1"
            aria-expanded={line.expanded}
            aria-label={`${goal.name}, ${context ? "finished, shown for its open parts" : workStatusText}`}
            onClick={line.onToggle}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("transition-transform", !line.expanded && "-rotate-90")}
            />
          </Button>
        </div>
        <div className="pe-2.5 ps-6.5 empty:hidden">
          <SubgoalFinishOffer environmentId={environmentId} row={row} />
        </div>
        {line.expanded && <div className="space-y-1 pb-2 pe-1.5 ps-8">{opened}</div>}
      </li>
    );
  }
  return (
    <article aria-label={goal.name} className="min-w-0 space-y-5">
      {heading}
      {/* A panel has room for its text a step larger than a row's details. */}
      <div className="space-y-4 ps-6.5 [--text-xs:0.8125rem] [&_dl]:space-y-4">
        <SubgoalFinishOffer environmentId={environmentId} row={row} />
        {opened}
      </div>
    </article>
  );
}

/** An opened goal's answers and everything behind its More, mounted only while it is open. */
function OpenedGoal({
  row,
  brief,
  initiative,
  environmentId,
  threads,
  mutation,
  menu,
  confirmation,
  reason,
  everyAsk,
  children,
}: {
  row: InitiativeGoalRow;
  brief: GoalBrief;
  initiative: Group;
  environmentId: EnvironmentId;
  threads: readonly EnvironmentThreadShell[];
  mutation: ReturnType<typeof useGoalMutation>;
  menu: ReactNode;
  confirmation: ReactNode;
  reason: ReactNode;
  everyAsk: boolean;
  children: ReactNode;
}) {
  const { goal, links, unavailable, unreadable } = row;
  const groupId = goal.id;
  const [moreOpen, setMoreOpen] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const flagIndex = useAtomValue(goalFlagIndexAtom);
  const decisionCount = goal.decisions?.filter((decision) => !decision.withdrawn).length ?? 0;
  const documentCount = goal.documentLinks?.length ?? 0;
  const goalThreadIds = row.assignments.map((assignment) => assignment.link.thread.threadId);
  const flags = goalFlags(flagIndex, environmentId, groupId);
  const hasFlags =
    flags.length > 0 ||
    goalCappedFlagThreads(flagIndex, environmentId, groupId, goalThreadIds).length > 0;
  const more: GoalMoreSection[] = [
    {
      key: "note",
      label: "Note",
      content: (
        <div className="space-y-2">
          {goal.notes ? (
            <p className="max-w-prose whitespace-pre-wrap leading-5 wrap-anywhere select-text">
              {goal.notes}
            </p>
          ) : (
            <p className="text-muted-foreground">No note yet.</p>
          )}
          <TrackerLinks links={goal.trackerLinks} />
          {confirmation}
          {reason}
        </div>
      ),
    },
    ...(hasFlags
      ? [
          {
            key: "flagged",
            label: "Flagged",
            count: flags.length,
            content: <GoalFlagList {...{ environmentId, groupId, goalThreadIds }} />,
          },
        ]
      : []),
    {
      key: "history",
      label: "History",
      content: (
        <div className="space-y-1">
          <GoalTimeline {...{ row, environmentId }} initiativeId={initiative.id} />
          <GoalCompletion
            environmentId={environmentId}
            initiativeId={initiative.id}
            {...{ goal, threads }}
          />
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={showChanges}
            onClick={() => setShowChanges(!showChanges)}
          >
            Every change
          </Button>
          {showChanges && (
            <section aria-label="Every change">
              <GoalHistory
                environmentId={environmentId}
                initiativeId={initiative.id}
                goalId={groupId}
                threads={threads}
              />
            </section>
          )}
        </div>
      ),
    },
    ...(row.assignments.length > 0
      ? [
          {
            key: "threads",
            label: "Threads",
            count: row.assignments.length,
            content: (
              <div className="space-y-2">
                <GoalAssignments
                  assignments={row.assignments}
                  threads={threads}
                  onUnlink={
                    mutation.allowed
                      ? {
                          pending: mutation.pending,
                          unlink: (threadId) =>
                            void mutation.change({ type: "membership.remove", groupId, threadId }),
                        }
                      : null
                  }
                />
                <GoalDoubtList {...{ environmentId, unreadable, unavailable, links }} />
              </div>
            ),
          },
        ]
      : []),
    // Withdrawn decisions stay readable, though the count leaves them out.
    ...((goal.decisions?.length ?? 0) > 0 || mutation.allowed
      ? [
          {
            key: "decisions",
            label: "Decisions",
            count: decisionCount,
            content: <GoalDecisions {...{ goal, environmentId, threads }} />,
          },
        ]
      : []),
    ...(documentCount > 0 || mutation.allowed
      ? [
          {
            key: "documents",
            label: "Documents",
            count: documentCount,
            content: <GroupDocuments environmentId={environmentId} group={goal} />,
          },
        ]
      : []),
  ];
  return (
    <>
      <GoalAnswers
        {...{ row, brief, environmentId, everyAsk }}
        flagged={flags.filter(({ flag }) => flag.state === "open").length}
        onOpenMore={setMoreOpen}
        onClearMark={
          mutation.allowed && !mutation.pending
            ? () => void mutation.change({ type: "group.set-status", groupId, status: null })
            : undefined
        }
      />
      <GoalMore
        goalName={goal.name}
        sections={more}
        open={moreOpen}
        onOpen={setMoreOpen}
        actions={menu}
      />
      {children}
    </>
  );
}

function LinkThreadDialog({
  environmentId,
  groupId,
  threads,
  onClose,
}: {
  environmentId: EnvironmentId;
  groupId: GroupId;
  threads: readonly EnvironmentThreadShell[];
  onClose: () => void;
}) {
  const mutation = useGoalMutation(environmentId);
  const [selected, setSelected] = useState<string | null>(null);
  const [relation, setRelation] = useState<"member" | "watches">("member");
  const thread = threads.find((candidate) => candidate.id === selected);
  const items = threads.map((candidate) => ({ value: candidate.id, label: candidate.title }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Link a thread</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              thread &&
              (await mutation.change({
                type: "membership.add",
                groupId,
                threadId: thread.id,
                relation,
              }))
            )
              onClose();
          }}
        >
          <DialogPanel>
            <div className="space-y-3">
              <Select items={items} value={thread?.id ?? null} onValueChange={setSelected}>
                <SelectTrigger aria-label="Thread">
                  <SelectValue placeholder="Choose a thread" />
                </SelectTrigger>
                <SelectPopup>
                  {items.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Select
                items={[
                  { value: "member", label: "Helping" },
                  { value: "watches", label: "Watching" },
                ]}
                value={relation}
                onValueChange={(value) => setRelation(value === "watches" ? "watches" : "member")}
              >
                <SelectTrigger aria-label="Relationship">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="member">Helping</SelectItem>
                  <SelectItem value="watches">Watching</SelectItem>
                </SelectPopup>
              </Select>
              {mutation.error && <p role="alert">{mutation.error}</p>}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" disabled={!thread || !mutation.allowed || mutation.pending}>
              Link thread
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
