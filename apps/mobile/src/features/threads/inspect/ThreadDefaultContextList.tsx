import { LegendList } from "@legendapp/list/react-native";
import type { ScopedThreadRef } from "@weave/contracts";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { cn } from "../../../lib/cn";
import { useNowMinuteMs } from "../../../lib/clock";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { useThreadDefaultContext } from "../../../state/thread-insights";
import { SheetNote as Note } from "../SheetNote";
import { useMessageTimeFormatter } from "../useMessageTimeFormatter";
import { answerArtifactView } from "../waiting/answerArtifact.logic";
import {
  defaultContextView,
  type DefaultContextRow,
  type DefaultContextView,
} from "./defaultContext.logic";

/**
 * What a saved thread's provider is expected to load before a message, by category. Read-only:
 * labels and sources are plain text, and no item's text is fetched.
 */
export function ThreadDefaultContextList(props: {
  readonly threadRef: ScopedThreadRef;
  readonly sections: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const read = useThreadDefaultContext(props.threadRef);
  const view = answerArtifactView(read);
  const now = useNowMinuteMs();
  const formatTime = useMessageTimeFormatter();
  const blocked = view.kind === "denied" || view.kind === "older-server";
  const answer = view.kind === "ready" || view.kind === "failed" ? read.data : null;
  const mismatched = answer !== null && answer.threadId !== props.threadRef.threadId;
  const shown = mismatched || answer === null ? null : defaultContextView(answer);

  let status: ReactNode = null;
  if (view.kind === "denied") {
    status = <Note text="This device can no longer read this thread." />;
  } else if (view.kind === "older-server") {
    status = (
      <Note text="This environment's server is too old to show default context. Update it, or open the thread on web or desktop." />
    );
  } else if (view.kind === "failed" || view.kind === "missing") {
    status = (
      <Note
        text={`Could not load the default context. ${view.kind === "failed" ? view.message : ""}`.trim()}
        onRetry={read.refresh}
        retrying={read.isPending}
        retrySize="default"
        danger
        selectable={false}
      />
    );
  } else if (!answer) {
    status = <Note text="Loading default context…" />;
  } else if (mismatched) {
    status = (
      <Note text="This environment's server answered for a different thread. Update it to inspect default context." />
    );
  } else if (shown && shown.rows.length === 0) {
    status = <Note text="No default context items were found for this thread." />;
  }

  return (
    <LegendList
      key="default-context"
      renderScrollComponent={NativeScrollView}
      data={shown?.rows ?? []}
      keyExtractor={(row) => row.key}
      getItemType={(row) => row.kind}
      estimatedItemSize={56}
      recycleItems={false}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingTop: 8,
        paddingBottom: Math.max(20, insets.bottom),
      }}
      ListHeaderComponent={
        <View className="gap-2 pb-2">
          {props.sections}
          <View className="min-h-11 flex-row items-center gap-3 px-1">
            <Text className="min-w-0 flex-1 font-weave-medium text-sm text-foreground">
              {shown ? `${shown.provider} · ${shown.model}` : "Default context"}
            </Text>
            <Button
              label="Refresh"
              tone="secondary"
              disabled={blocked}
              loading={read.isPending}
              onPress={read.refresh}
            />
          </View>
          {status}
          {shown ? (
            <DefaultContextSummary view={shown} time={(iso) => formatTime(iso, now)} />
          ) : null}
        </View>
      }
      ListFooterComponent={
        shown ? (
          <View className="gap-1 px-1 pt-3">
            {[...new Set([...shown.coverage, shown.estimateMethod])].map((line) => (
              <Text key={line} className="font-sans text-xs text-foreground-muted">
                {line}
              </Text>
            ))}
          </View>
        ) : null
      }
      renderItem={({ item }) => <DefaultContextRowView row={item} />}
    />
  );
}

function DefaultContextSummary(props: {
  readonly view: DefaultContextView;
  readonly time: (iso: string) => string;
}) {
  const { view } = props;
  const estimateLabel = [
    `Estimated total ${view.total}`,
    view.totalDetail,
    ...view.categories.map((category) => category.text),
    view.notCounted,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <View className="gap-2 px-1">
      <Text className="font-sans text-xs text-foreground-muted">
        What Weave expects to load before a message. Totals count only items that load by default.
      </Text>
      <View accessible accessibilityLabel={estimateLabel} className="gap-1">
        <Text className="font-weave-medium text-base text-foreground">{view.total}</Text>
        <Text className="font-sans text-xs text-foreground-secondary">{view.totalDetail}</Text>
        {view.categories.length > 0 ? (
          <View className="gap-0.5">
            {view.categories.map((category) => (
              <Text key={category.key} className="font-sans text-xs text-foreground-secondary">
                {category.text}
              </Text>
            ))}
          </View>
        ) : null}
        {view.notCounted ? (
          <Text className="font-sans text-xs text-foreground-muted">{view.notCounted}</Text>
        ) : null}
      </View>
      <View className="gap-0.5 rounded-md border border-border-subtle px-3 py-2">
        <Text accessibilityRole="header" className="font-weave-medium text-xs text-foreground">
          Measured
        </Text>
        <Text className="font-sans text-xs text-foreground-secondary">
          {view.lastTurn
            ? `Last captured turn ${props.time(view.lastTurn.capturedAt)} · ${view.lastTurn.model || "Model unknown"}`
            : "No turn captured yet."}
        </Text>
        {view.lastTurn ? (
          <>
            <Text className="font-weave-medium text-xs text-foreground">
              Injected context · {view.lastTurn.injectedSize}
            </Text>
            <Text className="font-sans text-xs text-foreground-secondary">
              {view.lastTurn.comparison}
            </Text>
          </>
        ) : null}
        {view.startingPrompt ? (
          <Text className="font-sans text-xs text-foreground-secondary">{view.startingPrompt}</Text>
        ) : null}
      </View>
    </View>
  );
}

function DefaultContextRowView(props: { readonly row: DefaultContextRow }) {
  const { row } = props;
  if (row.kind === "group") {
    return (
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={`${row.label}, ${row.meta}`}
        className="min-h-11 justify-end gap-0.5 border-b border-border-subtle px-1 pb-1.5 pt-4"
      >
        <Text className="font-weave-bold text-xs text-foreground">{row.label}</Text>
        <Text className="font-sans text-xs text-foreground-muted">{row.meta}</Text>
      </View>
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={`${row.label}, ${row.tokens} tokens, ${row.meta}`}
      className="min-h-11 gap-0.5 border-b border-border-subtle py-2 pr-1"
      style={{ paddingLeft: 4 + row.indent * 12 }}
    >
      <View className="flex-row items-start gap-2">
        <Text
          className={cn(
            "min-w-0 flex-1 font-sans text-sm",
            row.counted ? "text-foreground" : "text-foreground-muted",
          )}
        >
          {row.label}
        </Text>
        <Text className="font-sans text-xs text-foreground-secondary">{row.tokens}</Text>
      </View>
      <Text
        className={cn(
          "font-sans text-xs",
          row.attention ? "text-warning-foreground" : "text-foreground-muted",
        )}
      >
        {row.meta}
      </Text>
    </View>
  );
}
