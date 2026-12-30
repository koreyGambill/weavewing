import { useClientSettings } from "~/hooks/useSettings";
import { clockOption } from "~/timestampFormat";
import {
  systemActorLabel,
  type EnvironmentId,
  type GroupId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useSideToolPreferences } from "../SideToolFrame";
import { TrackerLink } from "./TrackerLink";
import { GoalDecisionRecord } from "./GoalDecisions";
import { ThreadLink } from "./GoalAssignments";
import { describeGoalActivity, recordingTurnTarget } from "./goalHistory.logic";
import { RecordingTurnLink } from "./RecordingTurnLink";
import { groupHistory, useGroupProjection } from "./state";

export function GoalHistory({
  environmentId,
  initiativeId,
  goalId,
  threads,
}: {
  environmentId: EnvironmentId;
  initiativeId: GroupId;
  goalId?: GroupId;
  threads: ReadonlyArray<{ environmentId: EnvironmentId; id: ThreadId; title: string }>;
}) {
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const { utc, setUtc } = useSideToolPreferences();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const beforeSequence = cursors.at(-1);
  const options = {
    environmentId,
    input: { initiativeId, limit: 20, ...(beforeSequence === undefined ? {} : { beforeSequence }) },
  };
  const canRead = useAtomValue(groupHistory.permissionAtom(environmentId));
  const query = useEnvironmentQuery(canRead ? groupHistory(options) : null);
  const groups = useGroupProjection(canRead ? environmentId : null).data?.groups ?? [];
  const names = new Map(groups.map((group) => [group.id, group.name]));
  function renderThread(thread: ScopedThreadRef) {
    const title = threads.find(
      (candidate) =>
        candidate.environmentId === thread.environmentId && candidate.id === thread.threadId,
    )?.title;
    return title ? <ThreadLink thread={thread} title={title} /> : "Agent thread";
  }

  function renderValue(value: ReturnType<typeof describeGoalActivity>["details"][number]["after"]) {
    if (value === null) return "None";
    if (typeof value === "string") return value;
    if ("choice" in value) return <GoalDecisionRecord record={value} threads={threads} />;
    if ("threadId" in value) return renderThread(value);
    if (value.length === 0) return "None";
    return (
      <ul>
        {value.map((link) => (
          <li key={link.id} className="wrap-anywhere">
            <TrackerLink link={link} />
            {" · "}
            {link.tracker} {link.target}
            {link.title && ` · ${link.title}`}
          </li>
        ))}
      </ul>
    );
  }
  const next = query.data?.nextBeforeSequence;
  const entries = query.data?.entries.flatMap((entry) => {
    if (goalId === undefined) return [entry];
    const changes = entry.changes.filter((change) =>
      change.entity === "group"
        ? (change.after ?? change.before)?.id === goalId
        : (change.after ?? change.before)?.groupId === goalId,
    );
    return changes.length > 0 ? [{ ...entry, changes }] : [];
  });
  if (!canRead)
    return <p className="p-3 text-xs text-muted-foreground">History requires read access.</p>;
  return (
    <div className="space-y-2 p-3 text-xs">
      <div className="flex justify-end">
        <Button size="xs" variant="ghost-toggle" aria-pressed={utc} onClick={() => setUtc(!utc)}>
          UTC
        </Button>
      </div>
      {query.error && (
        <div role="alert">
          {query.error}{" "}
          <Button size="xs" variant="ghost" onClick={query.refresh}>
            Retry
          </Button>
        </div>
      )}
      {query.data === null && !query.error && <p role="status">Loading history…</p>}
      {entries?.length === 0 && (
        <p>{goalId === undefined ? "No history yet." : "No changes for this goal on this page."}</p>
      )}
      <ol className="divide-y divide-border">
        {entries?.map((entry) => {
          const date = new Date(entry.occurredAt);
          const actor =
            entry.actor.kind === "user"
              ? "You"
              : entry.actor.kind === "system"
                ? systemActorLabel(entry.actor, "System")
                : renderThread(entry.actor);
          const activity = entry.changes.map((change) => describeGoalActivity(change, names));
          const descriptions = activity.flatMap(({ summaries }) => summaries);
          const turn = recordingTurnTarget(entry, threads);
          return (
            <li key={entry.sequence} className="py-2">
              <p className="break-words">
                {descriptions.length ? descriptions.join(" · ") : "Details changed"}
              </p>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-muted-foreground">
                <span className="flex flex-wrap items-baseline gap-x-1">
                  {actor}
                  {turn && (
                    <>
                      <span aria-hidden>·</span>
                      <RecordingTurnLink {...turn} />
                    </>
                  )}
                </span>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <time className="text-muted-foreground" dateTime={entry.occurredAt}>
                        {date.toLocaleString(undefined, {
                          year: "numeric",
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                          ...clockOption(timestampFormat),
                          ...(utc ? { timeZone: "UTC", timeZoneName: "short" } : {}),
                        })}
                      </time>
                    }
                  />
                  <TooltipPopup>{date.toISOString()}</TooltipPopup>
                </Tooltip>
              </div>
              {activity.some(({ details }) => details.length > 0) && (
                <details className="mt-1">
                  <summary className="w-fit cursor-pointer text-muted-foreground">
                    Change details
                  </summary>
                  {activity.flatMap(({ details }, index) =>
                    details.map(({ label, before, after }) => {
                      const value = after ?? before;
                      const decision =
                        value && typeof value === "object" && "choice" in value ? value : null;
                      const field = decision?.id ?? label;
                      return (
                        <dl key={`${index}-${field}`} className="space-y-1 py-1">
                          <dt className="font-medium">{label}</dt>
                          <dd className="whitespace-pre-wrap break-words">
                            <span className="text-muted-foreground">
                              Before{decision ? null : " · "}
                            </span>
                            {renderValue(before)}
                          </dd>
                          <dd className="whitespace-pre-wrap break-words">
                            <span className="text-muted-foreground">
                              After{decision ? null : " · "}
                            </span>
                            {renderValue(after)}
                          </dd>
                        </dl>
                      );
                    }),
                  )}
                </details>
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={cursors.length === 0}
          onClick={() => setCursors((previous) => previous.slice(0, -1))}
        >
          Newer
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={next == null}
          onClick={() => {
            if (next != null) setCursors((previous) => [...previous, next]);
          }}
        >
          Older
        </Button>
      </div>
    </div>
  );
}
