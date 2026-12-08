import { LegendList } from "@legendapp/list/react-native";
import { toServerClock } from "@weave/client-runtime/clock";
import {
  AuthOrchestrationReadScope,
  ThreadId,
  type OrchestrationV2RunStatus,
  type ScopedThreadRef,
  type ThreadTimeline,
  type ThreadTimelineRelation,
} from "@weave/contracts";
import { formatDuration } from "@weave/shared/orchestrationTiming";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { cn } from "../../../lib/cn";
import { useNowMinuteMs } from "../../../lib/clock";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { readEnvironmentScope } from "../../../state/session";
import { useThreadTimeline } from "../../../state/thread-timeline";
import { SheetNote as Note } from "../SheetNote";
import { SubagentStatusDot } from "../SubagentStatusDot";
import type { SubagentRowTone } from "../threadAgentsPresentation";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import { useMessageTimeFormatter } from "../useMessageTimeFormatter";
import { answerArtifactView } from "../waiting/answerArtifact.logic";
import {
  layoutTimeline,
  RELATION_LABELS,
  RUN_STATUS_LABELS,
  summarizeTimeline,
  type TimelineBar,
  type TimelineLane,
  type TimelineRunDetail,
} from "./threadTimeline.logic";

const RELATION_FILL: Record<ThreadTimelineRelation, string> = {
  self: "bg-primary",
  delegate: "bg-adaptive-emerald-600-400",
  subagent: "bg-adaptive-fuchsia-600-300",
  "side-chat": "bg-adaptive-amber-700-400",
};
const FAILED_FILL = "bg-adaptive-rose-600-400";
const STOPPED_FILL = "bg-foreground-muted";

function barFill(status: OrchestrationV2RunStatus, relation: ThreadTimelineRelation) {
  switch (status) {
    case "failed":
      return FAILED_FILL;
    case "interrupted":
      return cn(RELATION_FILL[relation], "opacity-40");
    case "cancelled":
    case "rolled_back":
      return STOPPED_FILL;
    default:
      return RELATION_FILL[relation];
  }
}

function runTone(status: OrchestrationV2RunStatus): SubagentRowTone {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "stopped";
    default:
      return "working";
  }
}

type TimelineItem =
  | { readonly kind: "lane"; readonly key: string; readonly lane: TimelineLane }
  | { readonly kind: "run"; readonly key: string; readonly run: TimelineRunDetail };

/**
 * The thread's runs and its delegates', subagents' and side chats', each thread a track on one
 * time scale so overlapping work shows as overlapping bars. Tapping a track lists its runs; a
 * child lane's arrow closes the sheet, then opens that thread.
 */
export function ThreadTimelineSheet(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const navigation = useDismissThenOpenThread(props.onClose, (target) =>
    readEnvironmentScope(target.environmentId, AuthOrchestrationReadScope),
  );
  const read = useThreadTimeline(props.threadRef);
  const view = answerArtifactView(read);
  const now = toServerClock(props.threadRef.environmentId, useNowMinuteMs());
  const formatTime = useMessageTimeFormatter();
  // Keyed by thread, because a refreshed answer can renumber its lanes.
  const [laneExpansion, setLaneExpansion] = useState<ReadonlyMap<string, boolean>>(new Map());
  const timeline = view.kind === "ready" || view.kind === "failed" ? read.data : null;
  const layout = timeline && timeline.runs.length > 0 ? layoutTimeline(timeline, now) : null;
  const time = (ms: number) => formatTime(new Date(ms).toISOString(), now);
  const expandSingleLane = layout?.lanes.length === 1;
  const expanded = (lane: TimelineLane) => laneExpansion.get(lane.threadId) ?? expandSingleLane;
  const items: TimelineItem[] = (layout?.lanes ?? []).flatMap((lane) => [
    { kind: "lane" as const, key: `lane:${lane.threadId}`, lane },
    ...(expanded(lane)
      ? lane.runs.map((run) => ({
          kind: "run" as const,
          key: `run:${lane.threadId}:${run.ordinal}`,
          run,
        }))
      : []),
  ]);
  const toggle = (threadId: string) =>
    setLaneExpansion((current) => {
      const next = new Map(current);
      next.set(threadId, !(current.get(threadId) ?? expandSingleLane));
      return next;
    });
  const openLane = (threadId: string) =>
    navigation.openThread({
      environmentId: props.threadRef.environmentId,
      threadId: ThreadId.make(threadId),
    });

  let status: ReactNode = null;
  if (view.kind === "denied") {
    status = <Note text="This device can no longer read this thread." />;
  } else if (view.kind === "older-server") {
    status = (
      <Note text="This environment's server is too old to show a run timeline. Update it, or open the thread on web or desktop." />
    );
  } else if (view.kind === "failed" || view.kind === "missing") {
    status = (
      <Note
        text={`Could not load the timeline. ${view.kind === "failed" ? view.message : ""}`.trim()}
        onRetry={read.refresh}
        retrying={read.isPending}
        danger
      />
    );
  } else if (!timeline) {
    status = <Note text="Loading timeline…" />;
  } else if (!layout) {
    status = (
      <>
        <Note text="No runs yet. Runs of this thread and its delegates appear here once it starts work." />
        <View className="items-start px-1">
          <Button
            label="Refresh"
            size="compact"
            tone="secondary"
            loading={read.isPending}
            onPress={read.refresh}
          />
        </View>
      </>
    );
  }

  return (
    <Sheet title="Timeline" open={navigation.open} onClose={navigation.onSheetClose}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={items}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        estimatedItemSize={56}
        recycleItems={false}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: Math.max(20, insets.bottom),
        }}
        ListHeaderComponent={
          <>
            {status}
            {timeline && layout ? (
              <TimelineSummaryHeader
                timeline={timeline}
                now={now}
                start={time(layout.start)}
                end={
                  time(layout.end) === time(layout.start)
                    ? `+${formatDuration(layout.end - layout.start)}`
                    : time(layout.end)
                }
                refreshing={read.isPending}
                onRefresh={read.refresh}
              />
            ) : null}
          </>
        }
        ListFooterComponent={
          layout ? (
            <TimelineFooter hiddenLanes={layout.hiddenLanes} undrawnRuns={layout.undrawnRuns} />
          ) : null
        }
        renderItem={({ item }) =>
          item.kind === "lane" ? (
            <LaneRow
              lane={item.lane}
              expanded={expanded(item.lane)}
              canOpen={item.lane.threadId !== props.threadRef.threadId}
              onToggle={toggle}
              onOpen={openLane}
            />
          ) : (
            <RunRow run={item.run} now={now} time={time} />
          )
        }
      />
    </Sheet>
  );
}

function TimelineSummaryHeader(props: {
  readonly timeline: ThreadTimeline;
  readonly now: number;
  readonly start: string;
  readonly end: string;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
}) {
  const summary = summarizeTimeline(props.timeline, props.now);
  const models = summary.models
    .slice(0, 3)
    .map((entry) => `${entry.model || "Unknown model"} ${formatDuration(entry.ms)}`);
  if (summary.models.length > models.length) {
    models.push(`${summary.models.length - models.length} more`);
  }
  return (
    <View className="gap-3 px-1 pt-1 pb-2">
      <View className="flex-row items-start gap-3">
        {(
          [
            ["Wall", formatDuration(summary.wallMs)],
            ["Agent", formatDuration(summary.agentMs)],
            ["Runs", String(summary.runs)],
          ] as const
        ).map(([label, value]) => (
          <View
            key={label}
            accessible
            accessibilityLabel={`${label} ${value}`}
            className="min-w-0 flex-1 gap-0.5"
          >
            <Text className="font-sans text-xs text-foreground-muted">{label}</Text>
            <Text className="font-weave-medium text-sm text-foreground" numberOfLines={1}>
              {value}
            </Text>
          </View>
        ))}
        <Button
          label="Refresh"
          size="compact"
          tone="secondary"
          onPress={props.onRefresh}
          loading={props.refreshing}
        />
      </View>
      {models.length > 0 ? (
        <Text className="font-sans text-xs text-foreground-secondary">{models.join(" · ")}</Text>
      ) : null}
      <View
        accessible
        accessibilityLabel={`Time scale from ${props.start} to ${props.end}`}
        className="flex-row justify-between gap-2"
        style={{ marginHorizontal: StyleSheet.hairlineWidth }}
      >
        <Text className="font-sans text-xs text-foreground-muted" numberOfLines={1}>
          {props.start}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted" numberOfLines={1}>
          {props.end}
        </Text>
      </View>
    </View>
  );
}

function LaneRow(props: {
  readonly lane: TimelineLane;
  readonly expanded: boolean;
  readonly canOpen: boolean;
  readonly onToggle: (threadId: string) => void;
  readonly onOpen: (threadId: string) => void;
}) {
  const { lane } = props;
  const runs = lane.runs.length;
  const open = lane.bars.filter((bar) => bar.open).length;
  const detail = [
    RELATION_LABELS[lane.relation],
    `${runs} ${runs === 1 ? "run" : "runs"}`,
    open > 0 ? `${open} running` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View className="relative border-b border-border-subtle">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${lane.title}, ${detail}`}
        accessibilityHint={props.expanded ? "Hides its runs" : "Lists its runs"}
        accessibilityState={{ expanded: props.expanded, disabled: runs === 0 }}
        disabled={runs === 0}
        onPress={() => props.onToggle(lane.threadId)}
        className="min-h-14 min-w-0 flex-1 gap-1.5 px-1 py-2 active:opacity-60"
      >
        <View
          className={cn("flex-row items-start gap-1.5", props.canOpen && "pr-11")}
          style={{ paddingLeft: lane.indent * 12 }}
        >
          <View className="pt-1">
            <SymbolView
              name={props.expanded ? "chevron.down" : "chevron.right"}
              size={11}
              tintColorClassName={runs === 0 ? "accent-transparent" : "accent-foreground-muted"}
            />
          </View>
          <Text
            className="min-w-0 flex-1 font-weave-medium text-sm text-foreground"
            numberOfLines={2}
          >
            {lane.title}
          </Text>
        </View>
        <View className="relative h-2.5 overflow-hidden rounded-sm bg-subtle">
          {/* Leave room for a minimum-width mark at either endpoint of the scale. */}
          <View
            className="absolute inset-y-0"
            style={{ left: StyleSheet.hairlineWidth, right: StyleSheet.hairlineWidth }}
          >
            {lane.bars.map((bar) => (
              <BarMark key={bar.run} bar={bar} relation={lane.relation} />
            ))}
          </View>
        </View>
        <Text className="font-sans text-xs text-foreground-muted" numberOfLines={1}>
          {detail}
        </Text>
      </Pressable>
      {props.canOpen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open ${lane.title}`}
          onPress={() => props.onOpen(lane.threadId)}
          className="absolute top-0 right-0 h-11 w-11 items-center justify-center active:opacity-60"
        >
          <SymbolView
            name="arrow.up.right"
            size={13}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      ) : null}
    </View>
  );
}

function BarMark(props: { readonly bar: TimelineBar; readonly relation: ThreadTimelineRelation }) {
  const { bar } = props;
  return (
    <View
      className={cn(
        "absolute inset-y-0 rounded-xs",
        barFill(bar.status, props.relation),
        bar.open && bar.width > 0 && "rounded-r-none border-r-2 border-foreground",
      )}
      style={{
        left: `${bar.left}%`,
        width: `${bar.width}%`,
        minWidth: StyleSheet.hairlineWidth,
        transform: bar.width === 0 ? [{ translateX: -StyleSheet.hairlineWidth / 2 }] : undefined,
      }}
    />
  );
}

function RunRow(props: {
  readonly run: TimelineRunDetail;
  readonly now: number;
  readonly time: (ms: number) => string;
}) {
  const { run } = props;
  const status = RUN_STATUS_LABELS[run.status];
  const model = run.model ?? "Unknown model";
  const length =
    run.durationMs === null
      ? `running for ${formatDuration(Math.max(props.now, run.startedAt) - run.startedAt)}`
      : formatDuration(run.durationMs);
  const started = `Started ${props.time(run.startedAt)}`;
  const queued = run.queuedMs >= 1000 ? `queued ${formatDuration(run.queuedMs)}` : null;
  const second = [started, queued, model].filter(Boolean).join(" · ");
  return (
    <View
      accessible
      accessibilityLabel={`Run ${run.ordinal}, ${status}, ${length}, ${second}`}
      className="min-h-12 flex-row items-start gap-2.5 border-b border-border-subtle py-2 pr-1 pl-6"
    >
      <View className="pt-1.5">
        <SubagentStatusDot tone={runTone(run.status)} placement="sheet" />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="font-sans text-sm text-foreground">
          Run {run.ordinal} · {status} · {length}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">{second}</Text>
      </View>
    </View>
  );
}

function TimelineFooter(props: { readonly hiddenLanes: number; readonly undrawnRuns: number }) {
  const notes = [
    props.hiddenLanes > 0 ? `${props.hiddenLanes} quieter threads not shown` : null,
    props.undrawnRuns > 0 ? `${props.undrawnRuns} older runs not drawn` : null,
  ].filter(Boolean);
  const legend: ReadonlyArray<readonly [string, string]> = [
    ...(Object.keys(RELATION_FILL) as ThreadTimelineRelation[]).map(
      (relation) => [RELATION_LABELS[relation], RELATION_FILL[relation]] as const,
    ),
    ["Failed", FAILED_FILL],
    ["Stopped", STOPPED_FILL],
  ];
  return (
    <View className="gap-2 px-1 pt-3">
      {notes.length > 0 ? (
        <Text className="font-sans text-xs text-foreground-muted">{notes.join(" · ")}</Text>
      ) : null}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="flex-row flex-wrap gap-x-3 gap-y-1"
      >
        {legend.map(([label, fill]) => (
          <View key={label} className="flex-row items-center gap-1">
            <View className={cn("h-2 w-2 rounded-xs", fill)} />
            <Text className="font-sans text-xs text-foreground-muted">{label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
