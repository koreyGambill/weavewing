import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId, Group, GroupId } from "@weave/contracts";
import { useState } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentQuery } from "../../state/query";
import { useSideToolPreferences } from "../SideToolFrame";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TrackerLink } from "./TrackerLink";
import { GoalDecisionRecord } from "./GoalDecisions";
import { ThreadLink } from "./GoalAssignments";
import { findGoalCompletion } from "./goalCompletion.logic";
import { groupHistory } from "./state";

type Props = {
  environmentId: EnvironmentId;
  initiativeId: GroupId;
  goal: Group;
  threads: readonly EnvironmentThreadShell[];
};

export function GoalCompletion(props: Props) {
  const { goal } = props;
  const done = goal.status === "done";
  const completedAt = done ? goal.statusChangedAt : undefined;
  const [openedFor, setOpenedFor] = useState<{ completedAt: typeof completedAt } | null>(null);
  const open = openedFor !== null && (!done || openedFor.completedAt === completedAt);
  if (openedFor && !open) setOpenedFor(null);
  if (!done && goal.statusChangedAt === null) return null;

  const label = done ? "Completion report" : "Past completion";
  return (
    <div className="space-y-1">
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={open}
        onClick={() => setOpenedFor(open ? null : { completedAt })}
      >
        {label}
      </Button>
      {open && (
        <section aria-label="Completion report" className="space-y-1 text-xs text-muted-foreground">
          <CompletionHistory
            key={JSON.stringify([props.environmentId, props.initiativeId, goal.id])}
            {...props}
          />
        </section>
      )}
    </div>
  );
}

function CompletionHistory({ environmentId, initiativeId, goal, threads }: Props) {
  const [beforeSequence, setBeforeSequence] = useState<number>();
  const canRead = useAtomValue(groupHistory.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    canRead
      ? groupHistory({
          environmentId,
          input: {
            initiativeId,
            limit: 20,
            ...(beforeSequence === undefined ? {} : { beforeSequence }),
          },
        })
      : null,
  );
  if (!canRead) return <p>History requires read access.</p>;
  if (query.error)
    return (
      <div role="alert">
        Could not load completion history.{" "}
        <Button size="xs" variant="ghost" onClick={query.refresh}>
          Retry
        </Button>
      </div>
    );
  if (query.data === null || query.isPending)
    return <p role="status">Loading completion history…</p>;

  const completion = findGoalCompletion(query.data.entries, initiativeId, goal);
  if (completion)
    return (
      <RecordedCompletion
        {...completion}
        threads={threads}
        matchesLeadNote={completion.notes === goal.notes}
      />
    );
  const next = query.data.nextBeforeSequence;
  return next === null ? (
    <p role="status">
      {goal.notes.trim()
        ? "Only the current lead note is available. No completion was found in goal history."
        : "No completion was found in goal history."}
    </p>
  ) : (
    <div className="flex flex-wrap items-center gap-x-2">
      <p role="status">No completion found on this page.</p>
      <Button size="xs" variant="outline" onClick={() => setBeforeSequence(next)}>
        Search older history
      </Button>
    </div>
  );
}

function RecordedCompletion({
  actor,
  occurredAt,
  sequence,
  matchesLeadNote,
  decisions,
  tickets,
  notes,
  threads,
}: NonNullable<ReturnType<typeof findGoalCompletion>> &
  Pick<Props, "threads"> & { matchesLeadNote: boolean }) {
  const utc = useSideToolPreferences((state) => state.utc);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: "completion report",
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: "Could not copy report",
        description: error.message,
      }),
  });
  const date = new Date(occurredAt);
  const title =
    actor.kind === "thread"
      ? threads.find(
          (thread) => thread.environmentId === actor.environmentId && thread.id === actor.threadId,
        )?.title
      : undefined;
  return (
    <>
      {notes.trim() ? (
        <>
          {matchesLeadNote ? (
            <p>The lead note above is the reported outcome.</p>
          ) : (
            <>
              <p className="font-medium">Reported outcome</p>
              <p className="wrap-anywhere whitespace-pre-wrap text-foreground">{notes}</p>
            </>
          )}
          <Button size="xs" variant="outline" onClick={() => copyToClipboard(notes)}>
            {isCopied ? "Copied" : "Copy report"}
          </Button>
        </>
      ) : (
        <p>No lead note was recorded at completion.</p>
      )}
      {actor.kind === "thread" &&
        (title === undefined ? (
          <p>Source thread unavailable.</p>
        ) : (
          <p className="flex flex-wrap items-baseline gap-x-1">
            <span>Source thread</span>
            <ThreadLink thread={actor} title={title} />
          </p>
        ))}
      <details className="space-y-1">
        <summary className="cursor-pointer">Recorded facts</summary>
        <p className="flex flex-wrap items-baseline gap-x-1">
          <span>
            {actor.kind === "thread"
              ? "Marked Done by the source thread"
              : actor.kind === "system"
                ? "Marked Done by the system"
                : "Marked Done by a user"}
          </span>
          <span aria-hidden>·</span>
          <Tooltip>
            <TooltipTrigger
              render={
                <time dateTime={occurredAt}>
                  {date.toLocaleString(
                    undefined,
                    utc ? { timeZone: "UTC", timeZoneName: "short" } : undefined,
                  )}
                </time>
              }
            />
            <TooltipPopup>{date.toISOString()}</TooltipPopup>
          </Tooltip>
        </p>
        <p>History event {sequence}</p>
        {decisions.length > 0 && (
          <details>
            <summary className="cursor-pointer">
              Decisions at completion ({decisions.length})
            </summary>
            <ul className="divide-y divide-border">
              {decisions.map((record) => (
                <li key={record.id} className="py-2">
                  <GoalDecisionRecord record={record} threads={threads} />
                </li>
              ))}
            </ul>
          </details>
        )}
        {tickets.length > 0 && (
          <>
            <p>Ticket references at completion</p>
            <ul className="flex flex-wrap gap-x-3">
              {tickets.map((ticket) => (
                <li key={ticket.id} className="wrap-anywhere">
                  <TrackerLink link={ticket} />
                </li>
              ))}
            </ul>
          </>
        )}
      </details>
    </>
  );
}
