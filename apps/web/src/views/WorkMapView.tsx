import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { ThreadOpenLink } from "~/components/ThreadOpenLink";
import {
  formatWorkMapDuration,
  mergeWorkMapSnapshots,
  type WorkMapMergedPiece,
  type WorkMapStage,
  type WorkMapThreadRef,
} from "@weave/client-runtime/work-map";
import { scopeThreadShell } from "@weave/client-runtime/state/models";
import { type ScopedThreadRef, type EnvironmentId } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { BoxesIcon, ExternalLinkIcon, GitBranchIcon, PinIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useContext } from "react";

import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { useOpenPrLink } from "../lib/openPullRequestLink";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { useLiveRefresh } from "../hooks/useLiveRefresh";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { environmentsAtom, useEnvironments } from "../state/environments";
import { DeferEnvironmentQueries } from "../state/query";
import { useEnvironmentsPermittedBy } from "../state/session";
import { environmentSnapshotAtom } from "../state/shell";
import { useToolSidebarStore } from "../toolSidebarStore";
import { workMapSnapshot } from "../state/workMap";

const WORK_MAP_REFRESH_MS = 30_000;

const STAGE_LABELS: Record<WorkMapStage, string> = {
  briefed: "Briefed",
  implementing: "Implementing",
  in_review: "In review",
  fixing: "Fixing",
  ready_to_land: "Ready to land",
  batch_and_verify: "Batch and verify",
  landed: "Landed",
};

const FLOW_ORDER: ReadonlyArray<WorkMapStage> = [
  "ready_to_land",
  "batch_and_verify",
  "in_review",
  "fixing",
  "implementing",
  "briefed",
  "landed",
];

const EMPTY_WORK_MAP_INPUT = {} as const;

const snapshotForEnv = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(workMapSnapshot({ environmentId, input: EMPTY_WORK_MAP_INPUT }), (result) => ({
    environmentId,
    loading: AsyncResult.isInitial(result) || AsyncResult.isWaiting(result),
    failed: AsyncResult.isFailure(result),
    snapshot: AsyncResult.getOrElse(result, () => null),
  })),
);

const snapshotsByEnvIds = environmentAtomList("work-map:snapshots", snapshotForEnv);

const mergedWorkMapAtom = Atom.family((idsKey: string) =>
  Atom.make((get) => {
    const snapshots = get(snapshotsByEnvIds(idsKey));
    const snapshotByEnv = new Map(snapshots.map((entry) => [entry.environmentId, entry] as const));
    const environments = get(environmentsAtom);
    const now = Date.now();
    const shells = environments.map(({ environmentId }) => ({
      environmentId,
      snapshot: get(environmentSnapshotAtom(environmentId)),
    }));
    const map = mergeWorkMapSnapshots({
      now,
      environments: environments.map((env) => {
        const entry = snapshotByEnv.get(env.environmentId);
        return {
          environmentId: env.environmentId,
          label: env.label,
          connected: env.connection.phase === "connected",
          snapshot: entry?.snapshot ?? null,
          failed: entry?.failed ?? false,
          loading: entry?.loading ?? false,
        };
      }),
      threads: shells.flatMap(({ environmentId, snapshot }) =>
        (snapshot?.threads ?? []).map((thread) => scopeThreadShell(environmentId, thread)),
      ),
    });
    return { map, now, multiEnv: environments.length > 1 };
  }).pipe(Atom.withLabel(`work-map:merged:${idsKey}`)),
);

function ThreadLink({
  title,
  thread,
}: {
  readonly title: string;
  readonly thread: WorkMapThreadRef;
}) {
  return (
    <ThreadOpenLink
      className="min-w-0 rounded-sm break-words hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      thread={thread}
    >
      {title}
    </ThreadOpenLink>
  );
}

export function WorkActivitySummary({ thread }: { readonly thread: ScopedThreadRef }) {
  const deferred = useContext(DeferEnvironmentQueries);
  const { map } = useAtomValue(
    mergedWorkMapAtom(deferred ? "" : environmentIdsKey([thread.environmentId])),
  );
  const pieces = map.pieces.filter((entry) => entry.environmentId === thread.environmentId);
  const piece =
    pieces.find((entry) =>
      entry.participants.some((participant) => participant.threadId === thread.threadId),
    ) ?? pieces.find((entry) => entry.laneLeadRef.threadId === thread.threadId);
  if (!piece) return null;
  return (
    <div
      aria-label="Work summary"
      className="mx-2.5 my-2 shrink-0 space-y-1 rounded-md border bg-card p-2.5 text-xs"
    >
      <p className="font-medium">{piece.title}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge size="sm" variant="outline">
          {STAGE_LABELS[piece.stage]}
        </Badge>
        {piece.gate ? (
          <span>
            {piece.gate.command} ·{" "}
            {piece.gate.fresh || piece.gate.status !== "passed" ? piece.gate.status : "stale"}
          </span>
        ) : null}
        {piece.pullRequests
          .filter((pr) => /^https?:\/\//iu.test(pr.url))
          .map((pr) => (
            <WorkPullRequestLink key={pr.url} url={pr.url} thread={thread} className="underline">
              {pr.number === undefined ? (pr.title ?? pr.url) : `#${pr.number}`}
            </WorkPullRequestLink>
          ))}
      </div>
    </div>
  );
}

function stateBadgeVariant(
  state: WorkMapMergedPiece["state"],
): "default" | "secondary" | "outline" | "destructive" | "warning" | "success" {
  switch (state) {
    case "working":
      return "default";
    case "failing":
      return "destructive";
    case "blocked":
    case "waits_on_you":
    case "stalled":
      return "warning";
    case "done":
      return "success";
    default:
      return "secondary";
  }
}

/**
 * A pull request link that opens beside the open thread, as the thread's own links do. With no
 * thread open it stays a web link.
 */
export function WorkPullRequestLink({
  url,
  thread,
  className,
  children,
}: {
  readonly url: string;
  readonly thread: ScopedThreadRef | null;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const openPrLink = useOpenPrLink(thread ?? undefined);
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={className}
      onClick={thread ? (event) => openPrLink(event, url) : undefined}
    >
      {children}
    </a>
  );
}

function PieceCard({
  piece,
  now,
  multiEnv,
  thread,
}: {
  readonly piece: WorkMapMergedPiece;
  readonly now: number;
  readonly multiEnv: boolean;
  readonly thread: ScopedThreadRef | null;
}) {
  const locationParts = [
    multiEnv ? piece.environmentLabel : null,
    piece.xwingNumber !== undefined ? `#${piece.xwingNumber}` : null,
    piece.repositoryName,
    piece.branch,
  ].filter(Boolean);

  return (
    <li className="min-w-0 space-y-1.5 rounded-md border border-border bg-card p-2.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 font-medium">
          <ThreadLink title={piece.title} thread={piece.primaryThreadRef} />
          <Link
            className="ms-2 text-muted-foreground underline"
            to="/$environmentId/$threadId"
            params={piece.laneLeadRef}
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              useToolSidebarStore.getState().dispatch({
                type: "show",
                view: "work-map",
                section: "work-map:activity",
                thread: piece.laneLeadRef,
                arriving: true,
              });
            }}
          >
            Runs
          </Link>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {piece.pinned ? (
            <Badge size="sm" variant="outline" title="Pinned in Xwing">
              <PinIcon className="size-3" />
              pin
            </Badge>
          ) : null}
          <Badge size="sm" variant={stateBadgeVariant(piece.state)}>
            {piece.state.replaceAll("_", " ")}
          </Badge>
        </div>
      </div>

      <p className="flex items-start gap-1.5 text-muted-foreground">
        {piece.kind === "xwing" ? (
          <BoxesIcon className="mt-0.5 size-3 shrink-0" />
        ) : (
          <GitBranchIcon className="mt-0.5 size-3 shrink-0" />
        )}
        <span className="min-w-0 break-all font-mono">{locationParts.join(" · ")}</span>
      </p>

      <div className="flex flex-wrap items-center gap-1">
        {piece.git ? (
          <>
            {piece.git.ahead > 0 ? (
              <Badge size="sm" variant="outline">
                {piece.git.ahead} ahead
              </Badge>
            ) : null}
            {piece.git.behind > 0 ? (
              <Badge size="sm" variant="outline">
                {piece.git.behind} behind
              </Badge>
            ) : null}
            {piece.git.dirty ? (
              <Badge size="sm" variant="warning">
                dirty
              </Badge>
            ) : null}
          </>
        ) : null}

        {piece.review ? (
          <Badge
            size="sm"
            variant={
              piece.review.status === "failed"
                ? "destructive"
                : piece.review.fresh
                  ? "success"
                  : "secondary"
            }
          >
            {piece.review.status === "running"
              ? "reviewing"
              : piece.review.status === "failed"
                ? "review failed"
                : piece.review.fresh
                  ? "reviewed"
                  : "review stale"}
          </Badge>
        ) : null}

        {piece.gate ? (
          <Badge
            size="sm"
            variant={
              piece.gate.status === "failed"
                ? "destructive"
                : piece.gate.fresh
                  ? "success"
                  : "secondary"
            }
          >
            {piece.gate.status === "running"
              ? `running ${piece.gate.command}`
              : piece.gate.status === "failed"
                ? `${piece.gate.command} failed`
                : piece.gate.fresh
                  ? `${piece.gate.command} passed`
                  : `${piece.gate.command} stale`}
          </Badge>
        ) : null}

        {piece.land ? (
          <Badge size="sm" variant="success">
            {piece.land.source === "xwing_event"
              ? "landed via xwing"
              : piece.land.source === "git_cherry"
                ? "cherry-picked"
                : "landed"}
          </Badge>
        ) : null}
      </div>

      {piece.reason ? <p className="text-muted-foreground">{piece.reason}</p> : null}

      {piece.pullRequests.length > 0 || piece.tickets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {piece.tickets.map((ticket) => (
            <Badge key={ticket.value} size="sm" variant="outline">
              {ticket.value}
            </Badge>
          ))}
          {piece.pullRequests
            .filter((pr) => /^https?:\/\//iu.test(pr.url))
            .map((pr) => (
              <WorkPullRequestLink
                key={pr.url}
                url={pr.url}
                thread={thread}
                className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-2xs text-foreground hover:bg-accent"
              >
                <PullRequestGlyph.pullRequest className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate">
                  {pr.repository && pr.number !== undefined
                    ? `${pr.repository}#${pr.number}`
                    : (pr.title ?? pr.url)}
                </span>
                <ExternalLinkIcon className="size-2.5 shrink-0 text-muted-foreground" />
              </WorkPullRequestLink>
            ))}
        </div>
      ) : null}

      {piece.participants.length > 1 ||
      piece.laneLeadRef.threadId !== piece.primaryThreadRef.threadId ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
          <span>
            Lead: <ThreadLink title={piece.laneLead.title} thread={piece.laneLeadRef} />
          </span>
          {piece.sinceMs !== null ? (
            <span>· {formatWorkMapDuration(now - piece.sinceMs)}</span>
          ) : null}
        </p>
      ) : piece.sinceMs !== null ? (
        <p className="text-2xs text-muted-foreground">
          {formatWorkMapDuration(now - piece.sinceMs)}
        </p>
      ) : null}
    </li>
  );
}

/** The work map; `thread` is the open thread, beside which its pull request links open. */
export function WorkMapView({
  width,
  thread = null,
}: {
  readonly width: number;
  readonly thread?: ScopedThreadRef | null;
}) {
  const registry = useContext(RegistryContext);
  const deferred = useContext(DeferEnvironmentQueries);
  const { environments } = useEnvironments();
  const readable = useEnvironmentsPermittedBy(environments, workMapSnapshot.permissionAtom);
  const readableEnvIds = environments
    .filter((env) => env.connection.phase === "connected" && readable.has(env.environmentId))
    .map((env) => env.environmentId);
  const idsKey = deferred ? "" : environmentIdsKey(readableEnvIds);

  const refresh = () => {
    for (const environmentId of readableEnvIds) {
      registry.refresh(workMapSnapshot({ environmentId, input: EMPTY_WORK_MAP_INPUT }));
    }
  };

  useLiveRefresh(refresh, {
    enabled: !deferred && readableEnvIds.length > 0,
    key: `work-map:${idsKey}`,
    intervalMs: WORK_MAP_REFRESH_MS,
  });

  const { map, now, multiEnv } = useAtomValue(mergedWorkMapAtom(idsKey));
  const oldestWait = map.waitingOnYou.reduce<number | null>(
    (min, entry) => (min === null ? entry.sinceMs : Math.min(min, entry.sinceMs)),
    null,
  );
  const visibleStages = FLOW_ORDER.filter((stage) => map.stageCounts[stage] > 0);
  const gridClass = width < 720 ? "grid gap-2" : "grid grid-cols-2 gap-2";

  return (
    <section aria-label="Work map" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="space-y-4 p-3 text-sm">
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 flex-1 rounded-md border border-border bg-muted/40 px-3 py-2 font-medium">
            {map.headline}
          </p>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Refresh work map"
            onClick={refresh}
            disabled={readableEnvIds.length === 0}
          >
            <RefreshCwIcon className="size-3.5" />
          </Button>
        </div>

        {map.waitingOnYou.length > 0 ? (
          <section aria-label="Waiting" className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="font-semibold">Waiting</h3>
              {oldestWait !== null ? (
                <span className="text-xs text-muted-foreground">
                  Oldest wait {formatWorkMapDuration(now - oldestWait)} ago
                </span>
              ) : null}
            </div>
            <ul className="divide-y divide-border rounded-md border border-border text-xs">
              {map.waitingOnYou.map((entry) => (
                <li key={entry.key} className="flex items-start justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <ThreadLink title={entry.title} thread={entry.ref} />
                    <p className="text-muted-foreground">
                      {[
                        entry.holds > 0
                          ? `holds ${entry.holds} ${entry.holds === 1 ? "piece" : "pieces"}`
                          : null,
                        `${formatWorkMapDuration(now - entry.sinceMs)} ago`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Badge size="sm" variant="secondary">
                    {entry.count}
                  </Badge>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {map.blocked.length > 0 ? (
          <section aria-label="Blocked pieces" className="space-y-2">
            <h3 className="font-semibold">Blocked</h3>
            <ul className={gridClass}>
              {map.blocked.map((piece) => (
                <PieceCard
                  key={piece.key}
                  piece={piece}
                  now={now}
                  multiEnv={multiEnv}
                  thread={thread}
                />
              ))}
            </ul>
          </section>
        ) : null}

        {visibleStages.length > 0 ? (
          <section aria-label="Flow by stage" className="space-y-3">
            <h3 className="font-semibold">Flow by stage</h3>
            <div className="grid gap-3">
              {visibleStages.map((stage) => {
                const stagePieces = map.pieces.filter((piece) => piece.stage === stage);
                const initial = stage === "landed" ? stagePieces.slice(0, 3) : stagePieces;
                const overflow = stagePieces.slice(initial.length);
                return (
                  <section key={stage} className="min-w-0">
                    <h4 className="mb-1.5 flex items-center justify-between gap-2 border-b border-border pb-1 text-xs font-medium">
                      {STAGE_LABELS[stage]}
                      <Badge size="sm" variant="secondary">
                        {stagePieces.length}
                      </Badge>
                    </h4>
                    <ul className={gridClass}>
                      {initial.map((piece) => (
                        <PieceCard
                          key={piece.key}
                          piece={piece}
                          now={now}
                          multiEnv={multiEnv}
                          thread={thread}
                        />
                      ))}
                    </ul>
                    {overflow.length > 0 ? (
                      <details className="mt-2">
                        <summary className="cursor-pointer rounded-sm text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
                          {overflow.length} more {STAGE_LABELS[stage].toLowerCase()}{" "}
                          {overflow.length === 1 ? "piece" : "pieces"}
                        </summary>
                        <ul className={`mt-2 ${gridClass}`}>
                          {overflow.map((piece) => (
                            <PieceCard
                              key={piece.key}
                              piece={piece}
                              now={now}
                              multiEnv={multiEnv}
                              thread={thread}
                            />
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </section>
                );
              })}
            </div>
          </section>
        ) : map.waitingOnYou.length === 0 && !map.loading ? (
          <p className="text-xs text-muted-foreground">
            Xwing environments, active branches, delegated work, and recent landings will appear
            here.
          </p>
        ) : null}

        {map.idleTrees.length > 0 ? (
          <section aria-label="Idle trees" className="space-y-1.5">
            <h3 className="font-semibold">Idle trees</h3>
            <ul className="space-y-1 text-xs">
              {map.idleTrees.map((lane) => (
                <li key={lane.key}>
                  <ThreadLink title={lane.title} thread={lane.lead} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {map.loading || map.degraded.length > 0 || map.unreachable.length > 0 ? (
          <div className="space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
            {map.loading ? <p>Updating work map…</p> : null}
            {map.degraded.map((entry) => (
              <p key={`${entry.environmentId}:${entry.detail}`}>{entry.detail}</p>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
