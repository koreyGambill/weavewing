import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  deriveWorkMap,
  WORK_MAP_STAGES,
  type WorkMapItem,
  type WorkMapStage,
  type WorkMapThreadRef,
} from "@t3tools/client-runtime/work-map";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { Badge } from "../components/ui/badge";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { environmentsAtom } from "../state/environments";
import { createEvidenceListSnapshot } from "../state/evidence";
import { DeferEnvironmentQueries } from "../state/query";
import { useEnvironmentsWithScope } from "../state/session";
import { environmentThreadShells } from "../state/threads";
import { formatDayAwareTimestamp } from "../timestampFormat";

// A pinned panel stays mounted on navigation. Scope its reads to the current thread
// so a switch drops the previous queries even when the environment IDs are unchanged.
const workMapBySelection = Atom.family((selection: string) => {
  const snapshot = createEvidenceListSnapshot();
  const pages = environmentAtomList("work-map:evidence", (environmentId) =>
    Atom.map(snapshot({ environmentId, input: {} }), (result) => ({
      environmentId,
      failed: result._tag === "Failure",
      page: AsyncResult.getOrElse(result, () => null),
    })),
  );
  return Atom.family((ids: string) =>
    Atom.make((get) => {
      const evidence = get(pages(ids));
      const map = deriveWorkMap({
        now: Date.now(),
        threads: get(environmentThreadShells.threadShellsAtom),
        environments: get(environmentsAtom).map((env) => ({
          environmentId: env.environmentId,
          label: env.label,
          connected: env.connection.phase === "connected",
        })),
        landings: evidence.flatMap(({ environmentId, page }) =>
          (page?.items ?? []).map((landing) => ({ ...landing, environmentId })),
        ),
      });
      return { map, evidence };
    }).pipe(Atom.withLabel(`work-map:${selection}`)),
  );
});

const STAGE_LABELS: Record<WorkMapStage, string> = {
  briefed: "Briefed",
  implementing: "Implementing",
  in_review: "In review",
  fixing: "Fixing",
  ready_to_land: "Ready to land",
  batch_and_verify: "Batch and verify",
  landed: "Landed",
  your_qa: "Your QA",
  unknown: "Unknown stage",
};

function ThreadTitle({ title, thread }: { title: string; thread?: WorkMapThreadRef | undefined }) {
  return thread === undefined ? (
    <span>{title}</span>
  ) : (
    <Link
      className="min-w-0 rounded-sm break-words hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      to="/$environmentId/$threadId"
      params={thread}
    >
      {title}
    </Link>
  );
}

function LastSeen({ at }: { at: string | null | undefined }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <>
      Last seen {at == null ? "at an unknown time" : formatDayAwareTimestamp(at, timestampFormat)}
    </>
  );
}

function ChangeCard({ item, dependency }: { item: WorkMapItem; dependency?: string | undefined }) {
  return (
    <li className="rounded-md border border-border bg-card px-2.5 py-2">
      <div className="break-words font-medium">
        <ThreadTitle
          title={item.title}
          thread={item.state === "unknown" ? undefined : item.threads[0]}
        />
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {item.state === "unknown" ? (
          <LastSeen at={item.lastSeenAt} />
        ) : (
          <>
            {item.state === "stalled" ? "stalled, cause unknown" : item.state.replaceAll("_", " ")}
            {dependency && ` · ${dependency}`}
          </>
        )}
        {item.stageSource === "inferred" && item.stage !== "unknown" && " · inferred"}
        {item.reason && ` · ${item.reason}`}
      </p>
    </li>
  );
}

export function WorkMapView({ width, selection }: { width: number; selection: string }) {
  const environments = useAtomValue(environmentsAtom);
  const readable = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const deferred = useContext(DeferEnvironmentQueries);
  const ids = environments
    .filter(
      (env) =>
        env.connection.phase === "connected" &&
        env.serverConfig?.environment.capabilities.evidence === true &&
        readable.has(env.environmentId),
    )
    .map((env) => env.environmentId)
    .sort();
  const { map, evidence } = useAtomValue(
    workMapBySelection(selection)(deferred ? "" : environmentIdsKey(ids)),
  );
  const items = map.lanes.flatMap((lane) => lane.items);
  const resources = map.resources.filter(
    ({ kind }) => kind !== "reviewers" && kind !== "test_slots",
  );
  const resourceLabels = new Map(map.resources.map(({ key, label }) => [key, label]));
  const idleTrees = map.lanes.filter(({ state }) => state === "idle_tree");

  return (
    <div className="space-y-5 text-sm">
      <p className="rounded-md border border-border bg-muted/40 px-3 py-2 font-medium">
        {map.headline}
      </p>

      <section aria-label="Shared resources">
        <h3 className="mb-2 font-semibold">Shared resources</h3>
        <dl className={width < 720 ? "grid gap-2" : "grid grid-cols-3 gap-2"}>
          {resources.map((resource) => (
            <div key={resource.key} className="rounded-md border border-border px-2.5 py-2">
              <dt className="break-words font-medium">{resource.label}</dt>
              <dd className="text-xs text-muted-foreground">
                {resource.state === "unknown" ? (
                  <LastSeen at={resource.lastSeenAt} />
                ) : resource.kind === "you" ? (
                  `${resource.openItems ?? 0} open · ${resource.blocked} blocked`
                ) : resource.state === "not_measured" ? (
                  "Not measured"
                ) : resource.kind === "landing" ? (
                  "Not measured"
                ) : (
                  resource.state
                )}
              </dd>
            </div>
          ))}
        </dl>
        {map.waitingOnYou.length > 0 && (
          <ul aria-label="Waiting on you" className="mt-2 space-y-1">
            {map.waitingOnYou.map((entry) => (
              <li key={entry.key} className="flex items-start justify-between gap-2 break-words">
                <ThreadTitle title={entry.title} thread={entry.ref} />
                <Badge variant="secondary">{entry.count}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Flow by stage">
        <h3 className="mb-2 font-semibold">Flow by stage</h3>
        {evidence.some(({ failed }) => failed) && (
          <p className="text-muted-foreground">Some landing evidence is unavailable.</p>
        )}
        {evidence.some(({ failed, page }) => !failed && page === null) && (
          <p className="text-muted-foreground">Loading landing evidence…</p>
        )}
        {evidence.some(({ page }) => page?.next != null) && (
          <p className="text-muted-foreground">
            Showing the latest page of landing evidence per environment.
          </p>
        )}
        <div className={width < 720 ? "grid gap-3" : "grid grid-cols-3 items-start gap-3"}>
          {WORK_MAP_STAGES.map((stage) => (
            <section key={stage} className="min-w-0">
              <h4 className="mb-1.5 flex items-center justify-between gap-2 text-xs font-medium">
                {STAGE_LABELS[stage]}
                <Badge variant="secondary">
                  {stage === "ready_to_land" || stage === "batch_and_verify"
                    ? "Unmeasured"
                    : map.stageCounts[stage]}
                </Badge>
              </h4>
              {map.stageCounts[stage] > 0 && (
                <ul className="space-y-1">
                  {items
                    .filter((item) => item.stage === stage)
                    .map((item) => (
                      <ChangeCard key={item.key} item={item} />
                    ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      </section>

      <section aria-label="Blocked changes">
        <h3 className="mb-2 font-semibold">Blocked</h3>
        {map.blocked.length === 0 ? (
          <p className="text-muted-foreground">No known blockers.</p>
        ) : (
          <ul className="space-y-1">
            {map.blocked.map((item) => (
              <ChangeCard
                key={item.key}
                item={item}
                dependency={item.waitsOn === null ? undefined : resourceLabels.get(item.waitsOn)}
              />
            ))}
          </ul>
        )}
      </section>
      {idleTrees.length > 0 && (
        <section aria-label="Idle trees">
          <h3 className="mb-2 font-semibold">Idle trees</h3>
          <ul className="space-y-1">
            {idleTrees.map((lane) => (
              <li key={lane.key}>
                <ThreadTitle title={lane.title} thread={lane.lead} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
