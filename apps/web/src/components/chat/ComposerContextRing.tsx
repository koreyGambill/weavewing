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
import { formatContextWindowTokens, formatUsd } from "@weave/shared/usageFormat";
import type { ThreadApiCost } from "@weave/client-runtime/state/thread-cost";

import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerCompaction } from "./ComposerCompaction";
import { ComposerControl } from "./ComposerControl";
import { ComposerContextSources } from "./ComposerContextSources";
import { ComposerMeasuredContext } from "./ComposerMeasuredContext";
import { ThreadCostDetails } from "./ThreadDetailsUsage";

const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** How full the context window is, with the breakdown and Compact one click away. Static: no animation. */
export function ComposerContextRing({
  threadRef,
  usage,
  measured = null,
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
    <Popover>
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
      <PopoverPopup side="top" align="end" width="md">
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
        <dl className="mt-2 grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-0.5 text-xs">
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
        {measured === null ? null : <ComposerMeasuredContext breakdown={measured} />}
        <ComposerContextSources
          threadRef={threadRef}
          usedTokens={meter.usedTokens}
          measured={measured !== null}
        />
        {meter.kinds.length > 0 ? (
          <>
            <p className="mt-3 text-muted-foreground text-xs">Latest report from the provider</p>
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
        ) : null}
        <div className="mt-2">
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
        </div>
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
