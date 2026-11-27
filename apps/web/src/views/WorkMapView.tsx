import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  deriveWorkMap,
  formatWorkMapDuration,
  WORK_MAP_STAGES,
  type WorkMapItem,
  type WorkMapStage,
  type WorkMapThreadRef,
} from "@t3tools/client-runtime/work-map";
import { scopeThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { Badge } from "../components/ui/badge";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { environmentsAtom } from "../state/environments";
import { createEvidenceListSnapshot } from "../state/evidence";
import { DeferEnvironmentQueries } from "../state/query";
import { useEnvironmentsWithScope } from "../state/session";
import { environmentSnapshotAtom } from "../state/shell";
import { formatDayAwareTimestamp } from "../timestampFormat";

// Several shell patches can arrive in one turn. Publish their final snapshot once.
const evidenceShellSignal = Atom.family((environmentId: EnvironmentId) => {
  const threads = Atom.map(environmentSnapshotAtom(environmentId), (snapshot) => snapshot?.threads);
  return Atom.make((get) => {
    let queued = false;
    let disposed = false;
    get.subscribe(threads, () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!disposed) get.setSelf(get.once(threads));
      });
    });
    get.addFinalizer(() => {
      disposed = true;
    });
    return get.once(threads);
  });
});

// A pinned panel stays mounted on navigation. Scope its reads to the current thread
// so a switch drops the previous queries even when the environment IDs are unchanged.
const workMapBySelection = Atom.family((selection: string) => {
  const snapshot = createEvidenceListSnapshot(evidenceShellSignal);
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
      const environments = get(environmentsAtom);
      const now = Date.now();
      const shells = environments.map(({ environmentId }) => ({
        environmentId,
        snapshot: get(environmentSnapshotAtom(environmentId)),
      }));
      const projects = new Map<string, string>(
        shells.flatMap(({ environmentId, snapshot }) =>
          (snapshot?.projects ?? []).map(
            (project) => [`${environmentId}:${project.id}`, project.title] as const,
          ),
        ),
      );
      const evidenceComplete = new Set(
        evidence
          .filter(({ page }) => page?.next === null)
          .map(({ environmentId }) => environmentId),
      );
      const map = deriveWorkMap({
        now,
        threads: shells.flatMap(({ environmentId, snapshot }) =>
          (snapshot?.threads ?? []).map((thread) => scopeThreadShell(environmentId, thread)),
        ),
        environments: environments.map((env) => ({
          environmentId: env.environmentId,
          label: env.label,
          connected: env.connection.phase === "connected",
          evidenceComplete: evidenceComplete.has(env.environmentId),
        })),
        landings: evidence.flatMap(({ environmentId, page }) =>
          (page?.items ?? []).map((landing) => ({ ...landing, environmentId })),
        ),
      });
      return { map, evidence, projects, now };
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
      {at == null
        ? "No thread update available"
        : `Latest thread update ${formatDayAwareTimestamp(at, timestampFormat)}`}
    </>
  );
}

function ChangeCard({
  item,
  project,
  now,
}: {
  item: WorkMapItem;
  project: string | undefined;
  now: number;
}) {
  const context = [project, item.branch].filter(Boolean).join(" · ");
  const state =
    item.state === "stalled"
      ? "Stalled, cause unknown"
      : item.state === "unconfirmed"
        ? "Status unconfirmed"
        : item.state.replaceAll("_", " ");
  return (
    <li className="rounded-md border border-border bg-card px-3 py-2">
      <div className="break-words font-medium">
        <ThreadTitle
          title={item.title}
          thread={item.state === "unknown" ? undefined : item.threads[0]}
        />
      </div>
      {context && <p className="break-words text-xs text-muted-foreground">{context}</p>}
      <p className="mt-1 text-xs text-muted-foreground">
        {item.state === "unknown" ? (
          <LastSeen at={item.lastSeenAt} />
        ) : (
          <>
            {state.charAt(0).toUpperCase() + state.slice(1)}
            {item.sinceMs !== null && ` · ${formatWorkMapDuration(now - item.sinceMs)} ago`}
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
  const { map, evidence, projects, now } = useAtomValue(
    workMapBySelection(selection)(deferred ? "" : environmentIdsKey(ids)),
  );
  const items = map.lanes.flatMap((lane) => lane.items);
  const flowOrder = [
    ...WORK_MAP_STAGES.filter(
      (stage) => stage !== "unknown" && stage !== "landed" && stage !== "your_qa",
    ),
    "unknown",
    "your_qa",
    "landed",
  ] as const;
  const stages = flowOrder.filter(
    (stage) =>
      stage !== "ready_to_land" && stage !== "batch_and_verify" && map.stageCounts[stage] > 0,
  );
  const incomplete =
    environments.length !== evidence.length || evidence.some(({ page }) => page?.next !== null);
  const paged = evidence.some(({ page }) => page?.next != null);
  const evidenceCount = (stage: "landed" | "your_qa") =>
    incomplete ? `At least ${map.stageCounts[stage]}` : String(map.stageCounts[stage]);
  const oldest = map.waitingOnYou.at(-1);
  const idleTrees = map.lanes.filter(({ state }) => state === "idle_tree");
  const card = (item: WorkMapItem) => (
    <ChangeCard
      key={item.key}
      item={item}
      now={now}
      project={projects.get(`${item.environmentId}:${item.projectId}`)}
    />
  );

  return (
    <div className="space-y-4 text-sm">
      <p
        aria-live="polite"
        className="rounded-md border border-border bg-muted/40 px-3 py-2.5 font-medium"
      >
        {map.headline}
      </p>

      {oldest && (
        <section aria-label="Waiting on you">
          <h3 className="font-semibold">Waiting on you</h3>
          <p className="mb-2 text-xs text-muted-foreground">
            Oldest visible wait {formatWorkMapDuration(now - oldest.sinceMs)} ago
          </p>
          <ul className="divide-y divide-border rounded-md border border-border">
            {map.waitingOnYou.map((entry) => (
              <li key={entry.key} className="flex items-start justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <ThreadTitle title={entry.title} thread={entry.ref} />
                  <p className="break-words text-xs text-muted-foreground">
                    {[
                      projects.get(`${entry.ref.environmentId}:${entry.projectId}`),
                      entry.branch,
                      `${formatWorkMapDuration(now - entry.sinceMs)} ago`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <Badge variant="secondary">{entry.count}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}

      {map.blocked.length > 0 && (
        <section aria-label="Blocked changes">
          <h3 className="mb-2 font-semibold">Blocked</h3>
          <ul className={width < 720 ? "grid gap-2" : "grid grid-cols-2 gap-2"}>
            {map.blocked.map(card)}
          </ul>
        </section>
      )}

      {stages.length > 0 || paged ? (
        <section aria-label="Flow by stage">
          <h3 className="mb-2 font-semibold">Flow by stage</h3>
          <div className="grid gap-3">
            {flowOrder
              .filter(
                (stage) =>
                  stages.includes(stage) || (paged && (stage === "landed" || stage === "your_qa")),
              )
              .map((stage) => {
                const records = stage === "landed" || stage === "your_qa";
                const cards = items.filter((item) => item.stage === stage);
                const initial = records ? cards.slice(0, 3) : cards;
                return (
                  <section key={stage} className="min-w-0">
                    <h4 className="mb-1.5 flex items-center justify-between gap-2 border-b border-border pb-1 text-xs font-medium">
                      {STAGE_LABELS[stage]}
                      <Badge variant="secondary">
                        {records ? evidenceCount(stage) : cards.length}
                      </Badge>
                    </h4>
                    {initial.length > 0 && (
                      <ul className={width < 720 ? "grid gap-1.5" : "grid grid-cols-2 gap-2"}>
                        {initial.map(card)}
                      </ul>
                    )}
                    {initial.length < cards.length && (
                      <details className="mt-2">
                        <summary className="cursor-pointer rounded-sm text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
                          {cards.length - initial.length} more {STAGE_LABELS[stage].toLowerCase()}{" "}
                          records
                        </summary>
                        <ul className="mt-2 space-y-1.5">
                          {cards.slice(initial.length).map(card)}
                        </ul>
                      </details>
                    )}
                  </section>
                );
              })}
          </div>
        </section>
      ) : (
        !oldest && (
          <p className="text-muted-foreground">
            Delegated work, active change branches, and recorded landings will appear here.
          </p>
        )
      )}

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

      <div className="space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
        {evidence.some(({ failed }) => failed) && <p>Some landing evidence is unavailable.</p>}
        {evidence.some(({ failed, page }) => !failed && page === null) && (
          <p>Loading landing evidence…</p>
        )}
        {paged && <p>Only the first page of landings from each environment is shown.</p>}
        <p>Finished delegates may be missing from the shared thread list.</p>
        <p>Not measured yet: Main, landing, machine load, ready to land, batch.</p>
      </div>
    </div>
  );
}
