import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type GoalCheck,
  type Group,
  type GroupId,
  type RunId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { useState } from "react";

import { useSideToolPreferences } from "../../components/SideToolFrame";
import { ThreadLink } from "../../components/initiative/GoalAssignments";
import { RecordingTurnLink } from "../../components/initiative/RecordingTurnLink";
import { recordingTurnTarget } from "../../components/initiative/goalHistory.logic";
import { groupHistory } from "../../components/initiative/state";
import { Button } from "../../components/ui/button";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadInsightsGet } from "../../state/threadInsights";
import { recordingRunUsage } from "./WorkmapEvidence.logic";

type Props = { environmentId: EnvironmentId; initiativeId: GroupId; goal: Group; check: GoalCheck };

/** Shows the selected check's recorded versions and lets readers inspect each recording run. */
export function WorkmapEvidence(props: Props) {
  return (
    <CheckHistory
      key={JSON.stringify([
        props.environmentId,
        props.initiativeId,
        props.goal.id,
        props.check.id,
        props.check.version,
      ])}
      {...props}
    />
  );
}

function CheckHistory({ environmentId, initiativeId, goal, check }: Props) {
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const beforeSequence = cursors.at(-1);
  const canRead = useAtomValue(groupHistory.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    canRead
      ? groupHistory({
          environmentId,
          input: {
            initiativeId,
            checkFor: { goalId: goal.id, checkId: check.id },
            limit: 30,
            ...(beforeSequence === undefined ? {} : { beforeSequence }),
          },
        })
      : null,
  );
  const threads = useThreadShells(canRead);
  const { utc } = useSideToolPreferences();
  if (!canRead) return <p>Check history requires read access.</p>;
  if (query.error)
    return (
      <div role="alert">
        {query.error}{" "}
        <Button size="xs" variant="ghost" onClick={query.refresh}>
          Retry
        </Button>
      </div>
    );
  if (!query.data) return <p role="status">Loading check history…</p>;

  const records = query.data.entries.flatMap((entry) =>
    entry.check && entry.check.id === check.id && entry.check.version <= check.version
      ? [{ entry, check: entry.check }]
      : [],
  );
  const next = query.data.nextBeforeSequence;
  return (
    <section aria-label="Check history" className="space-y-2">
      <h4 className="font-medium">Check history</h4>
      {records.length === 0 && (
        <p>
          {beforeSequence === undefined && next === null
            ? "No recorded versions found for this check."
            : "No recorded versions on this page."}
        </p>
      )}
      <ol className="divide-y divide-border">
        {records.map(({ entry, check: version }) => {
          const { actor, recordingTurn } = entry;
          const source =
            actor.kind === "thread"
              ? threads.find(
                  (thread) =>
                    thread.environmentId === actor.environmentId && thread.id === actor.threadId,
                )
              : undefined;
          const target = recordingTurnTarget(entry, threads);
          return (
            <li key={entry.sequence} className="space-y-1 py-2 wrap-anywhere">
              <p className="font-medium">
                Version {version.version} · {version.title} ·{" "}
                {version.withdrawn ? "Withdrawn" : version.status}
              </p>
              <p className="text-muted-foreground">
                {actor.kind === "thread" && source ? (
                  <ThreadLink thread={actor} title={source.title} />
                ) : actor.kind === "thread" ? (
                  "Agent thread unavailable"
                ) : actor.kind === "user" ? (
                  "A user"
                ) : (
                  "System"
                )}
                {" · "}
                <time dateTime={entry.occurredAt}>
                  {new Date(entry.occurredAt).toLocaleString(
                    undefined,
                    utc ? { timeZone: "UTC", timeZoneName: "short" } : undefined,
                  )}
                </time>
              </p>
              {version.summary && <p className="whitespace-pre-wrap">{version.summary}</p>}
              {version.reason && (
                <p className="whitespace-pre-wrap">
                  {version.status === "waived" ? "Waiver reason" : "Reason"} · {version.reason}
                </p>
              )}
              {version.revision && <p>Revision {version.revision}</p>}
              {version.url && (
                <a
                  className="underline"
                  href={version.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Evidence link
                </a>
              )}
              {!!version.findings?.length && (
                <ul aria-label="Findings" className="list-disc space-y-1 pl-4">
                  {[...new Set(version.findings)].map((finding) => (
                    <li key={finding} className="whitespace-pre-wrap">
                      {finding}
                    </li>
                  ))}
                </ul>
              )}
              {target ? (
                <RecordingTurnLink {...target} />
              ) : (
                recordingTurn && (
                  <p className="text-muted-foreground">Recording turn link unavailable.</p>
                )
              )}
              {actor.kind === "thread" &&
                (recordingTurn ? (
                  <RecordingUsage thread={actor} runId={recordingTurn.runId} />
                ) : (
                  <p className="text-muted-foreground">No recording run was saved.</p>
                ))}
            </li>
          );
        })}
      </ol>
      {(beforeSequence !== undefined || next !== null) && (
        <div className="flex gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={beforeSequence === undefined}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Newer versions
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={next === null}
            onClick={() => {
              if (next !== null) setCursors([...cursors, next]);
            }}
          >
            Older versions
          </Button>
        </div>
      )}
    </section>
  );
}

function RecordingUsage({ thread, runId }: { thread: ScopedThreadRef; runId: RunId }) {
  const [open, setOpen] = useState(false);
  const canRead = useEnvironmentScope(thread.environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    open && canRead
      ? threadInsightsGet({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId, runId },
        })
      : null,
  );
  if (!canRead)
    return (
      <p className="text-muted-foreground">Recording run usage requires thread read access.</p>
    );
  const usage = query.data && recordingRunUsage(query.data, thread.threadId, runId);
  return (
    <div className="space-y-1">
      <Button size="xs" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        Recording run usage
      </Button>
      {open &&
        (query.error ? (
          <p role="alert">
            {query.error}{" "}
            <Button size="xs" variant="ghost" onClick={query.refresh}>
              Retry
            </Button>
          </p>
        ) : !query.data ? (
          <p role="status">Loading recording run usage…</p>
        ) : !usage ? (
          <p>Recording run unavailable.</p>
        ) : (
          <>
            <p>
              Recording run {usage.run.ordinal}
              {usage.models.length > 0 && ` · ${usage.models.join(", ")}`}
            </p>
            {usage.totals.measuredTurns === 0 ? (
              <p>No provider token counts available.</p>
            ) : (
              <p>
                {usage.totals.complete ? "Provider-reported" : "Partial provider-reported"}{" "}
                main-agent tokens · {usage.totals.input?.toLocaleString() ?? "Unknown"} input ·{" "}
                {usage.totals.output?.toLocaleString() ?? "Unknown"} output
              </p>
            )}
          </>
        ))}
    </div>
  );
}
