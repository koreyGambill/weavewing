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
import { GoalEvidence } from "./GoalEvidence";
import { GoalDecisionRecord } from "./GoalDecisions";
import { ThreadLink } from "./GoalAssignments";
import { findGoalCompletion } from "./goalCompletion.logic";
import { recordingTurnTarget } from "./goalHistory.logic";
import { RecordingTurnLink } from "./RecordingTurnLink";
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
  const [pages, setPages] = useState<
    readonly { beforeSequence?: number | undefined; beforeCompletion?: number | undefined }[]
  >([{}]);
  const { beforeSequence, beforeCompletion } = pages.at(-1)!;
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
  const page = query.error || query.isPending ? null : query.data;
  const entries = page?.entries ?? [];
  const next = page?.nextBeforeSequence ?? null;
  const completion = findGoalCompletion(entries, initiativeId, goal, beforeCompletion);
  const older = completion && findGoalCompletion(entries, initiativeId, goal, completion.sequence);
  const cursor = older ? beforeSequence : next;
  const canGoBack = pages.length > 1;
  const search = !older && next !== null;
  return (
    <>
      {(canGoBack || cursor !== null || beforeSequence !== undefined) && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            aria-label="Newer completion"
            aria-disabled={!canGoBack}
            onClick={() => {
              if (canGoBack) setPages(pages.slice(0, -1));
            }}
          >
            Newer
          </Button>
          <Button
            size="xs"
            variant="outline"
            aria-label={search ? "Search older history" : "Earlier completion"}
            aria-disabled={cursor === null}
            onClick={() => {
              if (cursor === null) return;
              const prior = completion ? pages : pages.slice(0, -1);
              setPages([
                ...prior,
                {
                  beforeSequence: cursor,
                  beforeCompletion: completion?.sequence ?? beforeCompletion,
                },
              ]);
            }}
          >
            {search ? "Search older history" : "Earlier"}
          </Button>
        </div>
      )}
      {query.error ? (
        <div role="alert">
          Could not load completion history.{" "}
          <Button size="xs" variant="ghost" onClick={query.refresh}>
            Retry
          </Button>
        </div>
      ) : !page ? (
        <p role="status">Loading completion history…</p>
      ) : completion ? (
        <RecordedCompletion
          key={completion.sequence}
          {...completion}
          environmentId={environmentId}
          threads={threads}
          earlier={beforeCompletion !== undefined}
          matchesLeadNote={completion.notes === goal.notes}
        />
      ) : (
        <p role="status">
          {next !== null
            ? "No completion found on this page."
            : beforeCompletion !== undefined
              ? "No earlier completion was found."
              : goal.notes.trim()
                ? "Only the current lead note is available. No completion was found in goal history."
                : "No completion was found in goal history."}
        </p>
      )}
    </>
  );
}

function RecordedCompletion({
  actor,
  recordingTurn,
  goal,
  environmentId,
  occurredAt,
  sequence,
  earlier,
  matchesLeadNote,
  decisions,
  tickets,
  notes,
  threads,
}: NonNullable<ReturnType<typeof findGoalCompletion>> &
  Pick<Props, "threads" | "environmentId"> & { earlier: boolean; matchesLeadNote: boolean }) {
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
  const timestamp = (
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
  );
  const title =
    actor.kind === "thread"
      ? threads.find(
          (thread) => thread.environmentId === actor.environmentId && thread.id === actor.threadId,
        )?.title
      : undefined;
  const turn = recordingTurnTarget({ actor, recordingTurn }, threads);
  return (
    <>
      {earlier && <p className="font-medium">Earlier report · {timestamp}</p>}
      {notes.trim() ? (
        <>
          {matchesLeadNote ? (
            <p>The lead note above is the reported outcome.</p>
          ) : (
            <>
              {!earlier && <p className="font-medium">Reported outcome</p>}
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
            {turn && (
              <>
                <span aria-hidden>·</span>
                <RecordingTurnLink {...turn} />
              </>
            )}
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
          {!earlier && (
            <>
              <span aria-hidden>·</span>
              {timestamp}
            </>
          )}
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
      <GoalEvidence
        environmentId={environmentId}
        initiativeId={goal.initiativeId}
        evidenceFor={{ goalId: goal.groupId, completionSequence: sequence }}
        threads={threads}
      />
    </>
  );
}
