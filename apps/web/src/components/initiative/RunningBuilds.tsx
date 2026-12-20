import { useAtomValue } from "@effect/atom-react";
import { useId, useState } from "react";

import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { environmentSession } from "../../state/session";
import { useEnvironments } from "../../state/environments";
import { useSideToolPreferences } from "../SideToolFrame";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ServerRevisionButton } from "../settings/ServerRevision";

import {
  compareRevision,
  runningBuilds,
  statedCommit,
  type RevisionMatch,
  type RunningBuild,
} from "./runningBuilds.logic";

type StatedRevision = {
  readonly sequence: number;
  readonly occurredAt: string;
  readonly revision: string;
  readonly correctedBySequence?: number | null | undefined;
};

const matchText: Record<RevisionMatch, (sequence: number) => string> = {
  same: (sequence) => `Same commit as entry #${sequence}`,
  prefix: (sequence) => `Starts with entry #${sequence}'s prefix`,
  different: (sequence) => `Different commit from entry #${sequence}`,
};

/**
 * What each known server runs now, read from live connections only, with an optional comparison
 * against one evidence entry's stated revision. Subscribes to server state only while open.
 */
export function RunningBuilds({ reports }: { reports: readonly StatedRevision[] }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1">
      <Button
        size="xs"
        variant="outline"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Running builds
      </Button>
      <section id={id} aria-label="Running builds" hidden={!open} className="space-y-1">
        {open && <LiveRunningBuilds reports={reports} />}
      </section>
    </div>
  );
}

const sessionConfigs = environmentAtomList(
  "running-builds",
  environmentSession.initialConfigValueAtom,
);

function LiveRunningBuilds({ reports }: { reports: readonly StatedRevision[] }) {
  const { environments } = useEnvironments();
  const ids = environments
    .filter((env) => env.entry.enabled && env.connection.phase === "connected")
    .map((env) => env.environmentId);
  const configs = useAtomValue(sessionConfigs(environmentIdsKey(ids)));
  const current = new Map(ids.map((id, index) => [id, configs[index]]));
  const builds = runningBuilds(
    environments.map((env) => ({ ...env, serverConfig: current.get(env.environmentId) ?? null })),
  );
  return <RunningBuildList builds={builds} reports={reports} />;
}

function RunningBuildList({
  builds,
  reports,
}: {
  builds: readonly RunningBuild[];
  reports: readonly StatedRevision[];
}) {
  const utc = useSideToolPreferences((state) => state.utc);
  const [selected, setSelected] = useState("none");
  const report = reports.find((entry) => `event-${entry.sequence}` === selected);
  const stated = report ? statedCommit(report.revision) : null;
  const items = {
    none: "No comparison",
    ...Object.fromEntries(
      reports.map(({ sequence, occurredAt, revision }) => [
        `event-${sequence}`,
        `Entry #${sequence} · ${revision.length > 16 ? `${revision.slice(0, 12)}…` : revision} · ${new Date(
          occurredAt,
        ).toLocaleString(undefined, utc ? { timeZone: "UTC", timeZoneName: "short" } : undefined)}`,
      ]),
    ),
  };
  const matches = new Map(
    builds.flatMap((build) =>
      stated && build.live?.commit
        ? [[build.environmentId, compareRevision(stated, build.live.commit)] as const]
        : [],
    ),
  );

  return (
    <>
      <p>Current server builds. This comparison is not saved.</p>
      {reports.length > 0 && (
        <Select
          items={items}
          value={report ? selected : "none"}
          onValueChange={(value) => value && setSelected(value)}
        >
          <SelectTrigger size="xs" variant="ghost" aria-label="Compare a reported revision">
            <SelectValue>
              {report ? `Compare with entry #${report.sequence}` : "Compare revision"}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {Object.entries(items).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
      {report?.correctedBySequence != null && (
        <p>Entry #{report.correctedBySequence} corrected this report.</p>
      )}
      {report && (
        <p className="wrap-anywhere">
          Entry #{report.sequence} states <code className="text-foreground">{report.revision}</code>
          {stated === null
            ? ", which cannot be compared. Use 7 to 40 hexadecimal characters."
            : stated.length < 40
              ? ", a commit prefix."
              : "."}
        </p>
      )}
      {[...matches.values()].includes("different") && (
        <p>A different commit may still include the change.</p>
      )}
      {builds.length === 0 ? (
        <p>No known servers.</p>
      ) : (
        <ul className="divide-y divide-border">
          {builds.map((build) => {
            const match = matches.get(build.environmentId);
            const name = build.distinguisher
              ? `${build.label} (${build.distinguisher})`
              : build.label;
            return (
              <li
                key={build.environmentId}
                className="flex flex-wrap items-baseline gap-x-1 py-1 wrap-anywhere"
              >
                <span className="text-foreground">{build.label}</span>
                {build.distinguisher && <span>{build.distinguisher}</span>}
                <span aria-hidden>·</span>
                {build.live ? (
                  <>
                    <span>{build.live.version}</span>
                    <span aria-hidden>·</span>
                    {build.live.commit ? (
                      <ServerRevisionButton name={name} commit={build.live.commit} />
                    ) : (
                      <span>No revision reported</span>
                    )}
                    {match && report && (
                      <>
                        <span aria-hidden>·</span>
                        <span>{matchText[match](report.sequence)}</span>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <span>{build.status}</span>
                    <span aria-hidden>·</span>
                    <span>Build unknown</span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
