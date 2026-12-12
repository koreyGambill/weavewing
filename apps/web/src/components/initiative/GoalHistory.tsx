import type { EnvironmentId, GroupHistoryPage, GroupId } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useSideToolPreferences } from "../SideToolFrame";
import { groupHistory, useGroupProjection } from "./state";

type Change = GroupHistoryPage["entries"][number]["changes"][number];

function describe(
  change: Change,
  names: ReadonlyMap<string, string>,
  threads: ReadonlyMap<string, string>,
) {
  if (change.entity === "membership") {
    const link = change.after ?? change.before;
    if (!link) return [];
    const thread = threads.get(link.thread.threadId) ?? "A thread";
    const name = names.get(link.groupId) ?? "Initiative";
    if (!change.after) return [`${name} · ${thread} was unlinked`];
    if (change.before?.relation === change.after.relation) return [];
    const verb = link.relation === "watches" ? "started watching" : "started helping";
    return [`${name} · ${thread} ${verb}`];
  }
  const { before, after } = change;
  const label = (after ?? before)?.kind === "goal" ? "Goal" : "Initiative";
  if (!before && after) return [`${label} added · ${after.name}`];
  if (before && !after) return [`${label} removed · ${before.name}`];
  if (!before || !after) return [];
  return [
    before.name !== after.name && `Renamed ${before.name} to ${after.name}`,
    before.notes !== after.notes &&
      `${after.name} · ${label === "Goal" ? "Summary" : "Objective"} updated`,
    before.status !== after.status &&
      `${after.name} · ${after.status ? `Marked ${after.status.replaceAll("_", " ")}` : "Reopened"}`,
    before.order !== after.order && `${after.name} · Order changed`,
    before.leadThread?.threadId !== after.leadThread?.threadId && `${after.name} · Lead changed`,
    before.trackerLinks.length !== after.trackerLinks.length &&
      `${after.name} · Tracker links changed`,
  ].filter((description): description is string => Boolean(description));
}

export function GoalHistory({
  environmentId,
  initiativeId,
  threads,
}: {
  environmentId: EnvironmentId;
  initiativeId: GroupId;
  threads: ReadonlyArray<{ environmentId: EnvironmentId; id: string; title: string }>;
}) {
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const { utc, setUtc } = useSideToolPreferences();
  const beforeSequence = cursors.at(-1);
  const options = {
    environmentId,
    input: { initiativeId, limit: 20, ...(beforeSequence === undefined ? {} : { beforeSequence }) },
  };
  const canRead = useAtomValue(groupHistory.permissionAtom(environmentId));
  const query = useEnvironmentQuery(canRead ? groupHistory(options) : null);
  const groups = useGroupProjection(canRead ? environmentId : null).data?.groups ?? [];
  const names = new Map(groups.map((group) => [group.id, group.name]));
  const threadNames = new Map(
    threads
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => [thread.id, thread.title]),
  );
  const next = query.data?.nextBeforeSequence;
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
      {query.data?.entries.length === 0 && <p>No history yet.</p>}
      <ol className="divide-y divide-border">
        {query.data?.entries.map((entry) => {
          const date = new Date(entry.occurredAt);
          const actor =
            entry.actor.kind === "user"
              ? "You"
              : entry.actor.kind === "system"
                ? "System"
                : (entry.actor.environmentId === environmentId &&
                    threadNames.get(entry.actor.threadId)) ||
                  "Agent thread";
          const descriptions = entry.changes.flatMap((change) =>
            describe(change, names, threadNames),
          );
          return (
            <li key={entry.sequence} className="flex flex-wrap justify-between gap-x-4 py-2">
              <span>
                {descriptions.length ? descriptions.join(" · ") : "Group details changed"}
                <span className="block text-muted-foreground">{actor}</span>
              </span>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <time className="text-muted-foreground" dateTime={entry.occurredAt}>
                      {date.toLocaleString(
                        undefined,
                        utc ? { timeZone: "UTC", timeZoneName: "short" } : undefined,
                      )}
                    </time>
                  }
                />
                <TooltipPopup>{date.toISOString()}</TooltipPopup>
              </Tooltip>
            </li>
          );
        })}
      </ol>
      <div className="flex gap-2">
        {cursors.length > 0 && (
          <Button size="xs" variant="outline" onClick={() => setCursors(cursors.slice(0, -1))}>
            Newer
          </Button>
        )}
        {next != null && (
          <Button size="xs" variant="outline" onClick={() => setCursors([...cursors, next])}>
            Older
          </Button>
        )}
      </div>
    </div>
  );
}
