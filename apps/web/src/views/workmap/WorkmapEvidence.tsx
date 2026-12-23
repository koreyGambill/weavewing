import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, type GoalCheck, type Group, type GroupId } from "@weave/contracts";
import { useState } from "react";

import { useSideToolPreferences } from "../../components/SideToolFrame";
import { ThreadLink } from "../../components/initiative/GoalAssignments";
import { RecordingTurnLink } from "../../components/initiative/RecordingTurnLink";
import { recordingTurnTarget } from "../../components/initiative/goalHistory.logic";
import { groupHistory } from "../../components/initiative/state";
import { Button } from "../../components/ui/button";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { RecordingUsage } from "./RecordingUsage";
import { TestReportDetails } from "./WorkmapTestReport";
import { testReportForVersion } from "@weave/client-runtime/goal-brief";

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
        {records.map(({ entry, check: version }, index) => {
          const { actor, recordingTurn } = entry;
          const testReport = testReportForVersion(version.version, version.testReport);
          const previous = records[index + 1]?.check;
          // Older attempts lack a version stamp. Never credit a restore or guess across pages.
          const recordedHere =
            version.attemptVersion === undefined
              ? previous?.version === version.version - 1 && !previous.withdrawn
              : version.attemptVersion === version.version;
          const inconclusive =
            !testReport &&
            !version.withdrawn &&
            version.attemptOutcome === "inconclusive" &&
            recordedHere;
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
                {version.withdrawn
                  ? "Withdrawn"
                  : inconclusive
                    ? "Pending · Inconclusive"
                    : version.status}
              </p>
              <p className="text-muted-foreground">
                {testReport
                  ? "Test report attached by "
                  : inconclusive
                    ? "Attempt recorded by "
                    : null}
                {actor.kind === "thread" && source ? (
                  <ThreadLink thread={actor} title={source.title} />
                ) : actor.kind === "thread" ? (
                  "Agent thread unavailable"
                ) : actor.kind === "user" ? (
                  testReport || inconclusive ? (
                    "a user"
                  ) : (
                    "A user"
                  )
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
              {inconclusive && (
                <p className="whitespace-pre-wrap">Attempt reason · {version.attemptReason}</p>
              )}
              {version.summary && <p className="whitespace-pre-wrap">{version.summary}</p>}
              {version.reason && (
                <p className="whitespace-pre-wrap">
                  {version.status === "waived" ? "Waiver reason" : "Reason"} · {version.reason}
                </p>
              )}
              {version.revision && <p>Revision {version.revision}</p>}
              {testReport && (
                <TestReportDetails report={testReport} currentRevision={check.revision} />
              )}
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
