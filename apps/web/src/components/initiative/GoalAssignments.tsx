import { ExactTime } from "../ExactTime";
import {
  systemActorLabel,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useState } from "react";
import { toServerClock } from "@weave/client-runtime/clock";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { useProject } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { RelativeTime } from "../RelativeTime";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { ThreadSymbol } from "../ThreadTitle";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  assignmentIsLive,
  assignmentSections,
  assignmentStateLabel,
} from "@weave/client-runtime/goal-runtime";
import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import { assignmentWorkStatus } from "@weave/client-runtime/work-status";

export function ThreadLink({ thread, title }: { thread: ScopedThreadRef; title: string }) {
  return (
    <ThreadOpenLink
      className="inline-flex min-w-0 max-w-full items-center gap-1 break-words align-bottom hover:underline"
      thread={thread}
    >
      <ThreadSymbol thread={thread} />
      <span className="min-w-0">{title}</span>
    </ThreadOpenLink>
  );
}

type Assignment = InitiativeGoalRow["assignments"][number];

/**
 * How long a live run has gone, on its environment's clock. It ticks on its own each second so only
 * this label re-renders, never the list around it.
 */
export function LiveElapsed({ environmentId, at }: { environmentId: EnvironmentId; at: string }) {
  return <>{formatElapsedDurationLabel(at, toServerClock(environmentId, useNowSecond()))}</>;
}

/** Past attempts shown before the rest fold away. */
const RECENT_LIMIT = 3;

function AssignmentRow({
  assignment: { link, relation, shell, state, at },
  threads,
  machine,
  onUnlink,
}: {
  assignment: Assignment;
  threads: readonly EnvironmentThreadShell[];
  machine: string | null;
  onUnlink: GoalAssignmentsProps["onUnlink"];
}) {
  const title = shell?.title ?? "Thread";
  const live = assignmentIsLive(state);
  const role = relation === "watches" ? "watching" : (shell?.delegateRole ?? null);
  const provider = shell ? (shell.runtime?.providerName ?? shell.providerInstanceId) : null;
  const model = shell?.modelSelection.model;
  const project = useProject(
    shell ? { environmentId: shell.environmentId, projectId: shell.projectId } : null,
  );
  const where = [
    machine,
    project?.title,
    shell?.branch,
    provider && (model ? `${provider} · ${model}` : provider),
  ]
    .filter(Boolean)
    .join(" · ");
  const adder = link.addedBy.kind === "thread" ? link.addedBy : null;
  const adderTitle = adder
    ? (threads.find(
        (thread) => thread.environmentId === adder.environmentId && thread.id === adder.threadId,
      )?.title ?? "an agent thread")
    : null;
  return (
    <li className="min-w-0 text-xs">
      <div className="flex h-6 min-w-0 items-center gap-1.5">
        <WorkStatusMark status={assignmentWorkStatus(state)} size="xs" decorative />
        <ThreadOpenLink
          className="flex min-w-0 flex-1 items-center gap-1 hover:underline"
          thread={link.thread}
        >
          <ThreadSymbol thread={link.thread} />
          <span className="min-w-0 truncate">{title}</span>
        </ThreadOpenLink>
        {role && <span className="shrink-0 text-2xs text-muted-foreground">{role}</span>}
        <span
          className={cn(
            "shrink-0 text-2xs tabular-nums",
            workStatusTextClass(assignmentWorkStatus(state)),
          )}
        >
          {assignmentStateLabel(state)}
          {at && (
            <>
              {" · "}
              <Tooltip>
                <TooltipTrigger render={<span />}>
                  {live ? (
                    <LiveElapsed environmentId={link.thread.environmentId} at={at} />
                  ) : (
                    <RelativeTime timestamp={at} />
                  )}
                </TooltipTrigger>
                <TooltipPopup>
                  {live ? "Started" : "At"} <ExactTime at={at} />
                </TooltipPopup>
              </Tooltip>
            </>
          )}
        </span>
        {onUnlink && (
          <Button
            size="micro"
            variant="ghost-muted"
            disabled={onUnlink.pending}
            aria-label={`Unlink ${title}`}
            onClick={() => onUnlink.unlink(link.thread.threadId)}
          >
            ×
          </Button>
        )}
      </div>
      <p className="flex min-w-0 flex-wrap gap-x-2 ps-4.5 text-2xs text-muted-foreground">
        {where && <span className="min-w-0 break-words">{where}</span>}
        <span className="inline-flex min-w-0 items-baseline gap-1">
          added by{" "}
          {adder ? (
            <ThreadLink
              thread={{ environmentId: adder.environmentId, threadId: adder.threadId }}
              title={adderTitle!}
            />
          ) : link.addedBy.kind === "system" ? (
            systemActorLabel(link.addedBy, "Weavewing")
          ) : (
            "you"
          )}
        </span>
      </p>
    </li>
  );
}

type GoalAssignmentsProps = {
  assignments: readonly Assignment[];
  threads: readonly EnvironmentThreadShell[];
  onUnlink: { pending: boolean; unlink: (threadId: ThreadId) => void } | null;
};

/**
 * A goal's linked sessions with where each runs and who linked it: live ones first, then the newest few past runs, then
 * those whose state cannot be read now, with older past runs folded away but keeping their
 * controls. States come from each thread's live runtime only.
 */
export function GoalAssignments({ assignments, threads, onUnlink }: GoalAssignmentsProps) {
  const [showOlder, setShowOlder] = useState(false);
  const { environments } = useEnvironments();
  if (assignments.length === 0) return null;
  // With one environment every thread runs on the same machine, so naming it adds nothing.
  const machineOf = (environmentId: string) =>
    environments.length > 1
      ? (environments.find((environment) => environment.environmentId === environmentId)?.label ??
        null)
      : null;
  const older = new Set(assignmentSections(assignments).past.slice(RECENT_LIMIT));
  const rows = (list: readonly Assignment[]) => (
    <ul className="m-0 p-0">
      {list.map((assignment) => (
        <AssignmentRow
          key={assignment.link.id}
          assignment={assignment}
          threads={threads}
          machine={machineOf(assignment.link.thread.environmentId)}
          onUnlink={onUnlink}
        />
      ))}
    </ul>
  );
  return (
    <section aria-label="Goal threads" className="space-y-0.5">
      {rows(assignments.filter((assignment) => !older.has(assignment)))}
      {older.size > 0 && (
        <>
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={showOlder}
            onClick={() => setShowOlder(!showOlder)}
          >
            {showOlder ? "Hide older" : `${older.size} older`}
          </Button>
          {showOlder && rows([...older])}
        </>
      )}
    </section>
  );
}
