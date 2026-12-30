import { useClientSettings } from "~/hooks/useSettings";
import { formatShortTimestamp } from "~/timestampFormat";
import { ExactTime } from "~/components/ExactTime";
import { useAtomValue } from "@effect/atom-react";
import type { ThroughputBucket, ThroughputNotMeasured, ThroughputSummary } from "@weave/contracts";
import { RefreshCwIcon } from "lucide-react";
import { use, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { RelativeTime } from "../../components/RelativeTime";
import { WorkspaceContentVisible } from "../../components/WorkspaceTitlebar";
import { Button } from "../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { useProjects, useThreadShell } from "../../state/entities";
import { useEnvironment, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { throughputSummary } from "../../state/throughput";
import { useGlobalViewEnvironmentId } from "../globalViewEnvironment";
import type { ViewLayout, ViewTarget } from "../viewRegistry";
import {
  THROUGHPUT_REFRESH_MS,
  canRefreshManually,
  createVisibleRefresher,
  formatCores,
  formatDurationMs,
  formatRate,
  gatesWindowLabel,
  isStale,
  landingsNote,
  throughputHeadline,
  throughputQueryEnabled,
  waitedOverFiveMinutes,
} from "./throughput.logic";

type Section = ThroughputSummary[Exclude<keyof ThroughputSummary, "generatedAt">];

const subscribeVisibility = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};
const documentVisible = () => document.visibilityState === "visible";

/** Whether the page is on screen; a hidden tab holds no query. */
function useDocumentVisible() {
  return useSyncExternalStore(subscribeVisibility, documentVisible, () => true);
}

/** Refetches every minute while mounted and visible; stops while hidden or covered. */
function useVisibleRefresh(refresh: () => void, visible: boolean) {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Keeps a refresh timer and the page's visibility listener in step with the mounted view.
  useEffect(() => {
    if (!visible) return;
    const refresher = createVisibleRefresher({
      intervalMs: THROUGHPUT_REFRESH_MS,
      isVisible: () => visible && documentVisible(),
      now: () => Date.now(),
      refresh,
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: (timer) => window.clearTimeout(timer as number),
    });
    refresher.start();
    document.addEventListener("visibilitychange", refresher.visibilityChanged);
    return () => {
      refresher.stop();
      document.removeEventListener("visibilitychange", refresher.visibilityChanged);
    };
  }, [refresh, visible]);
}

export function ThroughputView({
  target,
  layout,
  width,
}: {
  readonly target: ViewTarget;
  readonly layout: ViewLayout;
  readonly width: number;
}) {
  const environmentId = useGlobalViewEnvironmentId(target.threadRef);
  const environment = useEnvironment(environmentId);
  // A server's label defaults to its host name, so it shows only when there are servers to tell apart.
  const severalEnvironments = useEnvironments().environments.length > 1;
  const permitted = useAtomValue(throughputSummary.permissionAtom(environmentId));
  const documentIsVisible = useDocumentVisible();
  const hostVisible = use(WorkspaceContentVisible);
  const visible = documentIsVisible && hostVisible;
  const shell = useThreadShell(target.threadRef);
  const projects = useProjects();
  const projectId =
    shell?.projectId ??
    projects.find((project) => project.environmentId === environmentId && !project.isScratch)?.id;
  const [lastManualRefresh, setLastManualRefresh] = useState<number | null>(null);
  const enabled = throughputQueryEnabled({ permitted, visible, environmentId });
  const query = useEnvironmentQuery(
    enabled && environmentId !== null
      ? throughputSummary({
          environmentId,
          input: projectId === undefined ? {} : { projectId },
        })
      : null,
  );
  useVisibleRefresh(query.refresh, enabled);
  const summary = query.data;
  // Three tile columns need room; a full page on a phone still gets two.
  const full = layout === "full" && width >= 640;
  const refreshNow = () => {
    const now = Date.now();
    if (!canRefreshManually(lastManualRefresh, now)) return;
    setLastManualRefresh(now);
    query.refresh();
  };

  return (
    <section aria-label="Throughput" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-col gap-4 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-muted-foreground text-xs">
              {severalEnvironments && environment ? environment.label : "This server"}
            </p>
            <p className="font-medium text-base">
              {summary
                ? throughputHeadline(summary)
                : !permitted
                  ? "This connection cannot read the server's diagnostics."
                  : query.error
                    ? "The summary could not be loaded."
                    : "Reading this machine…"}
            </p>
          </div>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-label="Refresh throughput"
                  variant="ghost"
                  size="icon-sm"
                  disabled={!permitted || query.isPending}
                  onClick={refreshNow}
                />
              }
            >
              <RefreshCwIcon className={cn(query.isPending && "motion-safe:animate-spin")} />
            </TooltipTrigger>
            <TooltipPopup>
              Refresh, at most every few seconds. It also refreshes every minute while shown.
            </TooltipPopup>
          </Tooltip>
        </div>
        {summary ? <ThroughputSections summary={summary} full={full} width={width} /> : null}
        <p className="text-muted-foreground text-xs">
          Load history is not measured yet. Other machines: not in this version.
        </p>
      </div>
    </section>
  );
}

const jobs = (count: number) => `${count} ${count === 1 ? "job" : "jobs"}`;

function ThroughputSections({
  summary,
  full,
  width,
}: {
  readonly summary: ThroughputSummary;
  readonly full: boolean;
  readonly width: number;
}) {
  const { machine, scheduler, cpuShare, gates, landings, controllerCpu, dispatch } = summary;
  const at = summary.generatedAt;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const tileGrid = cn("grid gap-2", full ? "grid-cols-3" : "grid-cols-2");
  return (
    <>
      <Block title="Machine" section={machine} generatedAt={at}>
        {machine.status === "measured" ? (
          <div className={tileGrid}>
            <Tile
              label="Load, 1 min"
              value={machine.data.load1.toFixed(1)}
              note={`on ${machine.data.cores} cores`}
              alert={machine.data.load1 > machine.data.cores}
            />
            <Tile
              label="Busy cores"
              value={
                machine.data.busyCores === null
                  ? "Not measured"
                  : formatCores(machine.data.busyCores)
              }
              note="this server's own sample over one second"
            />
          </div>
        ) : null}
      </Block>

      <Block title="Scheduler" section={scheduler} generatedAt={at} keepChildren>
        <div className={tileGrid}>
          {cpuShare.status === "measured" ? (
            <Tile
              label="Outside the scheduler"
              value={`${Math.round(cpuShare.data.share * 100)}%`}
              note={`Sparkwing's estimate of CPU outside admitted jobs: ${formatCores(cpuShare.data.externalCores)} of ${formatCores(cpuShare.data.admittedCores + cpuShare.data.externalCores)} cores`}
              age={cpuShare}
              generatedAt={at}
            />
          ) : (
            <NotMeasuredTile label="Outside the scheduler" section={cpuShare} generatedAt={at} />
          )}
          {scheduler.status === "measured" ? (
            <>
              <Tile
                label="Used by admitted jobs"
                value={`${formatCores(scheduler.data.admittedCores)} cores`}
                note={`CPU when Sparkwing last sampled them${scheduler.data.admittedMeasured ? "" : "; some not yet sampled"}`}
              />
              <Tile
                label="Reserved by leases"
                value={`${formatCores(scheduler.data.heldCores)} cores`}
                note={`of ${formatCores(scheduler.data.capacityCores)} Sparkwing may admit`}
              />
              <Tile
                label="Waiting"
                value={String(scheduler.data.waiting)}
                note={
                  scheduler.data.waiting === 1
                    ? "job waiting for admission"
                    : "jobs waiting for admission"
                }
              />
            </>
          ) : null}
        </div>
      </Block>

      <Block title="Admitted jobs" section={gates} generatedAt={at}>
        {gates.status === "measured" ? (
          <>
            <p className="text-muted-foreground text-xs">{gatesWindowLabel(gates.data)}</p>
            <div className={tileGrid}>
              <Tile label="Admitted" value={String(gates.data.admitted)} note="jobs" />
              <Tile
                label="Wait"
                value={
                  gates.data.waitP50Ms === null ? "None" : formatDurationMs(gates.data.waitP50Ms)
                }
                note={
                  gates.data.waitP90Ms === null
                    ? "median"
                    : `median; 90th percentile ${formatDurationMs(gates.data.waitP90Ms)}`
                }
              />
              <Tile label="Waited over 5 min" {...waitedOverFiveMinutes(gates.data)} />
              <Tile
                label="Run time"
                value={
                  gates.data.runP50Ms === null ? "None" : formatDurationMs(gates.data.runP50Ms)
                }
                note={
                  gates.data.runP90Ms === null
                    ? `median of ${gates.data.finished} finished`
                    : `median of ${gates.data.finished} finished; 90th percentile ${formatDurationMs(gates.data.runP90Ms)}`
                }
              />
            </div>
          </>
        ) : null}
      </Block>

      <Block title="Landings" section={landings} generatedAt={at}>
        {landings.status === "measured" ? (
          <>
            <p className="text-muted-foreground text-xs">
              {landings.data.projectTitle}, per hour over the last 24 hours
            </p>
            <ColumnChart
              buckets={landings.data.perHour}
              // The view's horizontal padding; the chart draws at its real width so text keeps its size.
              width={Math.max(200, width - 24)}
              unit="updates"
              first="24 h ago"
              last="now"
              periodLabel={(bucket) =>
                formatShortTimestamp(new Date(bucket.startAt).toISOString(), timestampFormat)
              }
            />
            <p className="text-sm">
              {landings.data.perDay.at(-1)?.count ?? 0} today;{" "}
              {landings.data.perDay.reduce((sum, bucket) => sum + (bucket.count ?? 0), 0)} in{" "}
              {landings.data.perDay.filter((bucket) => bucket.count !== null).length} days.
            </p>
            {landings.data.perHour.some((bucket) => bucket.count === null) ||
            landings.data.perDay.some((bucket) => bucket.count === null) ? (
              <p className="text-muted-foreground text-xs">
                This checkout's history of the branch starts at{" "}
                <ExactTime at={landings.data.measuredSince} />; earlier periods are not measured and
                the period holding that moment is partial.
              </p>
            ) : null}
            <p className="text-muted-foreground text-xs">{landingsNote(landings.data)}</p>
          </>
        ) : null}
      </Block>

      <Block title="Scheduler's controller" section={controllerCpu} generatedAt={at} keepChildren>
        <div className={tileGrid}>
          {controllerCpu.status === "measured" ? (
            <Tile
              label="CPU"
              value={`${formatCores(controllerCpu.data.cores)} cores`}
              note={`${Math.round(controllerCpu.data.share * 100)}% of the machine, over one second`}
            />
          ) : (
            <NotMeasuredTile label="CPU" section={controllerCpu} generatedAt={at} />
          )}
          {dispatch.status === "measured" ? (
            <Tile
              label="Dispatch, 15 min"
              value={`${formatRate(dispatch.data.perMinute)} a minute`}
              note={`${jobs(dispatch.data.grants)} admitted${
                scheduler.status === "measured"
                  ? `; ${jobs(scheduler.data.waiting)} waiting for admission when the queue was read`
                  : ""
              }`}
              age={dispatch}
              generatedAt={at}
            />
          ) : (
            <NotMeasuredTile label="Dispatch, 15 min" section={dispatch} generatedAt={at} />
          )}
          <LatencyTile
            label="API latency, 15 min"
            section={summary.controllerLatency15m}
            generatedAt={at}
          />
          <LatencyTile
            label="API latency, 24 h"
            section={summary.controllerLatency24h}
            generatedAt={at}
          />
        </div>
      </Block>
    </>
  );
}

/** A section's heading with its source and age, and "not measured" in place of numbers. */
function Block({
  title,
  section,
  generatedAt,
  keepChildren,
  children,
}: {
  readonly title: string;
  readonly section: Section;
  readonly generatedAt: number;
  /** The children show their own "not measured" parts, so the block keeps them. */
  readonly keepChildren?: true;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="font-medium text-sm">{title}</h3>
        <SectionAge section={section} generatedAt={generatedAt} />
      </div>
      {section.status === "not-measured" && !keepChildren ? (
        <NotMeasured section={section} />
      ) : (
        children
      )}
    </div>
  );
}

/** Where a number came from and how old it is, marked stale when it was old at answer time. */
function SectionAge({
  section,
  generatedAt,
}: {
  readonly section: Section;
  readonly generatedAt: number;
}) {
  const at = new Date(section.measuredAt);
  const stale = isStale(section, generatedAt);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn("text-xs", stale ? "text-warning-foreground" : "text-muted-foreground")}
          />
        }
      >
        {section.source}, <RelativeTime timestamp={at.toISOString()} />
        {stale ? ", stale" : ""}
      </TooltipTrigger>
      <TooltipPopup>
        Read <ExactTime at={section.measuredAt} />
      </TooltipPopup>
    </Tooltip>
  );
}

function NotMeasured({ section }: { readonly section: ThroughputNotMeasured }) {
  return (
    <p className="rounded-md border border-dashed px-2.5 py-2 text-sm">
      <span className="font-medium">Not measured.</span>{" "}
      <span className="text-muted-foreground">{section.detail}</span>
    </p>
  );
}

function Tile({
  label,
  value,
  note,
  alert,
  age,
  generatedAt,
}: {
  readonly label: string;
  readonly value: string;
  readonly note: string;
  readonly alert?: boolean;
  /** A source other than the block's, whose own age the tile then shows. */
  readonly age?: Section;
  readonly generatedAt?: number;
}) {
  return (
    <div className="flex min-w-0 flex-col rounded-md border bg-card px-2.5 py-2">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span
        className={cn("font-semibold text-lg tabular-nums", alert && "text-destructive-foreground")}
      >
        {value}
      </span>
      <span className="text-muted-foreground text-xs">{note}</span>
      {age && generatedAt !== undefined ? (
        <SectionAge section={age} generatedAt={generatedAt} />
      ) : null}
    </div>
  );
}

function NotMeasuredTile({
  label,
  section,
  generatedAt,
}: {
  readonly label: string;
  readonly section: ThroughputNotMeasured;
  readonly generatedAt: number;
}) {
  return (
    <div className="flex min-w-0 flex-col rounded-md border border-dashed px-2.5 py-2">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="font-medium text-sm">Not measured</span>
      <span className="text-muted-foreground text-xs">{section.detail}</span>
      <SectionAge section={section} generatedAt={generatedAt} />
    </div>
  );
}

function LatencyTile({
  label,
  section,
  generatedAt,
}: {
  readonly label: string;
  readonly section: ThroughputSummary["controllerLatency15m"];
  readonly generatedAt: number;
}) {
  if (section.status === "not-measured") {
    return <NotMeasuredTile label={label} section={section} generatedAt={generatedAt} />;
  }
  const { meanMs, p90Ms, requests, windowMs } = section.data;
  return (
    <Tile
      label={label}
      value={formatDurationMs(meanMs)}
      note={`mean; 90th percentile ${formatDurationMs(p90Ms)}; ${requests} requests over ${formatDurationMs(windowMs)} of the log`}
      age={section}
      generatedAt={generatedAt}
    />
  );
}

const CHART_HEIGHT = 96;
const AXIS_WIDTH = 28;
const BAR_GAP = 2;

/** One series of counts as columns on one labelled axis, with a table any reader can open. */
function ColumnChart({
  width,
  buckets,
  unit,
  first,
  last,
  periodLabel,
}: {
  readonly width: number;
  readonly buckets: ReadonlyArray<ThroughputBucket>;
  readonly unit: string;
  readonly first: string;
  readonly last: string;
  readonly periodLabel: (bucket: ThroughputBucket) => string;
}) {
  const [hovered, setHovered] = useState<ThroughputBucket | null>(null);
  const peak = Math.max(0, ...buckets.map((bucket) => bucket.count ?? 0));
  // The axis tops out at the peak, or at 1 for an empty day so columns stay at the baseline.
  const max = Math.max(1, peak);
  const plotWidth = width - AXIS_WIDTH;
  const step = plotWidth / Math.max(1, buckets.length);
  const barWidth = Math.max(1, step - BAR_GAP);
  const total = buckets.reduce((sum, bucket) => sum + (bucket.count ?? 0), 0);
  return (
    <figure className="flex flex-col gap-1" onPointerLeave={() => setHovered(null)}>
      <svg
        role="img"
        aria-label={`${total} ${unit} in the last ${buckets.length} hours; most in one hour: ${peak}`}
        width={width}
        height={CHART_HEIGHT + 14}
        viewBox={`0 0 ${width} ${CHART_HEIGHT + 14}`}
        className="overflow-visible"
      >
        <text x={AXIS_WIDTH - 6} y={8} textAnchor="end" className="fill-muted-foreground text-3xs">
          {max}
        </text>
        <text
          x={AXIS_WIDTH - 6}
          y={CHART_HEIGHT}
          textAnchor="end"
          className="fill-muted-foreground text-3xs"
        >
          0
        </text>
        <line
          x1={AXIS_WIDTH}
          x2={width}
          y1={CHART_HEIGHT}
          y2={CHART_HEIGHT}
          className="stroke-border"
        />
        {buckets.map((bucket, index) => {
          const x = AXIS_WIDTH + index * step + BAR_GAP / 2;
          if (bucket.count === null) {
            return (
              <line
                key={bucket.startAt}
                x1={x}
                x2={x + barWidth}
                y1={CHART_HEIGHT - 1}
                y2={CHART_HEIGHT - 1}
                strokeDasharray="2 2"
                className="stroke-muted-foreground"
              />
            );
          }
          const height = (bucket.count / max) * (CHART_HEIGHT - 12);
          return (
            <rect
              key={bucket.startAt}
              x={x}
              y={CHART_HEIGHT - height}
              width={barWidth}
              height={height}
              rx={Math.min(2, barWidth / 2)}
              className="fill-primary"
            />
          );
        })}
        {buckets.map((bucket, index) => (
          <rect
            key={`hit-${bucket.startAt}`}
            x={AXIS_WIDTH + index * step}
            y={0}
            width={step}
            height={CHART_HEIGHT}
            className="fill-transparent"
            onPointerEnter={() => setHovered(bucket)}
          />
        ))}
        <text x={AXIS_WIDTH} y={CHART_HEIGHT + 12} className="fill-muted-foreground text-3xs">
          {first}
        </text>
        <text
          x={width}
          y={CHART_HEIGHT + 12}
          textAnchor="end"
          className="fill-muted-foreground text-3xs"
        >
          {last}
        </text>
      </svg>
      <p aria-hidden className="min-h-4 text-muted-foreground text-xs tabular-nums">
        {hovered === null
          ? `Most in one hour: ${peak}. Point at a column, or open the table, to read it.`
          : `${periodLabel(hovered)}: ${hovered.count === null ? "not measured" : `${hovered.count} ${unit}`}`}
      </p>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Table of {unit} per hour</summary>
        <table className="mt-1 tabular-nums">
          <tbody>
            {buckets.map((bucket) => (
              <tr key={bucket.startAt}>
                <th scope="row" className="pe-3 text-start font-normal text-muted-foreground">
                  {periodLabel(bucket)}
                </th>
                <td>{bucket.count === null ? "not measured" : bucket.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
