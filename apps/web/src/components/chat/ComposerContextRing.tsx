import {
  composerContextReading,
  contextBreakdown,
  contextReadingAttribution,
  type ContextWindowSnapshot,
  deriveLatestContextWindowSnapshot,
  latestProviderTurnContextBreakdown,
  latestProviderTurnTokenUsage,
} from "@weave/client-runtime/state/context-window";
import type {
  ModelSelection,
  ProviderInstanceId,
  OrchestrationV2AppThread,
  ProviderTurnContextBreakdown,
  ScopedThreadRef,
  ServerProvider,
} from "@weave/contracts";
import type { UnifiedSettings } from "@weave/contracts/settings";
import { formatContextWindowTokens, formatCount, formatUsd } from "@weave/shared/usageFormat";
import type { ThreadApiCost } from "@weave/client-runtime/state/thread-cost";
import { GaugeIcon } from "lucide-react";
import { type ComponentProps, useId } from "react";

import { formatFullTimestamp } from "../../timestampFormat";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { cn } from "../../lib/utils";
import { useQuietThreadProjection, useQuietThreadVisibleTurnItems } from "../../state/entities";
import { Button } from "../ui/button";
import { ComposerChatReplay } from "./ComposerChatReplay";
import { ComposerCompaction } from "./ComposerCompaction";
import { ComposerLocalArea } from "./ComposerLocalArea";
import { useComposerLocalArea, useComposerQuickLookAvailable } from "./composerLocalAreaState";
import { ComposerQuickLookPortal } from "./ComposerQuickLookPortal";
import {
  CONTEXT_TOOLS_TAB,
  ThreadToolsPanel,
  type ThreadToolsSource,
  useThreadToolsSource,
} from "./ComposerToolsControl";
import { ComposerControl } from "./ComposerControl";
import { ComposerContextSources } from "./ComposerContextSources";
import { ComposerMeasuredContext } from "./ComposerMeasuredContext";
import { ThreadCostDetails } from "./ThreadDetailsUsage";

const CONTEXT_TABS = ["Overview", "Latest", "History", "Sources", "Handoff", "Compaction"] as const;

const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * The ring with a thread's latest usage report. It reads the reports itself, so each one that comes
 * during a turn draws the ring and not the composer around it.
 */
export function ThreadContextRing({
  detailRef,
  selection,
  providers,
  switchPending,
  ...ring
}: Omit<
  ComponentProps<typeof ComposerContextRing>,
  "usage" | "previousReading" | "attribution" | "measured"
> & {
  readonly detailRef: ScopedThreadRef | null;
  readonly selection: Pick<ModelSelection, "model" | "instanceId">;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly switchPending: boolean;
}) {
  const projection = useQuietThreadProjection(detailRef)?.projection ?? null;
  const visibleTurnItems = useQuietThreadVisibleTurnItems(detailRef);
  const turns = projection?.providerTurns ?? [];
  const threads = projection?.providerThreads ?? [];
  const thread = threads.find(({ id }) => id === projection?.thread.activeProviderThreadId);
  const report = latestProviderTurnTokenUsage(turns, projection, thread);
  const usage = deriveLatestContextWindowSnapshot(visibleTurnItems, report, thread);
  const reading = composerContextReading(usage, report, turns, threads, projection);
  return (
    <ComposerContextRing
      {...ring}
      usage={reading.usage}
      previousReading={reading.previous}
      attribution={contextReadingAttribution(reading, selection, providers, switchPending)}
      measured={latestProviderTurnContextBreakdown(turns, thread)}
    />
  );
}

/**
 * How full the context window is, opening the Context quick look with the breakdown, Compact and
 * the thread's tools. It shows before the first report too, so Context stays reachable. Static: no
 * animation.
 */
export function ComposerContextRing({
  threadRef,
  usage,
  attribution = null,
  previousReading = false,
  measured = null,
  running = false,
  cost,
  compactDisabledReason,
  providerInstanceId,
  reportingInstanceId = providerInstanceId,
  settings,
  compactionOverrides,
  onCompact,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly usage: ContextWindowSnapshot | null;
  readonly attribution?: string | null;
  readonly previousReading?: boolean;
  /** Claude's own measurement; without it the popup shows Weave's estimate. */
  readonly measured?: ProviderTurnContextBreakdown | null;
  readonly running?: boolean;
  readonly cost: ThreadApiCost | null;
  readonly compactDisabledReason: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly reportingInstanceId?: ProviderInstanceId | null;
  readonly settings: UnifiedSettings;
  readonly compactionOverrides?: OrchestrationV2AppThread["compactionOverrides"];
  readonly onCompact: () => void;
}) {
  const { open, select, close } = useComposerLocalArea(threadRef);
  const areaId = useId();
  // A draft has no quick look and nothing to report yet.
  const available = useComposerQuickLookAvailable(threadRef);
  const meter = usage === null ? null : contextBreakdown(usage);
  const percent = meter?.usedPercent ?? 0;
  const tone =
    meter?.tone === "critical"
      ? "text-destructive"
      : meter?.tone === "warning"
        ? "text-warning"
        : "text-foreground";
  const amount =
    meter === null
      ? null
      : meter.maxTokens === null
        ? formatContextWindowTokens(meter.usedTokens)
        : `${formatContextWindowTokens(meter.usedTokens)} / ${formatContextWindowTokens(meter.maxTokens)}`;
  const label =
    meter === null
      ? "Context: no usage reported yet"
      : meter.usedPercent === null
        ? `Context: ${formatContextWindowTokens(meter.usedTokens)} tokens used`
        : `Context: ${amount}, ${Math.round(meter.usedPercent)}% used`;
  if (!available) return null;
  const expanded = open?.kind === "context";
  // The meter closes Context from any tab but Tools, which the wrench opened; there it shows usage.
  const onClick = (opener: HTMLElement) => {
    if (expanded && open.tab !== CONTEXT_TOOLS_TAB) close();
    else select("context", opener);
  };
  return (
    <>
      <ComposerControl
        size="xs"
        className="gap-1.5"
        aria-label={attribution === null ? label : `${label}. ${attribution}`}
        aria-expanded={expanded}
        aria-controls={expanded ? areaId : undefined}
        data-composer-context-ring=""
        onClick={(event) => onClick(event.currentTarget)}
      >
        <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            fill="none"
            strokeWidth="2"
            className="stroke-border"
          />
          {meter === null ? null : (
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              strokeWidth="2"
              stroke="currentColor"
              strokeLinecap="round"
              strokeDasharray={`${(percent / 100) * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
              transform="rotate(-90 8 8)"
              className={tone}
            />
          )}
        </svg>
        {attribution === null ? null : (
          <span className="hidden max-w-28 truncate @lg/composer-surface:inline">
            {attribution.replace("Last reported by ", "")}
          </span>
        )}
        {amount === null ? null : (
          <span
            className={cn(
              "hidden tabular-nums @lg/composer-surface:inline",
              meter?.tone !== "normal" && tone,
            )}
          >
            {amount}
          </span>
        )}
      </ComposerControl>
      <ComposerQuickLookPortal threadRef={threadRef} kind="context">
        {(tab) => (
          <ContextQuickLook
            id={areaId}
            threadRef={threadRef}
            tab={tab}
            previousReading={previousReading || attribution !== null}
            usage={usage}
            meter={meter}
            amount={amount}
            attribution={attribution}
            tone={tone}
            measured={previousReading || attribution !== null ? null : measured}
            running={running}
            cost={cost}
            compactDisabledReason={compactDisabledReason}
            providerInstanceId={providerInstanceId}
            reportingInstanceId={reportingInstanceId}
            settings={settings}
            compactionOverrides={compactionOverrides}
            onCompact={() => {
              close();
              onCompact();
            }}
          />
        )}
      </ComposerQuickLookPortal>
    </>
  );
}

type ContextTab = (typeof CONTEXT_TABS)[number] | typeof CONTEXT_TOOLS_TAB;

/**
 * The thread's Context quick look: how full the window is and what fills it, its compaction and
 * handoff, and the thread's tools, each on its own tab.
 */
function ContextQuickLook({
  id,
  threadRef,
  tab,
  usage,
  attribution,
  previousReading,
  meter,
  amount,
  tone,
  measured,
  running,
  cost,
  compactDisabledReason,
  providerInstanceId,
  reportingInstanceId,
  settings,
  compactionOverrides,
  onCompact,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly tab: string | null;
  readonly attribution: string | null;
  readonly previousReading: boolean;
  readonly usage: ContextWindowSnapshot | null;
  readonly meter: ReturnType<typeof contextBreakdown> | null;
  readonly amount: string | null;
  readonly tone: string;
  readonly measured: ProviderTurnContextBreakdown | null;
  readonly running: boolean;
  readonly cost: ThreadApiCost | null;
  readonly compactDisabledReason: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly reportingInstanceId: ProviderInstanceId | null;
  readonly settings: UnifiedSettings;
  readonly compactionOverrides?: OrchestrationV2AppThread["compactionOverrides"];
  readonly onCompact: () => void;
}) {
  const tools = useThreadToolsSource(threadRef) ?? null;
  // Usage views need a report; without one, Overview says so and the rest wait for it.
  const tabs: ReadonlyArray<ContextTab> = [
    ...CONTEXT_TABS.filter(
      (entry) =>
        (usage !== null && !previousReading) || entry === "Overview" || entry === "Handoff",
    ),
    ...(tools === null ? [] : ([CONTEXT_TOOLS_TAB] as const)),
  ];
  const current: ContextTab = tabs.find((entry) => entry === tab) ?? "Overview";
  const { close, select } = useComposerLocalArea(threadRef);
  const openInPanel = () =>
    useThreadContextSidebarStore.getState().show("details", {
      thread: threadRef,
      section:
        current === "Handoff"
          ? "details:brief"
          : current === CONTEXT_TOOLS_TAB
            ? "details:tools"
            : "details:inspect",
    });
  return (
    <ComposerLocalArea
      threadRef={threadRef}
      id={id}
      label="Context"
      regionLabel="Context inspector"
      icon={<GaugeIcon />}
      note={
        amount === null ? null : (
          <span className="text-muted-foreground tabular-nums">
            {attribution === null ? amount : `${attribution} · ${amount}`}
          </span>
        )
      }
      tabs={{
        label: "Context views",
        value: current,
        items: tabs.map((entry) => ({
          value: entry,
          label: entry === "Latest" && running ? "Current" : entry,
        })),
      }}
      onOpenInPanel={openInPanel}
    >
      <div className={cn(current !== CONTEXT_TOOLS_TAB && "px-2 pb-2")}>
        {meter?.usedPercent != null && current !== CONTEXT_TOOLS_TAB ? (
          <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-border">
            <div
              className={cn("h-full bg-current", tone)}
              style={{ width: `${Math.min(100, meter.usedPercent)}%` }}
            />
          </div>
        ) : null}
        {previousReading && current === "Overview" ? (
          <p className="text-xs text-muted-foreground">Showing the last reported context usage.</p>
        ) : (
          <ContextTabContent
            tab={current}
            threadRef={threadRef}
            usage={usage}
            meter={meter}
            measured={measured}
            running={running}
            cost={cost}
            compactDisabledReason={compactDisabledReason}
            providerInstanceId={providerInstanceId}
            reportingInstanceId={reportingInstanceId}
            settings={settings}
            compactionOverrides={compactionOverrides}
            onCompact={onCompact}
            tools={tools}
            onApplied={close}
            onLeave={() => select(null)}
          />
        )}
      </div>
    </ComposerLocalArea>
  );
}

function ContextTabContent({
  tab,
  threadRef,
  usage,
  meter,
  measured,
  running,
  cost,
  compactDisabledReason,
  providerInstanceId,
  reportingInstanceId,
  settings,
  compactionOverrides,
  onCompact,
  tools,
  onApplied,
  onLeave,
}: {
  readonly tab: ContextTab;
  readonly threadRef: ScopedThreadRef;
  readonly usage: ContextWindowSnapshot | null;
  readonly meter: ReturnType<typeof contextBreakdown> | null;
  readonly measured: ProviderTurnContextBreakdown | null;
  readonly running: boolean;
  readonly cost: ThreadApiCost | null;
  readonly compactDisabledReason: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly reportingInstanceId: ProviderInstanceId | null;
  readonly settings: UnifiedSettings;
  readonly compactionOverrides?: OrchestrationV2AppThread["compactionOverrides"];
  readonly onCompact: () => void;
  readonly tools: ThreadToolsSource | null;
  readonly onApplied: () => void;
  /** Closes the quick look once an action opens the full view elsewhere. */
  readonly onLeave: () => void;
}) {
  if (tab === CONTEXT_TOOLS_TAB)
    return tools === null ? null : (
      <ThreadToolsPanel source={tools} measured={measured} onApplied={onApplied} />
    );
  if (tab === "Handoff")
    return (
      <>
        <p className="mb-2 text-xs text-muted-foreground">
          The thread brief records what to carry forward when handing off this thread.
        </p>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            useThreadContextSidebarStore.getState().show("details", {
              thread: threadRef,
              section: "details:brief",
            });
            onLeave();
          }}
        >
          Open thread brief
        </Button>
        <ComposerChatReplay threadRef={threadRef} settings={settings} />
      </>
    );
  if (usage === null || meter === null)
    return (
      <p className="text-xs text-muted-foreground">
        This thread has not reported context usage yet. It shows after the agent's next turn.
      </p>
    );
  switch (tab) {
    case "Overview":
      return (
        <>
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Automatic compaction</dt>
            <dd className="text-right tabular-nums">
              {measured?.autoCompactEnabled === false
                ? "Off"
                : measured?.autoCompactThreshold === undefined
                  ? "Trigger unreported"
                  : `About ${formatCount(measured.autoCompactThreshold)} tokens`}
            </dd>
          </dl>
          <ComposerContextSources
            threadRef={threadRef}
            section="overview"
            usedTokens={meter.usedTokens}
            measured={measured}
          />
          {cost ? (
            <div className="mt-3 border-t pt-2 text-xs">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium">API cost</span>
                <span className="text-muted-foreground tabular-nums">
                  {cost.costUsd === null ? "Unavailable" : formatUsd(cost.costUsd)}
                </span>
              </div>
              <div className="mt-1 flex flex-col gap-0.5">
                <ThreadCostDetails cost={cost} headline={false} />
              </div>
            </div>
          ) : null}
        </>
      );
    case "Latest":
      return (
        <>
          <p className="text-xs text-muted-foreground">
            Usage as of{" "}
            <time dateTime={usage.updatedAt}>
              {formatFullTimestamp(usage.updatedAt, settings.timestampFormat)}
            </time>
            .{running ? " This report may predate the running turn." : null}
          </p>
          <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-2 gap-y-0.5 text-xs">
            {meter.rows
              .filter((row) => row.label !== "Free")
              .map((row) => (
                <BreakdownRow
                  key={row.label}
                  label={row.label}
                  tokens={row.tokens}
                  percent={row.percent}
                />
              ))}
          </dl>
          {meter.kinds.length > 0 ? (
            <>
              <p className="mt-3 text-muted-foreground text-xs">Available token categories</p>
              <dl className="mt-1 grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-0.5 text-xs">
                {meter.kinds.map((kind) => (
                  <BreakdownRow
                    key={kind.label}
                    label={kind.label}
                    tokens={kind.tokens}
                    percent={null}
                  />
                ))}
              </dl>
            </>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              No input or output token counts were reported.
            </p>
          )}
        </>
      );
    case "History":
      return (
        <ComposerContextSources
          threadRef={threadRef}
          section="history"
          usedTokens={meter.usedTokens}
        />
      );
    case "Sources":
      return measured === null ? (
        <ComposerContextSources
          threadRef={threadRef}
          section="sources"
          usedTokens={meter.usedTokens}
        />
      ) : (
        <ComposerMeasuredContext breakdown={measured} />
      );
    case "Compaction":
      return (
        <ComposerCompaction
          threadRef={threadRef}
          usage={usage}
          measured={measured}
          compactDisabledReason={compactDisabledReason}
          providerInstanceId={providerInstanceId}
          reportingInstanceId={reportingInstanceId}
          settings={settings}
          threadOverride={
            providerInstanceId === null ? undefined : compactionOverrides?.[providerInstanceId]
          }
          onCompact={onCompact}
        />
      );
  }
}

function BreakdownRow({
  label,
  tokens,
  percent,
}: {
  readonly label: string;
  readonly tokens: number;
  readonly percent: number | null;
}) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="text-right text-muted-foreground tabular-nums">
        {formatContextWindowTokens(tokens)}
      </dd>
      <dd className="w-10 text-right tabular-nums">{percent === null ? "" : `${percent}%`}</dd>
    </>
  );
}
