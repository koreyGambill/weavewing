import { useAtomValue } from "@effect/atom-react";
import {
  contextBreakdown,
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import {
  apiKeyThreadCost,
  threadApiCostQuery,
  threadCostLedgerRevision,
  threadCostNotes,
} from "@t3tools/client-runtime/state/thread-cost";
import {
  AuthOrchestrationReadScope,
  type OrchestrationV2ThreadProjection,
  type ProviderInstanceId,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { formatCount, formatUsd } from "@t3tools/shared/usageFormat";
import { useMemo, useState } from "react";
import { Keyboard, Pressable, View } from "react-native";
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
import { environmentThreadDetails } from "../../state/threads";
import { useQuietThreadStructure } from "../../state/use-thread-detail";

const ThemedCircle = withUniwind(Circle);
const RING_RADIUS = 7;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function ComposerContextMeter({
  threadRef,
  providerInstanceId,
  providers,
  working,
  compact,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly working: boolean;
  /** Omitted where the thread cannot be compacted from here at all. */
  readonly compact?: { readonly disabled: boolean; readonly onCompact: () => void } | null;
}) {
  const projection = useQuietThreadStructure(threadRef)?.projection;
  const entries = useAtomValue(environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef));
  const [open, setOpen] = useState(false);

  const activeProviderThread = projection?.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const report = latestProviderTurnTokenUsage(
    projection?.providerTurns ?? [],
    projection,
    activeProviderThread,
  );
  const usage = deriveLatestContextWindowSnapshot(entries, report, activeProviderThread);
  if (usage === null) return null;

  const breakdown = contextBreakdown(usage);
  const percent = breakdown.usedPercent;
  const used = formatCount(breakdown.usedTokens);
  const amount =
    breakdown.maxTokens === null
      ? `${used} tokens used`
      : `${used} of ${formatCount(breakdown.maxTokens)} tokens used`;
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
        accessibilityLabel={`Context: ${amount}${percent === null ? "" : `, ${percent}%`}`}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        className="size-[44px] shrink-0 items-center justify-center active:opacity-60"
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
            <Text className="font-t3-medium text-base">
              {percent === null ? amount : `${amount} (${percent}%)`}
            </Text>
            <View className="gap-2">
              {[...breakdown.rows, ...breakdown.kinds].map(({ label, tokens }) => (
                <View key={label} className="flex-row flex-wrap justify-between gap-x-4 gap-y-1">
                  <Text className="text-sm text-foreground-secondary">{label}</Text>
                  <Text className="text-sm tabular-nums">{formatCount(tokens)}</Text>
                </View>
              ))}
            </View>
            <ThreadApiCostSection
              threadRef={threadRef}
              providerInstanceId={providerInstanceId}
              providers={providers}
              providerTurns={projection?.providerTurns}
              working={working}
            />
            {compact ? (
              <View className="border-t border-border pt-3">
                <Button
                  label="Compact"
                  size="compact"
                  disabled={compact.disabled}
                  onPress={() => {
                    setOpen(false);
                    compact.onCompact();
                  }}
                />
              </View>
            ) : null}
          </FitSheet>
        </Sheet>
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
  readonly providerTurns: OrchestrationV2ThreadProjection["providerTurns"] | undefined;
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
        <Text className="font-t3-medium text-sm">API cost</Text>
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
