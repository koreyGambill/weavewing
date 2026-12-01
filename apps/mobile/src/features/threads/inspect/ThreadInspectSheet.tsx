import { LegendList } from "@legendapp/list/react-native";
import type { ScopedThreadRef, ThreadInsights } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Menu } from "../../../components/ui/Menu";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { Sheet } from "../../../components/ui/Sheet";
import { cn } from "../../../lib/cn";
import { useNowMinuteMs } from "../../../lib/clock";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { useThreadInsights } from "../../../state/thread-insights";
import { SheetNote as Note } from "../SheetNote";
import { useMessageTimeFormatter } from "../useMessageTimeFormatter";
import { answerArtifactView } from "../waiting/answerArtifact.logic";
import {
  answerMatchesSelection,
  effectiveRunSelection,
  formatCount,
  insightsRequest,
  LATEST_RUN,
  loadRow,
  parseRunMenuId,
  runMenuId,
  runSelectionLabel,
  usageForAnswer,
  usageRows,
  usageTotals,
  type InspectRunSelection,
  type InspectSection,
  type LoadRow,
  type UsageRow,
} from "./threadInspect.logic";

const SECTIONS = [
  { value: "loads", label: "Loads" },
  { value: "tokens", label: "Tokens" },
] as const satisfies ReadonlyArray<{ value: InspectSection; label: string }>;

type InspectItem =
  | { readonly kind: "load"; readonly key: string; readonly row: LoadRow }
  | { readonly kind: "turn"; readonly key: string; readonly row: UsageRow };

/**
 * What a saved thread's runs loaded and how many tokens they reported, for the latest run, one
 * chosen run, or every run. Read-only: every server string is shown as plain text.
 */
export function ThreadInspectSheet(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [section, setSection] = useState<InspectSection>("loads");
  const [selection, setSelection] = useState<InspectRunSelection>(LATEST_RUN);
  const effective = effectiveRunSelection(section, selection);
  const read = useThreadInsights(props.threadRef, insightsRequest(effective));
  const view = answerArtifactView(read);
  const now = useNowMinuteMs();
  const formatTime = useMessageTimeFormatter();
  const time = (iso: string) => formatTime(iso, now);
  const answer = view.kind === "ready" || view.kind === "failed" ? read.data : null;
  const mismatched = answer !== null && !answerMatchesSelection(answer, effective);
  const shown = mismatched ? null : answer;

  const usage = shown && section === "tokens" ? usageForAnswer(shown) : [];
  const items: InspectItem[] = !shown
    ? []
    : section === "loads"
      ? shown.loads.map((event) => {
          const row = loadRow(event);
          return { kind: "load", key: `load:${row.key}`, row };
        })
      : usageRows(usage).map((row) => ({ kind: "turn", key: `turn:${row.key}`, row }));

  let status: ReactNode = null;
  if (view.kind === "denied") {
    status = <Note text="This device can no longer read this thread." />;
  } else if (view.kind === "older-server") {
    status = (
      <Note text="This environment's server is too old to inspect thread activity. Update it, or open the thread on web or desktop." />
    );
  } else if (view.kind === "failed" || view.kind === "missing") {
    status = (
      <Note
        text={`Could not load thread activity. ${view.kind === "failed" ? view.message : ""}`.trim()}
        onRetry={read.refresh}
        retrying={read.isPending}
        danger
      />
    );
  } else if (!answer) {
    status = <Note text="Loading activity…" />;
  } else if (mismatched) {
    status = (
      <Note text="This environment's server answered for a different run. Update it to inspect this selection." />
    );
  } else if (answer.runs.length === 0) {
    status = <Note text="No runs yet. Loads and tokens appear here once the thread starts work." />;
  }

  return (
    <Sheet title="Inspect" onClose={props.onClose}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={items}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        estimatedItemSize={72}
        recycleItems={false}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: Math.max(20, insets.bottom),
        }}
        ListHeaderComponent={
          <View className="gap-2 pb-2">
            <SegmentedControl
              role="tab"
              selected={section}
              onSelect={setSection}
              options={SECTIONS}
            />
            <InspectControls
              section={section}
              selection={effective}
              answer={answer}
              time={time}
              refreshing={read.isPending}
              canRefresh={view.kind !== "denied" && view.kind !== "older-server"}
              onSelect={setSelection}
              onRefresh={read.refresh}
            />
            {status}
            {shown && shown.runs.length > 0 ? (
              section === "loads" ? (
                <LoadsSummary loads={shown.loads.length} />
              ) : (
                <TokensSummary usage={usage} allRuns={effective.kind === "all"} />
              )
            ) : null}
          </View>
        }
        ListFooterComponent={
          shown && shown.runs.length > 0 ? (
            <Text className="px-1 pt-3 font-sans text-xs text-foreground-muted">
              {section === "loads"
                ? `Loads include failed requests. An inferred shell read does not prove the whole file reached the model, and provider instruction loads may be missing. Output measures tool-result text, not file size or billed input. ${shown.estimateMethod}`
                : "Provider-reported main-agent totals. Local commands are excluded and missing usage stays unknown. Cache reads are part of input and reasoning is part of output; other input and output are subagent or compaction usage reported separately."}
            </Text>
          ) : null
        }
        renderItem={({ item }) =>
          item.kind === "load" ? (
            <LoadRowView row={item.row} time={time} />
          ) : (
            <TurnRowView row={item.row} time={time} />
          )
        }
      />
    </Sheet>
  );
}

function InspectControls(props: {
  readonly section: InspectSection;
  readonly selection: InspectRunSelection;
  readonly answer: ThreadInsights | null;
  readonly time: (iso: string) => string;
  readonly refreshing: boolean;
  readonly canRefresh: boolean;
  readonly onSelect: (selection: InspectRunSelection) => void;
  readonly onRefresh: () => void;
}) {
  const current = runMenuId(props.selection);
  const choices = [
    { id: runMenuId(LATEST_RUN), title: "Latest run" },
    ...(props.section === "tokens" ? [{ id: runMenuId({ kind: "all" }), title: "All runs" }] : []),
    ...[...(props.answer?.runs ?? [])].reverse().map((run) => ({
      id: runMenuId({ kind: "run", runId: run.id }),
      title: `Run ${run.ordinal}`,
      ...(run.startedAt ? { subtitle: `Started ${props.time(run.startedAt)}` } : {}),
    })),
  ];
  const label = runSelectionLabel(props.selection, props.answer);
  return (
    <View className="min-h-11 flex-row items-center gap-3 px-1">
      <Menu
        actions={choices.map((choice) => ({
          ...choice,
          ...(choice.id === current ? { state: "on" as const } : {}),
        }))}
        onPressAction={({ nativeEvent }) => {
          const next = parseRunMenuId(nativeEvent.event);
          if (next) props.onSelect(next);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Inspect run, ${label}`}
          accessibilityHint="Chooses which run to inspect"
          className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
        >
          <Text className="min-w-0 flex-1 font-t3-medium text-sm text-foreground" numberOfLines={1}>
            {label}
          </Text>
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        </Pressable>
      </Menu>
      <Button
        label="Refresh"
        size="compact"
        tone="secondary"
        disabled={!props.canRefresh}
        loading={props.refreshing}
        onPress={props.onRefresh}
      />
    </View>
  );
}

function LoadsSummary(props: { readonly loads: number }) {
  return (
    <Text className="px-1 font-sans text-xs text-foreground-muted">
      {props.loads === 0
        ? "No file or skill activity was identified for this run."
        : `${props.loads} ${props.loads === 1 ? "event" : "events"}`}
    </Text>
  );
}

function TokensSummary(props: {
  readonly usage: ReturnType<typeof usageForAnswer>;
  readonly allRuns: boolean;
}) {
  const totals = usageTotals(props.usage);
  if (props.usage.length === 0) {
    return (
      <Text className="px-1 font-sans text-xs text-foreground-muted">
        {props.allRuns
          ? "No provider usage recorded for this thread."
          : "No provider usage recorded for this run."}
      </Text>
    );
  }
  const turns = `${totals.measuredTurns} measured ${totals.measuredTurns === 1 ? "turn" : "turns"}`;
  return (
    <View className="gap-2 px-1">
      <View className="flex-row gap-3">
        {(
          [
            ["Main input", totals.input],
            ["Main output", totals.output],
          ] as const
        ).map(([label, value]) => {
          const text = value === null ? "Unknown" : formatCount(value);
          return (
            <View
              key={label}
              accessible
              accessibilityLabel={`${label} ${text}`}
              className="min-w-0 flex-1 gap-0.5 rounded-md border border-border-subtle px-3 py-2"
            >
              <Text className="font-sans text-xs text-foreground-muted">{label}</Text>
              <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
                {text}
              </Text>
            </View>
          );
        })}
      </View>
      <Text className="font-sans text-xs text-foreground-muted">
        {turns} · {totals.complete ? "Complete" : "Partial or unavailable"}
      </Text>
    </View>
  );
}

function LoadRowView(props: { readonly row: LoadRow; readonly time: (iso: string) => string }) {
  const { row } = props;
  const meta = [row.kind, row.evidence, row.toolName, props.time(row.at)].join(" · ");
  return (
    <View
      accessible
      accessibilityLabel={[row.title, row.status, row.parent, meta, row.output]
        .filter(Boolean)
        .join(", ")}
      className="min-h-12 gap-0.5 border-b border-border-subtle px-1 py-2"
    >
      <View className="flex-row items-start gap-2">
        <Text className="min-w-0 flex-1 font-t3-medium text-sm text-foreground">{row.title}</Text>
        <Text
          className={cn(
            "font-sans text-xs",
            row.failed ? "text-danger-foreground" : "text-foreground-muted",
          )}
        >
          {row.status}
        </Text>
      </View>
      {row.others ? (
        <Text className="font-sans text-xs text-foreground-secondary">{row.others}</Text>
      ) : null}
      {row.parent ? (
        <Text className="font-sans text-xs text-foreground-muted">{row.parent}</Text>
      ) : null}
      {row.label ? (
        <Text className="font-sans text-xs text-foreground-secondary">{row.label}</Text>
      ) : null}
      <Text className="font-sans text-xs text-foreground-muted">{meta}</Text>
      {row.output ? (
        <Text className="font-sans text-xs text-foreground-muted">{row.output}</Text>
      ) : null}
    </View>
  );
}

function TurnRowView(props: { readonly row: UsageRow; readonly time: (iso: string) => string }) {
  const { row } = props;
  const heading = `Turn ${row.ordinal} · ${props.time(row.at)}`;
  return (
    <View
      accessible
      accessibilityLabel={[heading, row.summary, row.details, row.notes].filter(Boolean).join(", ")}
      className="min-h-12 gap-1 border-b border-border-subtle px-1 py-2"
    >
      <View className="flex-row items-start gap-2">
        <Text className="min-w-0 flex-1 font-sans text-sm text-foreground">{heading}</Text>
        <Text className="font-sans text-xs text-foreground-secondary">{row.summary}</Text>
      </View>
      {row.inputBar || row.outputBar ? (
        <View className="gap-0.5">
          <UsageBar bar={row.inputBar} fill="bg-primary" />
          <UsageBar bar={row.outputBar} fill="bg-adaptive-emerald-600-400" />
        </View>
      ) : null}
      {row.details ? (
        <Text className="font-sans text-xs text-foreground-muted">{row.details}</Text>
      ) : null}
      {row.notes ? (
        <Text className="font-sans text-xs text-foreground-muted">{row.notes}</Text>
      ) : null}
    </View>
  );
}

/** A turn's count against the largest turn; the faint lead is its cached or reasoning share. */
function UsageBar(props: { readonly bar: UsageRow["inputBar"]; readonly fill: string }) {
  if (!props.bar) return <View className="h-1.5" />;
  return (
    <View className="relative h-1.5 overflow-hidden rounded-xs bg-subtle">
      <View
        className={cn("absolute inset-y-0 left-0 rounded-xs", props.fill)}
        style={{ width: `${props.bar.total * 100}%` }}
      />
      <View
        className="absolute inset-y-0 left-0 rounded-xs bg-sheet opacity-50"
        style={{ width: `${props.bar.subset * 100}%` }}
      />
    </View>
  );
}
