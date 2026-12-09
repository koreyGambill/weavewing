import { minuteTickMs } from "@weave/client-runtime/clock";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationReadScope,
  ThreadId,
  type ScopedThreadRef,
  type ThreadTimeline,
  type ThreadTimelineRelation,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { formatDuration } from "@weave/shared/orchestrationTiming";
import { ChartGanttIcon, ZoomInIcon } from "lucide-react";
import { useState, type PointerEvent } from "react";
import { useNowMinute } from "../hooks/useNowMinute";
import { tickTextContent } from "../lib/tickTextContent";
import { cn } from "../lib/utils";
import { useQuietThreadProjection, useQuietThreadShells } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { threadTimelineGet } from "../state/threadInsights";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  availableZooms,
  groupTimelineBars,
  layoutTimeline,
  runEnd,
  summarizeTimeline,
  type TimelineBar,
} from "./threadTimeline.logic";
import { CheckedLabel, ToolFilterMenuTrigger } from "./ToolFilterMenuTrigger";
import { DelegateRoleChip } from "./chat/DelegateRoleChip";
import { matchesToolFilter } from "./threadToolFilters.logic";
import { ThreadGlyph } from "./ThreadGlyph";
import {
  formatSideToolTime,
  SideToolCopyButton,
  SideToolEmpty,
  SideToolStrip,
  SideToolTable,
  SideToolTime,
  SideToolUtcToggle,
  useSideToolCopy,
  useSideToolPreferences,
} from "./SideToolFrame";
import { Button } from "./ui/button";
import { MiddleTruncate } from "./ui/middle-truncate";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const RELATIONS: ReadonlyArray<{ relation: ThreadTimelineRelation; label: string; fill: string }> =
  [
    { relation: "self", label: "This thread", fill: "bg-primary" },
    { relation: "delegate", label: "Delegate", fill: "bg-emerald-500" },
    { relation: "subagent", label: "Subagent", fill: "bg-fuchsia-500" },
    { relation: "side-chat", label: "Side chat", fill: "bg-amber-500" },
  ];
const fillOf = (relation: ThreadTimelineRelation) =>
  RELATIONS.find((entry) => entry.relation === relation)?.fill ?? "bg-primary";

function barClass(bar: TimelineBar, relation: ThreadTimelineRelation) {
  switch (bar.status) {
    case "failed":
      return "bg-destructive";
    case "interrupted":
      return cn(fillOf(relation), "opacity-40");
    case "cancelled":
    case "rolled_back":
      return "bg-muted-foreground/40";
    default:
      return fillOf(relation);
  }
}

const STATUS_LABEL: Partial<Record<string, string>> = {
  completed: "Completed",
  running: "Running",
  waiting: "Waiting",
  starting: "Starting",
  failed: "Failed",
  interrupted: "Interrupted",
  cancelled: "Cancelled",
  rolled_back: "Rolled back",
};

type Hover = { readonly run: number; readonly element: HTMLElement };

/** Activity for the selected thread and its child threads. */
export function ThreadTimelineView({ threadRef }: { threadRef: ScopedThreadRef }) {
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    canRead
      ? threadTimelineGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const timeline = query.data;
  if (!canRead) return <SideToolEmpty>This connection cannot read runs.</SideToolEmpty>;
  if (query.error && !timeline) return <SideToolEmpty>{query.error}</SideToolEmpty>;
  if (!timeline) return <SideToolEmpty>Loading runs…</SideToolEmpty>;
  return (
    <TimelineChart
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
      timeline={timeline}
      answeredAt={query.dataUpdatedAt}
    />
  );
}

function TimelineChart({
  threadRef,
  timeline,
  answeredAt,
}: {
  threadRef: ScopedThreadRef;
  timeline: ThreadTimeline;
  /** When this answer arrived; it can be later than the minute tick, which a just-started run is. */
  answeredAt: number;
}) {
  const now = Math.max(minuteTickMs(useNowMinute()), answeredAt);
  const [zoom, onZoom] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [relationFilter, setRelationFilter] = useState("all");
  const utc = useSideToolPreferences((preferences) => preferences.utc);
  const setUtc = useSideToolPreferences((preferences) => preferences.setUtc);
  const { copy, isCopied } = useSideToolCopy();
  const shells = useQuietThreadShells();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const shellsById = new Map(
    shells
      .filter((shell) => shell.environmentId === threadRef.environmentId)
      .map((shell) => [shell.id, shell]),
  );
  const projectedRoles = new Map(
    projection?.subagents.flatMap((subagent) =>
      subagent.childThreadId && subagent.delegateRole && !subagent.remoteChild
        ? [[subagent.childThreadId, subagent.delegateRole] as const]
        : [],
    ),
  );
  const navigate = useNavigate();
  const [hover, setHover] = useState<Hover | null>(null);
  const whole = layoutTimeline(timeline, { now, windowMs: null });
  const zooms = availableZooms(whole.spanMs);
  const windowMs = zooms.some((option) => option.ms === zoom) ? zoom : null;
  const layout = windowMs === null ? whole : layoutTimeline(timeline, { now, windowMs });
  const live = timeline.runs.some((run) => run.durationMs === null);
  const time = (ms: number) => formatSideToolTime(ms, utc);
  const rows = layout.lanes.flatMap((lane) => {
    const id = ThreadId.make(lane.threadId);
    const shell = shellsById.get(id);
    const role = shell?.delegateRole ?? projectedRoles.get(id);
    const relation =
      lane.relation === "self" && (shell?.delegatedFrom || role)
        ? "delegate"
        : lane.relation === "self" && shell?.lineage.relationshipToParent === "subagent"
          ? "subagent"
          : lane.relation;
    const label = RELATIONS.find((entry) => entry.relation === relation)?.label;
    if (relationFilter !== "all" && relationFilter !== relation) return [];
    return Array.from(groupTimelineBars(lane.bars, timeline), ([model, bars]) => ({
      lane,
      role,
      model,
      bars,
      relation,
      label,
      seed: shell?.glyphSeed,
    })).filter(({ model }) => matchesToolFilter([lane.title, role, label, model], search));
  });
  const threadOf = (lane: number) =>
    scopeThreadRef(
      threadRef.environmentId,
      ThreadId.make(timeline.lanes[lane]?.threadId ?? threadRef.threadId),
    );
  const runAt = (target: EventTarget) => {
    const element = target instanceof Element ? target.closest<HTMLElement>("[data-run]") : null;
    const run = Number(element?.dataset.run);
    return element && Number.isInteger(run) ? { element, run } : null;
  };
  const onPointerOver = (event: PointerEvent) => {
    const found = runAt(event.target);
    if (!found) return setHover(null);
    if (hover?.run !== found.run) setHover({ run: found.run, element: found.element });
  };
  const showRows = timeline.runs.length > 0 && rows.length > 0;
  const zoomOptions = zooms.length ? (
    <MenuGroup>
      <MenuGroupLabel>Time window</MenuGroupLabel>
      <MenuRadioGroup
        value={String(windowMs ?? "all")}
        onValueChange={(next) => onZoom(next === "all" ? null : Number(next))}
      >
        <MenuRadioItem value="all">
          <CheckedLabel>Whole thread</CheckedLabel>
        </MenuRadioItem>
        {zooms.map((option) => (
          <MenuRadioItem key={option.ms} value={String(option.ms)}>
            <CheckedLabel>{option.label}</CheckedLabel>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </MenuGroup>
  ) : null;

  return (
    <div className="@container/side-tool min-w-0 space-y-2 text-xs">
      <SideToolStrip
        name="Activity"
        summary={
          <p className="truncate text-muted-foreground tabular-nums">
            Wall{" "}
            <span
              ref={tickTextContent(
                (ms) => formatSpan(summarizeTimeline(timeline, ms).wallMs),
                live,
              )}
            />
            {" · Agent "}
            <span
              ref={tickTextContent(
                (ms) => formatSpan(summarizeTimeline(timeline, ms).agentMs),
                live,
              )}
            />
            {" · "}
            {timeline.totals.runs.toLocaleString()} {timeline.totals.runs === 1 ? "run" : "runs"}
          </p>
        }
        search={{ label: "Search runs", value: search, onChange: setSearch }}
        filter={
          <Menu>
            <ToolFilterMenuTrigger label="Filter runs" active={relationFilter !== "all"} />
            <MenuPopup align="end">
              <MenuRadioGroup
                value={relationFilter}
                onValueChange={(value) => setRelationFilter(String(value))}
              >
                <MenuRadioItem value="all">
                  <CheckedLabel>All runs</CheckedLabel>
                </MenuRadioItem>
                {RELATIONS.map(({ relation, label }) => (
                  <MenuRadioItem key={relation} value={relation}>
                    <CheckedLabel>{label}</CheckedLabel>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        }
        actions={
          <>
            <SideToolUtcToggle utc={utc} onChange={setUtc} />
            {zooms.length ? (
              <Menu>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <MenuTrigger
                        render={
                          <Button
                            variant={windowMs === null ? "ghost" : "secondary"}
                            size="icon-sm"
                            aria-label="Time window"
                          />
                        }
                      />
                    }
                  >
                    <ZoomInIcon />
                  </TooltipTrigger>
                  <TooltipPopup>Time window</TooltipPopup>
                </Tooltip>
                <MenuPopup align="end">{zoomOptions}</MenuPopup>
              </Menu>
            ) : null}
          </>
        }
        overflowActions={
          <>
            <MenuCheckboxItem checked={utc} onCheckedChange={setUtc}>
              Show times in UTC
            </MenuCheckboxItem>
            {zoomOptions}
          </>
        }
      />
      {showRows ? (
        <SideToolTable
          label="Thread activity"
          className="[&_[data-column=run]]:w-[clamp(7rem,34cqw,21rem)] [&_[data-column=role]]:hidden @min-[480px]/side-tool:[&_[data-column=role]]:table-cell [&_[data-column=role]]:w-px [&_[data-column=model]]:w-px [&_[data-column=actions]]:w-12"
          headings={{
            run: "Run",
            role: "Role",
            model: "Model",
            timeline: (
              <>
                <div className="truncate [contain:inline-size] @min-[740px]/side-tool:hidden">
                  {utc ? "UTC timeline" : "Timeline"}
                </div>
                <div className="hidden justify-between gap-2 tabular-nums @min-[740px]/side-tool:flex">
                  <SideToolTime value={layout.start} utc={utc} />
                  {utc ? <span>UTC</span> : null}
                  {time(layout.end) === time(layout.start) ? (
                    `+${formatDuration(layout.spanMs)}`
                  ) : (
                    <SideToolTime value={layout.end} utc={utc} />
                  )}
                </div>
              </>
            ),
            actions: <span className="sr-only">Actions</span>,
          }}
        >
          {rows.map(({ lane, role, model, bars, relation, label, seed }) => {
            const key = `${lane.lane}:${model}`;
            const title = lane.title || "Untitled thread";
            const route = {
              to: "/$environmentId/$threadId" as const,
              params: buildThreadRouteParams(threadOf(lane.lane)),
            };
            return (
              <tr key={key}>
                <td data-column="run">
                  <div
                    className="flex min-w-0 items-start gap-1.5 [contain:inline-size]"
                    style={{ paddingLeft: `${Math.min(lane.depth, 4) * 4}px` }}
                  >
                    <ThreadGlyph threadId={lane.threadId} seed={seed} className="size-4" />
                    <div className="min-w-0">
                      <Link
                        {...route}
                        aria-label={title}
                        className="block whitespace-nowrap font-medium hover:underline focus-visible:underline"
                      >
                        <MiddleTruncate value={title} tail={0} />
                      </Link>
                      <div className="flex min-w-0 items-center gap-1 text-3xs text-muted-foreground">
                        {relation !== "self" ? <span className="truncate">{label}</span> : null}
                        {role ? (
                          <div className="min-w-0 @min-[480px]/side-tool:hidden">
                            <DelegateRoleChip role={role} />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </td>
                <td data-column="role" className="text-muted-foreground">
                  <div className="max-w-[min(6rem,16cqw)] truncate">
                    <DelegateRoleChip role={role} />
                    {role ? null : "–"}
                  </div>
                </td>
                <td className="text-muted-foreground">
                  <div className="max-w-[clamp(3.5rem,18cqw,7rem)] whitespace-nowrap">
                    <MiddleTruncate value={model || "–"} tail={0} />
                  </div>
                </td>
                <td>
                  <div
                    className="relative h-2 overflow-hidden rounded-sm bg-muted/50"
                    onPointerOver={onPointerOver}
                    onPointerLeave={() => setHover(null)}
                    onClick={(event) => {
                      if (runAt(event.target)) void navigate(route);
                    }}
                  >
                    {bars.map((bar) => (
                      <BarMark key={bar.run} bar={bar} relation={relation} />
                    ))}
                  </div>
                </td>
                <td>
                  <SideToolCopyButton
                    label={`Copy activity: ${title}${model ? `, ${model}` : ""}`}
                    tooltip="Copy activity"
                    copied={isCopied(key)}
                    onCopy={() =>
                      copy([title, label, role, model].filter(Boolean).join(" · "), key)
                    }
                  />
                </td>
              </tr>
            );
          })}
        </SideToolTable>
      ) : (
        <SideToolEmpty icon={<ChartGanttIcon />}>
          {timeline.runs.length
            ? "No runs match."
            : "Runs of this thread and its delegates appear here."}
        </SideToolEmpty>
      )}
      {layout.hiddenLanes > 0 || layout.omittedRuns > 0 ? (
        <p className="text-3xs text-muted-foreground">
          {[
            layout.hiddenLanes > 0 ? `${layout.hiddenLanes} quieter threads not shown` : null,
            layout.omittedRuns > 0 ? `${layout.omittedRuns} older runs not drawn` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {showRows ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 px-2 pb-1 text-3xs text-muted-foreground">
          {[
            ...RELATIONS.map(({ label, fill }) => [label, fill] as const),
            ["Failed", "bg-destructive"] as const,
            ["Stopped", "bg-muted-foreground/40"] as const,
          ].map(([label, fill]) => (
            <li key={label} className="flex items-center gap-1">
              <span className={cn("size-2 rounded-xs", fill)} />
              {label}
            </li>
          ))}
        </ul>
      ) : null}
      <Tooltip open={hover !== null} onOpenChange={(open) => (open ? undefined : setHover(null))}>
        {hover ? (
          <TooltipPopup anchor={hover.element} side="bottom">
            <RunDetails
              timeline={timeline}
              run={hover.run}
              time={(ms) => `${time(ms)}${utc ? " UTC" : ""}`}
            />
          </TooltipPopup>
        ) : null}
      </Tooltip>
    </div>
  );
}

function BarMark({ bar, relation }: { bar: TimelineBar; relation: ThreadTimelineRelation }) {
  return (
    <>
      {bar.queueWidth > 0 ? (
        <span
          className="absolute top-1/2 h-px bg-muted-foreground/50"
          style={{ left: `${bar.queueLeft}%`, width: `${bar.queueWidth}%` }}
        />
      ) : null}
      <span
        data-run={bar.run}
        className={cn(
          "absolute inset-y-0 min-w-0.5 cursor-pointer rounded-xs",
          barClass(bar, relation),
          bar.open && "rounded-r-none border-r-2 border-foreground",
        )}
        style={{ left: `min(${bar.left}%, 100% - 2px)`, width: `${bar.width}%` }}
      />
    </>
  );
}

function RunDetails({
  timeline,
  run: index,
  time,
}: {
  timeline: ThreadTimeline;
  run: number;
  time: (ms: number) => string;
}) {
  const run = timeline.runs[index];
  if (!run) return null;
  return (
    <div className="space-y-0.5">
      <p className="font-medium">{timeline.lanes[run.lane]?.title || "Untitled thread"}</p>
      <p className="text-muted-foreground">
        Run {run.ordinal} · {timeline.models[run.model] || "Unknown model"}
      </p>
      <p
        ref={tickTextContent(
          (ms) =>
            `${STATUS_LABEL[run.status] ?? run.status} · ${formatDuration(runEnd(run, ms) - run.startedAt)}${run.durationMs === null ? " so far" : ""}`,
          run.durationMs === null,
        )}
      />
      <p className="text-muted-foreground">
        Started {time(run.startedAt)}
        {run.queuedMs >= 1000 ? ` after ${formatDuration(run.queuedMs)} queued` : ""}
      </p>
    </div>
  );
}

function formatSpan(ms: number) {
  if (ms < 60_000) return formatDuration(ms);
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m`;
  if (hours >= 48)
    return hours % 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours / 24}d`;
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}
