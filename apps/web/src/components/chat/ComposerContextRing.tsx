import { Tabs } from "@base-ui/react/tabs";
import {
  contextBreakdown,
  type ContextWindowSnapshot,
} from "@weave/client-runtime/state/context-window";
import type {
  ProviderInstanceId,
  OrchestrationV2AppThread,
  ProviderTurnContextBreakdown,
  ScopedThreadRef,
} from "@weave/contracts";
import type { UnifiedSettings } from "@weave/contracts/settings";
import { formatContextWindowTokens, formatCount, formatUsd } from "@weave/shared/usageFormat";
import type { ThreadApiCost } from "@weave/client-runtime/state/thread-cost";

import { formatFullTimestamp } from "../../timestampFormat";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerCompaction } from "./ComposerCompaction";
import { ComposerControl } from "./ComposerControl";
import { ComposerContextSources } from "./ComposerContextSources";
import { ComposerMeasuredContext } from "./ComposerMeasuredContext";
import { ThreadCostDetails } from "./ThreadDetailsUsage";

const CONTEXT_TABS = ["Overview", "Latest", "History", "Sources", "Handoff", "Compaction"] as const;
const PANEL_CLASS = "min-w-0 pt-2 focus-visible:outline-2 focus-visible:outline-ring";

const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** How full the context window is, with the breakdown and Compact one click away. Static: no animation. */
export function ComposerContextRing({
  threadRef,
  usage,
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
  // A draft with nothing reported yet shows nothing rather than an empty meter.
  if (usage === null) return null;
  const meter = contextBreakdown(usage);
  const percent = meter.usedPercent ?? 0;
  const tone =
    meter.tone === "critical"
      ? "text-destructive"
      : meter.tone === "warning"
        ? "text-warning"
        : "text-foreground";
  const amount =
    meter.maxTokens === null
      ? formatContextWindowTokens(meter.usedTokens)
      : `${formatContextWindowTokens(meter.usedTokens)} / ${formatContextWindowTokens(meter.maxTokens)}`;
  const label =
    meter.usedPercent === null
      ? `Context: ${formatContextWindowTokens(meter.usedTokens)} tokens used`
      : `Context: ${amount}, ${Math.round(meter.usedPercent)}% used`;
  return (
    <Popover key={`${threadRef.environmentId}:${threadRef.threadId}`}>
      <PopoverTrigger
        render={
          <ComposerControl
            size="xs"
            className="gap-1.5"
            aria-label={label}
            data-composer-context-ring=""
          />
        }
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
        </svg>
        <span
          className={cn(
            "hidden tabular-nums @lg/composer-surface:inline",
            meter.tone !== "normal" && tone,
          )}
        >
          {amount}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="end"
        width="lg"
        padding="compact"
        aria-label="Context inspector"
      >
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span className="font-medium">Context</span>
          <span className="text-muted-foreground tabular-nums">{amount}</span>
        </div>
        {meter.usedPercent !== null ? (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
            <div
              className={cn("h-full bg-current", tone)}
              style={{ width: `${Math.min(100, meter.usedPercent)}%` }}
            />
          </div>
        ) : null}
        <Tabs.Root defaultValue="Overview" className="@container/context-inspector">
          <Tabs.List
            aria-label="Context views"
            className="mt-3 grid grid-cols-3 gap-1 border-b pb-1 @min-[21rem]/context-inspector:flex @min-[21rem]/context-inspector:gap-0"
          >
            {CONTEXT_TABS.map((tab) => (
              <Tabs.Tab
                key={tab}
                value={tab}
                className="min-h-8 min-w-0 rounded-sm px-1 text-xs @min-[21rem]/context-inspector:min-w-max @min-[21rem]/context-inspector:flex-auto text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-active:bg-accent data-active:text-foreground"
              >
                {tab === "Latest" && running ? "Current" : tab}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value="Overview" className={PANEL_CLASS}>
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
          </Tabs.Panel>
          <Tabs.Panel value="Latest" className={PANEL_CLASS}>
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
          </Tabs.Panel>
          <Tabs.Panel value="History" className={PANEL_CLASS}>
            <ComposerContextSources
              threadRef={threadRef}
              section="history"
              usedTokens={meter.usedTokens}
            />
          </Tabs.Panel>
          <Tabs.Panel value="Sources" className={PANEL_CLASS}>
            {measured === null ? (
              <ComposerContextSources
                threadRef={threadRef}
                section="sources"
                usedTokens={meter.usedTokens}
              />
            ) : (
              <ComposerMeasuredContext breakdown={measured} />
            )}
          </Tabs.Panel>
          <Tabs.Panel value="Handoff" className={PANEL_CLASS}>
            <p className="mb-2 text-xs text-muted-foreground">
              The thread brief records what to carry forward when handing off this thread.
            </p>
            <PopoverClose
              render={<Button size="xs" variant="outline" />}
              onClick={() =>
                useThreadContextSidebarStore.getState().show("details", {
                  thread: threadRef,
                  section: "details:brief",
                })
              }
            >
              Open thread brief
            </PopoverClose>
          </Tabs.Panel>
          <Tabs.Panel value="Compaction" className={PANEL_CLASS}>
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
          </Tabs.Panel>
        </Tabs.Root>
      </PopoverPopup>
    </Popover>
  );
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
