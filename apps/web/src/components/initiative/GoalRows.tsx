import { randomUUID } from "../../lib/utils";
import { Link } from "@tanstack/react-router";
import { ClockIcon, MoreHorizontalIcon } from "lucide-react";
import {
  GroupId,
  type EnvironmentId,
  type Group,
  type GroupTrackerLink,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useState } from "react";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { type initiativeGoals } from "./goals";
import { useGoalMutation } from "./state";

type GoalRowData = ReturnType<typeof initiativeGoals>[number];

export function ThreadLink({ thread, title }: { thread: ScopedThreadRef; title: string }) {
  return (
    <Link className="break-words hover:underline" to="/$environmentId/$threadId" params={thread}>
      {title}
    </Link>
  );
}

export function TrackerLinks({ links }: { links: readonly GroupTrackerLink[] }) {
  return (
    links.length > 0 && (
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {links.map((link) => (
          <li key={link.id}>
            {link.url && /^https?:\/\//i.test(link.url) ? (
              <a className="underline" href={link.url} target="_blank" rel="noopener noreferrer">
                {link.key}
              </a>
            ) : (
              link.key
            )}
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
            <Input required value={name} onChange={(event) => setName(event.target.value)} />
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
  row: GoalRowData;
  initiative: Group;
  environmentId: EnvironmentId;
  threads: readonly EnvironmentThreadShell[];
  previousOrder: number | undefined;
  nextOrder: number | undefined;
}) {
  const { goal, links, stale, status } = row;
  const mutation = useGoalMutation(environmentId);
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const [threadId, setThreadId] = useState<ThreadId | "">("");
  const [relation, setRelation] = useState<"member" | "watches">("member");
  const groupId = goal.id;
  const closed = status.kind === "done" || status.kind === "dropped";
  const summaryTime = goal.notesEditedAt;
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
      {summaryTime && (
        <Tooltip>
          <TooltipTrigger
            render={
              <p
                className={
                  stale ? "text-xs text-warning-foreground" : "text-xs text-muted-foreground"
                }
              >
                {stale && <ClockIcon aria-label="Stale summary" className="mr-1 inline size-3" />}
                Updated <RelativeTime timestamp={summaryTime} />
              </p>
            }
          />
          <TooltipPopup>{`${new Date(summaryTime).toLocaleString()}${stale ? " · A helping thread changed since this summary." : ""}`}</TooltipPopup>
        </Tooltip>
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
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setLinking(false);
          }}
        >
          <DialogContent>
            <DialogTitle>Link a thread</DialogTitle>
            <form
              className="space-y-3"
              onSubmit={async (event) => {
                event.preventDefault();
                if (
                  threadId &&
                  (await mutation.change({ type: "membership.add", groupId, threadId, relation }))
                )
                  setLinking(false);
              }}
            >
              <label className="block text-sm">
                Thread
                <select
                  className="block max-w-full"
                  required
                  value={threadId}
                  onChange={(event) => setThreadId(event.target.value as ThreadId)}
                >
                  <option value="">Choose a thread</option>
                  {threads
                    .filter(
                      (thread) =>
                        thread.environmentId === environmentId &&
                        thread.archivedAt === null &&
                        !links.some(({ link }) => link.thread.threadId === thread.id),
                    )
                    .map((thread) => (
                      <option key={thread.id} value={thread.id}>
                        {thread.title}
                      </option>
                    ))}
                </select>
              </label>
              <label className="block text-sm">
                Relationship
                <select
                  className="block"
                  value={relation}
                  onChange={(event) =>
                    setRelation(event.target.value === "watches" ? "watches" : "member")
                  }
                >
                  <option value="member">Helping</option>
                  <option value="watches">Watching</option>
                </select>
              </label>
              {mutation.error && <p role="alert">{mutation.error}</p>}
              <DialogFooter>
                <Button type="submit" disabled={!threadId || !mutation.allowed || mutation.pending}>
                  Link thread
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </article>
  );
}
