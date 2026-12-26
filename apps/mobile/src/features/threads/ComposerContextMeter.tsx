import { threadHasUndeliveredSwitch } from "@weave/client-runtime/handoff";
import { useAtomValue } from "@effect/atom-react";
import {
  composerContextReading,
  contextReadingAttribution,
  contextBreakdown,
  contextTurnHistory,
  deriveLatestContextWindowSnapshot,
  formatContextTurnDelta,
  formatContextTurnSummary,
  latestProviderTurnContextBreakdown,
  latestProviderTurnTokenUsage,
  measuredContextSegments,
  toolSearchOffNotice,
} from "@weave/client-runtime/state/context-window";
import {
  apiKeyThreadCost,
  threadApiCostQuery,
  threadCostLedgerRevision,
  threadCostNotes,
} from "@weave/client-runtime/state/thread-cost";
import {
  AuthOrchestrationReadScope,
  type ModelSelection,
  type OrchestrationV2ClientThreadProjection,
  type ProviderInstanceId,
  type ProviderThreadId,
  type ProviderTurnContextBreakdown,
  type ScopedThreadRef,
  type ServerProvider,
} from "@weave/contracts";
import { formatContextWindowTokens, formatCount, formatUsd } from "@weave/shared/usageFormat";
import { useMemo, useState } from "react";
import { Keyboard, Pressable, ScrollView, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { withUniwind } from "uniwind";

import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useThreadDefaultContext } from "../../state/thread-insights";
import { environmentThreadDetails } from "../../state/threads";
import { useQuietThreadStructure } from "../../state/use-thread-detail";

const ThemedCircle = withUniwind(Circle);
const RING_RADIUS = 7;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const MOBILE_TURN_PAGE_SIZE = 30;

interface ContextUsageProps {
  readonly threadRef: ScopedThreadRef;
  readonly providerInstanceId: ProviderInstanceId;
  readonly selection?: ModelSelection;
  readonly switchPending?: boolean | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly working: boolean;
  /** Omitted where the thread cannot be compacted from here at all. */
  readonly compact?: { readonly disabled: boolean; readonly onCompact: () => void } | null;
}

function useContextUsage({ threadRef, selection, providers, switchPending }: ContextUsageProps) {
  const projection = useQuietThreadStructure(threadRef)?.projection;
  const entries = useAtomValue(environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef));
  const activeProviderThread = projection?.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const report = latestProviderTurnTokenUsage(
    projection?.providerTurns ?? [],
    projection,
    activeProviderThread,
  );
  const reading = composerContextReading(
    deriveLatestContextWindowSnapshot(entries, report, activeProviderThread),
    report,
    projection?.providerTurns ?? [],
    projection?.providerThreads ?? [],
    projection,
  );
  const { usage } = reading;
  if (usage === null) return null;
  const pending =
    switchPending ||
    threadHasUndeliveredSwitch({
      contextHandoffs: projection?.contextHandoffs ?? [],
      activeProviderThreadId: projection?.thread.activeProviderThreadId ?? null,
    });
  const attribution = selection
    ? contextReadingAttribution(reading, selection, providers, pending)
    : reading.previous || pending
      ? "Showing the last reported context usage."
      : null;
  const previous = reading.previous || pending || attribution !== null;
  const breakdown = contextBreakdown(usage);
  const used = formatCount(breakdown.usedTokens);
  return {
    attribution,
    previous,
    projection,
    activeProviderThread,
    breakdown,
    measured: previous
      ? null
      : latestProviderTurnContextBreakdown(projection?.providerTurns ?? [], activeProviderThread),
    amount:
      breakdown.maxTokens === null
        ? `${used} tokens used`
        : `${used} of ${formatCount(breakdown.maxTokens)} tokens used`,
  };
}

/**
 * The composer's context ring. It opens the thread's context usage in its own sheet, or calls
 * `onOpen` where a shared quick look shows the usage beside other tabs.
 */
export function ComposerContextMeter(
  props: ContextUsageProps & { readonly onOpen?: (() => void) | undefined },
) {
  const [open, setOpen] = useState(false);
  const context = useContextUsage(props);
  if (context === null) return null;

  const { breakdown, amount, attribution } = context;
  const percent = breakdown.usedPercent;
  const colorClassName =
    breakdown.tone === "critical"
      ? "accent-danger-foreground"
      : breakdown.tone === "warning"
        ? "accent-warning-foreground"
        : "accent-foreground";

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Context: ${amount}${percent === null ? "" : `, ${percent}%`}${attribution === null ? "" : `. ${attribution}`}`}
        onPress={() => {
          Keyboard.dismiss();
          if (props.onOpen === undefined) setOpen(true);
          else props.onOpen();
        }}
        className="min-h-[44px] min-w-[44px] shrink-0 items-center justify-center active:opacity-60"
      >
        {percent === null ? (
          <SymbolView
            name="ellipsis.circle"
            type="monochrome"
            size={18}
            tintColorClassName="accent-icon"
          />
        ) : (
          <Svg width={18} height={18} viewBox="0 0 18 18" accessible={false}>
            <ThemedCircle
              cx={9}
              cy={9}
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              colorClassName="accent-icon-subtle"
              strokeWidth={2}
            />
            {percent > 0 ? (
              <ThemedCircle
                cx={9}
                cy={9}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                colorClassName={colorClassName}
                strokeWidth={2}
                strokeLinecap="round"
                strokeDasharray={[(percent / 100) * RING_CIRCUMFERENCE, RING_CIRCUMFERENCE]}
                rotation={-90}
                originX={9}
                originY={9}
              />
            ) : null}
          </Svg>
        )}
      </Pressable>
      {open ? (
        <Sheet title="Context usage" onClose={() => setOpen(false)}>
          <FitSheet header={null} contentContainerClassName="gap-4 px-5 pt-4">
            <ContextUsageContent {...props} onClose={() => setOpen(false)} />
          </FitSheet>
        </Sheet>
      ) : null}
    </>
  );
}

/**
 * What fills the thread's context, its default context and its cost, for a sheet's scroll view.
 * Says so when the thread has no reading yet, so the view stays reachable before one arrives.
 */
export function ContextUsageContent(props: ContextUsageProps & { readonly onClose: () => void }) {
  const context = useContextUsage(props);
  if (context === null)
    return (
      <Text className="text-sm text-foreground-secondary">
        No context reading yet. It shows once the agent finishes a turn.
      </Text>
    );
  const { breakdown, measured, amount, projection, activeProviderThread, attribution, previous } =
    context;
  const percent = breakdown.usedPercent;
  return (
    <>
      <Text className="font-weave-medium text-base">
        {percent === null ? amount : `${amount} (${percent}%)`}
      </Text>
      {attribution === null ? null : (
        <Text className="text-sm text-foreground-secondary">{attribution}</Text>
      )}
      {previous ? null : (
        <>
          <View className="gap-2">
            {[...breakdown.rows, ...breakdown.kinds].map(({ label, tokens }) => (
              <View key={label} className="flex-row flex-wrap justify-between gap-x-4 gap-y-1">
                <Text className="text-sm text-foreground-secondary">{label}</Text>
                <Text className="text-sm tabular-nums">{formatCount(tokens)}</Text>
              </View>
            ))}
          </View>
          {measured === null ? null : <MeasuredContextSection breakdown={measured} />}
          <ContextDefaultSection
            key={activeProviderThread?.id ?? ""}
            threadRef={props.threadRef}
            activeProviderThreadId={activeProviderThread?.id}
          />
          <ThreadApiCostSection
            threadRef={props.threadRef}
            providerInstanceId={props.providerInstanceId}
            providers={props.providers}
            providerTurns={projection?.providerTurns}
            working={props.working}
          />
        </>
      )}
      {props.compact ? (
        <View className="border-t border-border pt-3">
          <Button
            label="Compact"
            size="compact"
            disabled={props.compact.disabled}
            onPress={() => {
              props.onClose();
              props.compact?.onCompact();
            }}
          />
        </View>
      ) : null}
    </>
  );
}

/** Claude's own measurement, the same categories and servers the web popup shows, as rows. */
function MeasuredContextSection({
  breakdown,
}: {
  readonly breakdown: ProviderTurnContextBreakdown;
}) {
  const notice = toolSearchOffNotice(breakdown.toolSearch);
  const servers = breakdown.mcpServers.filter((server) => server.tokens > 0);
  return (
    <View className="gap-2">
      <View className="flex-row justify-between gap-4">
        <Text className="font-weave-medium text-sm">What's using it</Text>
        <Text className="text-sm text-foreground-secondary">Measured by Claude</Text>
      </View>
      {[
        ...measuredContextSegments(breakdown).map(
          (segment) => [`category:${segment.key}`, segment.label, segment.tokens] as const,
        ),
        ...servers.map(
          (server) =>
            [
              `server:${server.name}`,
              `${server.name}${server.connector ? " (claude.ai)" : ""}`,
              server.tokens,
            ] as const,
        ),
      ].map(([key, label, tokens]) => (
        <View key={key} className="flex-row flex-wrap justify-between gap-x-4 gap-y-1">
          <Text className="text-sm text-foreground-secondary">{label}</Text>
          <Text className="text-sm tabular-nums">{formatCount(tokens)}</Text>
        </View>
      ))}
      {breakdown.autoCompactThreshold !== undefined ? (
        <Text className="text-sm text-foreground-secondary">
          Claude compacts this thread itself at about{" "}
          {breakdown.autoCompactThreshold.toLocaleString("en-US")} tokens.
        </Text>
      ) : breakdown.autoCompactEnabled === false ? (
        <Text className="text-sm text-foreground-secondary">
          Claude won't compact this thread on its own.
        </Text>
      ) : null}
      {notice === null ? null : <Text className="text-sm text-foreground-secondary">{notice}</Text>}
    </View>
  );
}

/**
 * Mounted only while the sheet is open, so default-context preview is fetched on demand and
 * covers settled turns beyond the loaded chat history window.
 */
function ContextDefaultSection({
  threadRef,
  activeProviderThreadId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly activeProviderThreadId: ProviderThreadId | undefined;
}) {
  const query = useThreadDefaultContext(threadRef);
  const [limit, setLimit] = useState(MOBILE_TURN_PAGE_SIZE);
  const [selectedOrdinal, setSelectedOrdinal] = useState<number | null>(null);
  const preview = query.data;
  const startingTokens =
    preview != null &&
    activeProviderThreadId !== undefined &&
    preview.startingContext != null &&
    preview.startingContext.providerThreadId === activeProviderThreadId
      ? preview.startingContext.promptTokens
      : null;
  const rows = useMemo(() => {
    if (
      preview == null ||
      activeProviderThreadId === undefined ||
      preview.turnContext == null ||
      preview.turnContext.providerThreadId !== activeProviderThreadId
    ) {
      return [];
    }
    return contextTurnHistory(preview.turnContext.turns, startingTokens);
  }, [activeProviderThreadId, preview, startingTokens]);
  if (startingTokens === null && rows.length === 0) return null;
  const visible = rows.slice(0, limit);
  const remaining = rows.length - visible.length;
  const selectedRow =
    selectedOrdinal === null ? null : (rows.find((row) => row.ordinal === selectedOrdinal) ?? null);
  return (
    <>
      {startingTokens !== null ? (
        <View className="flex-row flex-wrap justify-between gap-x-4 gap-y-1 border-t border-border pt-3">
          <Text className="text-sm text-foreground-secondary">Started at</Text>
          <Text className="text-sm tabular-nums">{formatCount(startingTokens)}</Text>
        </View>
      ) : null}
      {rows.length > 0 ? (
        <View className="gap-1.5 border-t border-border pt-3">
          <View className="flex-row items-baseline justify-between gap-2">
            <Text className="font-weave-medium text-sm">By turn</Text>
            {rows.length > 1 ? (
              <Text className="text-xs text-foreground-muted tabular-nums">
                {rows.length} turns
              </Text>
            ) : null}
          </View>
          <View className="flex-row items-center gap-2">
            <Text className="w-12 text-xs text-foreground-muted">Turn</Text>
            <Text className="flex-1 text-right text-xs text-foreground-muted">Context</Text>
            <Text className="flex-1 text-right text-xs text-foreground-muted">Change</Text>
            <Text className="w-12 text-right text-xs text-foreground-muted">Cache</Text>
          </View>
          <ScrollView nestedScrollEnabled className="max-h-48">
            <View className="gap-1">
              {visible.map((row) => {
                const summary = formatContextTurnSummary(row);
                const selected = selectedOrdinal === row.ordinal;
                return (
                  <Pressable
                    key={row.ordinal}
                    accessibilityRole="button"
                    accessibilityLabel={summary}
                    accessibilityState={{ selected }}
                    onPress={() =>
                      setSelectedOrdinal((current) =>
                        current === row.ordinal ? null : row.ordinal,
                      )
                    }
                    className="min-h-[44px] flex-row items-center gap-2 py-2 active:opacity-70"
                  >
                    <Text className="w-12 text-xs text-foreground-muted tabular-nums">
                      #{row.ordinal}
                    </Text>
                    <Text className="flex-1 text-right text-xs tabular-nums">
                      {formatContextWindowTokens(row.usedTokens)}
                    </Text>
                    <Text className="flex-1 text-right text-xs text-foreground-secondary tabular-nums">
                      {formatContextTurnDelta(row.deltaTokens)}
                    </Text>
                    <Text className="w-12 text-right text-xs text-foreground-secondary tabular-nums">
                      {row.cacheHitPercent === null ? "-" : `${row.cacheHitPercent}%`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
          {selectedRow ? (
            <Text className="text-xs text-foreground-muted">
              {formatContextTurnSummary(selectedRow)}
            </Text>
          ) : null}
          {remaining > 0 ? (
            <Button
              tone="text"
              size="compact"
              label={`Show older turns (${remaining} more)`}
              onPress={() => setLimit((current) => current + MOBILE_TURN_PAGE_SIZE)}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

/** Mounted only while the sheet is open, so the cost is read on demand. */
function ThreadApiCostSection({
  threadRef,
  providerInstanceId,
  providers,
  providerTurns,
  working,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerTurns: OrchestrationV2ClientThreadProjection["providerTurns"] | undefined;
  readonly working: boolean;
}) {
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const revision = useMemo(
    () => (working || !canRead ? undefined : threadCostLedgerRevision(providerTurns)),
    [working, canRead, providerTurns],
  );
  const query = useEnvironmentQuery(
    threadApiCostQuery(serverEnvironment.threadCost, {
      environmentId: threadRef.environmentId,
      threadId: canRead ? threadRef.threadId : null,
      providerInstanceId,
      providers,
      revision,
    }),
  );
  const cost = query.data === null ? null : apiKeyThreadCost(query.data, providers);
  if (cost === null) return null;
  return (
    <View className="gap-1.5 border-t border-border pt-3">
      <View className="flex-row flex-wrap justify-between gap-x-4 gap-y-1">
        <Text className="font-weave-medium text-sm">API cost</Text>
        <Text className="text-sm tabular-nums">
          {cost.costUsd === null ? "Unavailable" : formatUsd(cost.costUsd)}
        </Text>
      </View>
      {cost.costUsd === null ? (
        <Text className="text-xs text-foreground-muted">
          No saved list price covers this model. Set one in Model prices on the desktop Usage page.
        </Text>
      ) : (
        threadCostNotes(cost).map((note) => (
          <Text key={note} className="text-xs text-foreground-muted">
            {note}
          </Text>
        ))
      )}
    </View>
  );
}
