import { cn, randomUUID } from "../../lib/utils";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, CircleCheckIcon, ClockIcon, MoreHorizontalIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import {
  GroupId,
  type EnvironmentId,
  type Group,
  type GroupTrackerLink,
  type ScopedThreadRef,
} from "@weave/contracts";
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
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../ui/dialog";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { ThreadSymbol } from "../ThreadTitle";
import {
  goalCheckedAt,
  goalReason,
  goalStale,
  goalStatusLabel,
  goalTouchedAt,
  subgoalFinishOffer,
  subgoalProgress,
  subgoalSummary,
  type goalStatus,
  type InitiativeGoalRow,
  type ReasonStatus,
} from "./goals";
import { citeGoalInComposer, useGoalCiteTarget } from "./goalCitation";
import { GoalRequestList, GoalRequestSummary } from "./GoalRequestList";
import { useGoalMutation } from "./state";
import { GoalReasonDialog, GoalStatusReason } from "./GoalStatusReason";

export function ThreadLink({ thread, title }: { thread: ScopedThreadRef; title: string }) {
  return (
    <Link
      className="inline-flex min-w-0 max-w-full items-center gap-1 break-words align-bottom hover:underline"
      to="/$environmentId/$threadId"
      params={thread}
    >
      <ThreadSymbol thread={thread} />
      <span className="min-w-0">{title}</span>
    </Link>
  );
}

export function TrackerLink({ link }: { link: GroupTrackerLink }) {
  return link.url && /^https?:\/\//i.test(link.url) ? (
    <a className="underline" href={link.url} target="_blank" rel="noopener noreferrer">
      {link.key}
    </a>
  ) : (
    <span>{link.key}</span>
  );
}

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
        <DialogTitle>{goal ? "Edit goal" : parentGoal ? "Add subgoal" : "Add goal"}</DialogTitle>
        {!goal && parentGoal && (
          <p className="break-words text-sm text-muted-foreground">Under {parentGoal.name}</p>
        )}
        <form
          className="space-y-3"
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
          <DialogFooter>
            <Button type="submit" disabled={!mutation.allowed || mutation.pending || !name.trim()}>
              {goal ? "Save" : parentGoal ? "Add subgoal" : "Add goal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const GOAL_DOT: Partial<Record<ReturnType<typeof goalStatus>["kind"], string>> = {
  "on you": "bg-warning",
  // Hollow: marked, but nothing linked waits.
  marked: "border border-warning",
  failed: "bg-error",
  working: "bg-info",
  active: "bg-info",
  "all finished": "bg-success",
  unknown: "bg-muted-foreground/40",
};

/**
 * Thread activity in the dot's colour; a paused or blocked goal draws it hollow. A tagged question
 * stays solid, since it waits on the user whatever the goal's own status.
 */
function activityDot(status: ReturnType<typeof goalStatus>, halted: boolean) {
  const fill = GOAL_DOT[status.kind] ?? "bg-muted-foreground/60";
  return halted && status.kind !== "on you" ? fill.replace("bg-", "border border-") : fill;
}

/**
 * What the threads are doing, named apart from a recorded pause or block. Tagged questions can
 * come from any thread, so they keep their own label.
 */
function activityLabel(status: ReturnType<typeof goalStatus>, halted: boolean) {
  const label = derivedStatusLabel(status);
  return halted && status.kind !== "on you" ? `Threads: ${label}` : label;
}

const STATUS_BADGE: Record<string, "warning" | "info" | "success"> = {
  needs_you: "warning",
  active: "info",
  done: "success",
};

export function GoalStatusBadge({
  status,
  children,
}: {
  status: string | null;
  children: ReactNode;
}) {
  return (
    <Badge size="sm" variant={(status !== null && STATUS_BADGE[status]) || "outline"}>
      {children}
    </Badge>
  );
}

function derivedStatusLabel(status: ReturnType<typeof goalStatus>) {
  switch (status.kind) {
    case "working":
      return `Waiting on ${status.count} ${status.count === 1 ? "agent" : "agents"}`;
    case "on you":
      return `${status.count} ${status.count === 1 ? "question" : "questions"} on you`;
    case "marked":
      return "marked needs you, no question tagged";
    default:
      return status.kind;
  }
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

/** Inline start padding for a row at this depth, on top of the row's own base padding. */
function goalIndent(depth: number, baseRem = 0) {
  return { paddingInlineStart: `${baseRem + Math.min(depth, MAX_INDENT_DEPTH) * INDENT_REM}rem` };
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
  previousOrder,
  nextOrder,
  line,
  context = false,
}: {
  row: InitiativeGoalRow;
  initiative: Group;
  environmentId: EnvironmentId;
  threads: readonly EnvironmentThreadShell[];
  previousOrder: number | undefined;
  nextOrder: number | undefined;
  /** Renders one line that opens the goal's details in place. */
  line?: { expanded: boolean; onToggle: () => void };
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
                  Add subgoal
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
              {[
                { label: "Move up", order: previousOrder },
                { label: "Move down", order: nextOrder },
              ].map(({ label, order }) => (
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
  const notes = goal.notes && <p className="whitespace-pre-wrap break-words">{goal.notes}</p>;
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
  const requestList = (
    <GoalRequestList
      {...{ goal, status, requests, doubts }}
      onClearMark={
        mutation.allowed && !mutation.pending
          ? () => void mutation.change({ type: "group.set-status", groupId, status: null })
          : undefined
      }
    />
  );
  const details = (
    <>
      {(updatedAt || confirmed || stale) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <Tooltip>
            <TooltipTrigger
              render={
                <p
                  className={
                    stale ? "text-xs text-warning-foreground" : "text-xs text-muted-foreground"
                  }
                />
              }
            >
              {stale && <ClockIcon aria-label="Stale goal" className="mr-1 inline size-3" />}
              {updatedAt && (
                <>
                  Updated <RelativeTime timestamp={updatedAt} />
                  {confirmed && " · "}
                </>
              )}
              {confirmed ? (
                <>
                  {updatedAt ? "confirmed" : "Confirmed"} <RelativeTime timestamp={confirmed.at} />{" "}
                  by{" "}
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
            <TooltipPopup>{`${new Date(goalCheckedAt(goal)).toLocaleString()}${stale ? " · Not confirmed for 24 hours while the initiative had activity." : ""}`}</TooltipPopup>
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
      )}
      <TrackerLinks links={goal.trackerLinks} />
      {links.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {links.map(({ link, shell }) => (
            <li
              key={link.id}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border px-2 text-xs"
            >
              <ThreadLink
                thread={link.thread}
                title={`${link.relation === "watches" ? "Watching · " : ""}${shell?.title ?? "Thread"}`}
              />
              {shell && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="text-muted-foreground">
                        {shell.runtime?.status ?? "idle"} ·{" "}
                        <RelativeTime timestamp={shell.updatedAt} />
                      </span>
                    }
                  />
                  <TooltipPopup>{new Date(shell.updatedAt).toLocaleString()}</TooltipPopup>
                </Tooltip>
              )}
              {mutation.allowed && (
                <Button
                  size="micro"
                  variant="ghost-muted"
                  disabled={mutation.pending}
                  aria-label={`Unlink ${shell?.title ?? "thread"}`}
                  onClick={() =>
                    void mutation.change({
                      type: "membership.remove",
                      groupId,
                      threadId: link.thread.threadId,
                    })
                  }
                >
                  ×
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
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
  if (line) {
    const touchedAt = goalTouchedAt(goal);
    return (
      <li className="relative list-none text-sm" style={goalIndent(row.depth)}>
        <GoalGuides depth={row.depth} />
        {/* Not a button, so the name can be selected; a click ending a selection leaves the row. */}
        <div
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("button")) return;
            if (window.getSelection()?.isCollapsed === false) return;
            line.onToggle();
          }}
          className={cn(
            "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg ps-2.5 pe-1 hover:bg-accent/60",
            context && "opacity-60",
          )}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    activityDot(status, halted !== null),
                  )}
                />
              }
            />
            <TooltipPopup>
              {halted ? activityLabel(status, true) : `Status: ${derivedStatusLabel(status)}`}
            </TooltipPopup>
          </Tooltip>
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span
              className={cn(
                "min-w-0 truncate font-medium select-text",
                summarized && "max-w-[60%] shrink-0",
                closed ? "text-muted-foreground" : "text-foreground/85",
              )}
            >
              {goal.name}
            </span>
            {/* Dragging across the name stops at the name, not the summary after it. */}
            <span className="contents select-none">
              <GoalRequestSummary {...{ status, requests, doubts }} />
            </span>
          </span>
          <SubgoalProgress subgoals={row.subgoals} />
          {statusLabel &&
            recordedStatus !== "needs_you" &&
            (halted ? (
              <Tooltip>
                <TooltipTrigger render={<span className="max-w-[40%] shrink-0 truncate" />}>
                  <GoalStatusBadge status={recordedStatus}>{statusLabel}</GoalStatusBadge>
                  <span className="sr-only">{`: ${halted.reason}`}</span>
                </TooltipTrigger>
                <TooltipPopup className="max-w-80 break-words">{halted.reason}</TooltipPopup>
              </Tooltip>
            ) : (
              <GoalStatusBadge status={recordedStatus}>{statusLabel}</GoalStatusBadge>
            ))}
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className={cn(
                    "flex min-w-12 shrink-0 items-center justify-end gap-0.5 text-2xs tabular-nums",
                    stale ? "text-warning-foreground" : "text-muted-foreground",
                  )}
                />
              }
            >
              {stale && <ClockIcon aria-label="Stale goal" className="size-3 shrink-0" />}
              <RelativeTime timestamp={touchedAt} />
            </TooltipTrigger>
            <TooltipPopup>{`Notes updated or confirmed ${new Date(touchedAt).toLocaleString()}`}</TooltipPopup>
          </Tooltip>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-expanded={line.expanded}
            aria-label={`${goal.name}, ${context ? "finished, shown for its open subgoals" : derivedStatusLabel(status)}${halted ? `, ${halted.status}: ${halted.reason}` : ""}`}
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
        {line.expanded && (
          <div className="space-y-1.5 pb-2 pe-2.5 ps-6.5">
            {reason}
            {requestList}
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 text-xs text-muted-foreground">
                {notes || <p>No notes yet.</p>}
              </div>
              {menu}
            </div>
            {details}
          </div>
        )}
      </li>
    );
  }
  return (
    <article
      className="relative space-y-1 border-b border-border px-3 py-2 text-sm"
      style={goalIndent(row.depth, 0.75)}
    >
      <GoalGuides depth={row.depth} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="break-words font-medium">{goal.name}</h3>
        <div className="flex items-center gap-2">
          <SubgoalProgress subgoals={row.subgoals} />
          {halted && <GoalStatusBadge status={halted.status}>{halted.status}</GoalStatusBadge>}
          <span
            className={
              status.kind === "on you" ? "text-warning-foreground" : "text-muted-foreground"
            }
          >
            {activityLabel(status, halted !== null)}
          </span>
          {menu}
        </div>
      </div>
      {reason}
      {requestList}
      {notes}
      <SubgoalFinishOffer environmentId={environmentId} row={row} />
      {details}
    </article>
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
        <DialogTitle>Link a thread</DialogTitle>
        <form
          className="space-y-3"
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
