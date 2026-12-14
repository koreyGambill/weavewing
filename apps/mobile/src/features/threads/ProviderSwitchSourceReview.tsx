import type {
  EnvironmentId,
  OrchestrationV2ProviderSwitchPreview,
  ThreadId,
} from "@weave/contracts";
import { useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import {
  SOURCE_DETAIL_MAX_CHARS,
  selectedSource,
  sourceCountRows,
  sourceDetailView,
  sourceSampleRows,
} from "./provider-switch-sources";

/**
 * Read-only review of what a previewed switch carries: counts beside their totals and, when the
 * server samples them, items the user can open one at a time. Nothing is read before a tap. Key
 * it by plan ID so a revised plan starts collapsed and unselected.
 */
export function ProviderSwitchSourceReview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly preview: OrchestrationV2ProviderSwitchPreview;
}) {
  const { preview } = props;
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState<{
    readonly planId: string;
    readonly itemId: string;
  } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const { height } = useWindowDimensions();
  const rows = sourceSampleRows(preview, props.threadId);
  const selected = expanded ? selectedSource(selection, preview, props.threadId) : null;
  const query = useEnvironmentQuery(
    selected === null
      ? null
      : orchestrationEnvironment.turnItem({
          environmentId: props.environmentId,
          input: { threadId: selected.threadId, itemId: selected.itemId },
        }),
  );
  const detail = selected === null ? null : sourceDetailView(selected, query, { showAll });

  return (
    <View className="gap-1.5">
      {sourceCountRows(preview.coverage).map((row) => (
        <View key={row.label} className="flex-row gap-2">
          <AppText textRole="footnote" className="w-16 text-foreground-muted">
            {row.label}
          </AppText>
          <AppText selectable textRole="footnote" className="min-w-0 flex-1 text-foreground">
            {row.value}
          </AppText>
        </View>
      ))}
      {rows.length === 0 ? null : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            accessibilityHint="Lists sampled items so you can read one"
            hitSlop={8}
            className="min-h-10 justify-center active:opacity-60"
            onPress={() => setExpanded((current) => !current)}
          >
            <AppText textRole="footnote" className="font-weave-medium text-primary-text">
              {expanded
                ? "Hide sampled items"
                : rows.length === 1
                  ? "Review 1 sampled item"
                  : `Review ${rows.length} sampled items`}
            </AppText>
          </Pressable>
          {expanded ? (
            // Bounded so the send and stay controls below stay on screen.
            <ScrollView
              nestedScrollEnabled
              style={{ maxHeight: Math.min(280, Math.round(height * 0.3)) }}
              contentContainerClassName="gap-1"
            >
              <AppText textRole="footnote" className="text-foreground-muted">
                A sample in conversation order; the counts above are the totals.
              </AppText>
              {rows.map((row) => {
                const isSelected = selected === row.source;
                return (
                  <View key={`${row.source.threadId}:${row.source.itemId}`} className="gap-1">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${row.label}, ${row.disposition}`}
                      accessibilityHint={
                        row.openable ? "Shows this item's text" : "This item is in another thread"
                      }
                      accessibilityState={{ selected: isSelected, disabled: !row.openable }}
                      disabled={!row.openable}
                      onPress={() => {
                        setShowAll(false);
                        setSelection(
                          isSelected ? null : { planId: preview.planId, itemId: row.source.itemId },
                        );
                      }}
                      className={cn(
                        "min-h-10 flex-row items-center justify-between gap-2 rounded-xl px-3 active:opacity-60",
                        isSelected ? "bg-subtle-strong" : "bg-subtle",
                      )}
                    >
                      <AppText textRole="footnote" className="text-foreground">
                        {row.label}
                        {row.openable ? "" : " (another thread)"}
                      </AppText>
                      <AppText
                        textRole="footnote"
                        className={
                          row.source.disposition === "omitted"
                            ? "text-warning-foreground"
                            : "text-foreground-muted"
                        }
                      >
                        {row.disposition}
                      </AppText>
                    </Pressable>
                    {isSelected && detail !== null ? (
                      <View className="gap-1 px-3 pb-1" accessibilityLiveRegion="polite">
                        {detail.status === "loading" ? (
                          <View className="flex-row items-center gap-2">
                            <AppActivityIndicator />
                            <AppText textRole="footnote" className="text-foreground-muted">
                              Loading…
                            </AppText>
                          </View>
                        ) : detail.status === "ready" ? (
                          <>
                            <AppText selectable textRole="footnote" className="text-foreground">
                              {detail.text}
                            </AppText>
                            {detail.truncated ? (
                              <View className="gap-1">
                                <AppText textRole="footnote" className="text-foreground-muted">
                                  {`Showing the first ${SOURCE_DETAIL_MAX_CHARS.toLocaleString()} of ${detail.totalChars.toLocaleString()} characters.`}
                                </AppText>
                                <Button
                                  label="Show all"
                                  size="compact"
                                  tone="text"
                                  onPress={() => setShowAll(true)}
                                />
                              </View>
                            ) : null}
                          </>
                        ) : (
                          <AppText textRole="footnote" className="text-foreground-muted">
                            {detail.message}
                          </AppText>
                        )}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
          ) : null}
        </>
      )}
    </View>
  );
}
