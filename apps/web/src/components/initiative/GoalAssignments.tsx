import type { ScopedThreadRef, ThreadId } from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { useProject } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { RelativeTime } from "../RelativeTime";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { ThreadSymbol } from "../ThreadTitle";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { assignmentIsLive, assignmentSections, type AssignmentState } from "./goalRuntime";
import type { InitiativeGoalRow } from "./goals";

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

/** Past attempts shown before the rest fold away. */
const RECENT_LIMIT = 3;

function stateLabel(state: AssignmentState) {
  if (assignmentIsLive(state) || state === "idle") return state;
  return state === "unknown" ? "state unknown" : `last run ${state}`;
}

function AssignmentMarker({ state }: { state: AssignmentState }) {
  if (state === "running")
    return (
      <span className="inline-flex shrink-0 text-info">
        <Spinner size="xs" aria-label="Running" />
      </span>
    );
  const fill =
    state === "unknown"
      ? "border border-dashed border-muted-foreground"
      : state === "needs approval" || state === "needs input"
        ? "bg-warning"
        : assignmentIsLive(state)
          ? "border border-info"
          : "bg-muted-foreground/50";
  return <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", fill)} />;
}

function AssignmentTile({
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
  const started = at === shell?.runtime?.activityStartedAt || at === shell?.latestRun?.startedAt;
  const provider = shell ? (shell.runtime?.providerName ?? shell.providerInstanceId) : null;
  const model = shell?.modelSelection.model;
  const project = useProject(
    shell ? { environmentId: shell.environmentId, projectId: shell.projectId } : null,
  );
  const where = [machine, project?.title, shell?.branch].filter(Boolean).join(" · ");
  const adder = link.addedBy.kind === "thread" ? link.addedBy : null;
  const adderTitle = adder
    ? (threads.find(
        (thread) => thread.environmentId === adder.environmentId && thread.id === adder.threadId,
      )?.title ?? "an agent thread")
    : null;
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border px-2 py-1 text-xs">
      <div className="flex min-w-0 items-center gap-1.5">
        <AssignmentMarker state={state} />
        <span className="min-w-0 flex-1 truncate">
          <ThreadLink thread={link.thread} title={title} />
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
      <p className="flex flex-wrap gap-x-2 text-2xs text-muted-foreground">
        <span>{relation === "watches" ? "Watching" : "Helping"}</span>
        <span className={cn(state === "running" && "text-info-foreground")}>
          {stateLabel(state)}
          {at && (
            <>
              {state === "running" ? (started ? " · started " : " · updated ") : " "}
              <Tooltip>
                <TooltipTrigger render={<span />}>
                  <RelativeTime timestamp={at} />
                </TooltipTrigger>
                <TooltipPopup>{new Date(at).toLocaleString()}</TooltipPopup>
              </Tooltip>
            </>
          )}
        </span>
        {provider && <span>{model ? `${provider} · ${model}` : provider}</span>}
      </p>
      <p className="flex min-w-0 flex-wrap gap-x-2 text-2xs text-muted-foreground">
        {where && (
          <Tooltip>
            <TooltipTrigger render={<span className="min-w-0 truncate" />}>{where}</TooltipTrigger>
            <TooltipPopup>{where}</TooltipPopup>
          </Tooltip>
        )}
        <span className="inline-flex min-w-0 items-baseline gap-1">
          added by{" "}
          {adder ? (
            <ThreadLink
              thread={{ environmentId: adder.environmentId, threadId: adder.threadId }}
              title={adderTitle!}
            />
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
 * A goal's linked threads: live work first, then those whose state cannot be read now, then the
 * newest few past attempts, with older ones folded away but keeping their controls. States come
 * from each thread's live runtime only.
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
  const { live, unknown, past } = assignmentSections(assignments);
  const recent = past.slice(0, RECENT_LIMIT);
  const older = past.slice(RECENT_LIMIT);
  const tiles = (list: readonly Assignment[]) => (
    <ul className="grid gap-1 @lg:grid-cols-2">
      {list.map((assignment) => (
        <AssignmentTile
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
    <div className="space-y-1">
      <section aria-label="Current work" className="space-y-0.5">
        <p className="text-2xs font-medium text-muted-foreground">Now</p>
        {live.length > 0 ? (
          tiles(live)
        ) : (
          <p className="text-xs text-muted-foreground">
            {unknown.length > 0
              ? "No linked thread is known to be running now."
              : "No linked thread is running now."}
          </p>
        )}
      </section>
      {unknown.length > 0 && (
        <section aria-label="State unknown" className="space-y-0.5">
          <p className="text-2xs font-medium text-muted-foreground">State unknown</p>
          {tiles(unknown)}
        </section>
      )}
      {recent.length > 0 && (
        <section aria-label="Past attempts" className="space-y-0.5">
          <p className="text-2xs font-medium text-muted-foreground">Recent</p>
          {tiles(recent)}
          {older.length > 0 && (
            <>
              <Button
                size="xs"
                variant="ghost"
                aria-expanded={showOlder}
                onClick={() => setShowOlder(!showOlder)}
              >
                {showOlder ? "Hide older" : `${older.length} older`}
              </Button>
              {showOlder && tiles(older)}
            </>
          )}
        </section>
      )}
    </div>
  );
}
