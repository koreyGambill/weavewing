import { randomUUID } from "../../lib/utils";
import { Link } from "@tanstack/react-router";
import { ClockIcon, MoreHorizontalIcon } from "lucide-react";
import {
  GroupId,
  type EnvironmentId,
  type Group,
  type GroupTrackerLink,
  type ScopedThreadRef,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { useState } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { ThreadSymbol } from "../ThreadTitle";
import { goalCheckedAt, goalStale, type InitiativeGoalRow } from "./goals";
import { useGoalMutation } from "./state";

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
  onClose,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  goal?: Group;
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
        <DialogTitle>{goal ? "Edit goal" : "Add goal"}</DialogTitle>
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
                    parentId: initiative.id,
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
              {goal ? "Save" : "Add goal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GoalRow({
  row,
  initiative,
  environmentId,
  threads,
  previousOrder,
  nextOrder,
}: {
  row: InitiativeGoalRow;
  initiative: Group;
  environmentId: EnvironmentId;
  threads: readonly EnvironmentThreadShell[];
  previousOrder: number | undefined;
  nextOrder: number | undefined;
}) {
  const { goal, links, activityAt, status } = row;
  const now = minuteTickMs(useNowMinute());
  const mutation = useGoalMutation(environmentId);
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const groupId = goal.id;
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
  return (
    <article className="space-y-1 border-b border-border px-3 py-2 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="break-words font-medium">{goal.name}</h3>
        <div className="flex items-center gap-1">
          <span
            className={
              status.kind === "on you" || status.kind === "blocked"
                ? "text-warning-foreground"
                : "text-muted-foreground"
            }
          >
            {status.kind === "working"
              ? `Waiting on ${status.count} ${status.count === 1 ? "agent" : "agents"}`
              : status.kind}
          </span>
          {mutation.allowed && (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Actions for ${goal.name}`}
                    disabled={mutation.pending}
                  />
                }
              >
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => setEditing(true)}>Edit</MenuItem>
                <MenuItem onClick={() => setLinking(true)}>Link thread</MenuItem>
                <MenuItem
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
                {!closed && (
                  <MenuItem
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
                    disabled={order === undefined}
                    onClick={() => {
                      if (order !== undefined)
                        void mutation.change({
                          type: "group.move",
                          groupId,
                          parentId: initiative.id,
                          order,
                        });
                    }}
                  >
                    {label}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
        </div>
      </div>
      {goal.notes && <p className="whitespace-pre-wrap break-words">{goal.notes}</p>}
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
