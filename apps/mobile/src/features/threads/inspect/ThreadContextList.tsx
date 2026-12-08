import { LegendList } from "@legendapp/list/react-native";
import type { ScopedThreadRef } from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { cn } from "../../../lib/cn";
import { useNowMinuteMs } from "../../../lib/clock";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { useThreadContext } from "../../../state/thread-insights";
import { SheetNote as Note } from "../SheetNote";
import { useMessageTimeFormatter } from "../useMessageTimeFormatter";
import { answerArtifactView } from "../waiting/answerArtifact.logic";
import {
  contextPageMatches,
  contextRecordRow,
  contextRequest,
  olderContextCursor,
  type ContextRecordRow,
} from "./threadContext.logic";

/** A thread's per-run context records, newest first, a page at a time. Rows expand on tap. */
export function ThreadContextList(props: {
  readonly threadRef: ScopedThreadRef;
  readonly sections: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const [beforeOrdinal, setBeforeOrdinal] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const read = useThreadContext(props.threadRef, contextRequest(beforeOrdinal));
  const view = answerArtifactView(read);
  const now = useNowMinuteMs();
  const formatTime = useMessageTimeFormatter();
  const time = (iso: string) => formatTime(iso, now);
  const blocked = view.kind === "denied" || view.kind === "older-server";
  const answer = view.kind === "ready" || view.kind === "failed" ? read.data : null;
  const mismatched =
    answer !== null && !contextPageMatches(answer, props.threadRef.threadId, beforeOrdinal);
  const shown = mismatched ? null : answer;
  const rows = shown ? shown.records.map(contextRecordRow) : [];
  const older = shown ? olderContextCursor(shown, beforeOrdinal) : null;

  let status: ReactNode = null;
  if (view.kind === "denied") {
    status = <Note text="This device can no longer read this thread." />;
  } else if (view.kind === "older-server") {
    status = (
      <Note text="This environment's server is too old to show context records. Update it, or open the thread on web or desktop." />
    );
  } else if (view.kind === "failed" || view.kind === "missing") {
    status = (
      <Note
        text={`Could not load context records. ${view.kind === "failed" ? view.message : ""}`.trim()}
        onRetry={read.refresh}
        retrying={read.isPending}
        retrySize="default"
        danger
        selectable={false}
      />
    );
  } else if (!answer) {
    status = <Note text="Loading context…" />;
  } else if (mismatched) {
    status = (
      <Note text="This environment's server answered with a different page. Update it to page through context records." />
    );
  } else if (rows.length === 0) {
    status = (
      <Note
        text={
          beforeOrdinal === null
            ? "No runs recorded yet. Context appears here once the thread starts work."
            : "No older runs."
        }
      />
    );
  }

  const toggle = (key: string) => {
    const next = new Set(expanded);
    if (!next.delete(key)) next.add(key);
    setExpanded(next);
  };

  return (
    <LegendList
      // A fresh scroll view per page starts each page at its newest run.
      key={`context:${beforeOrdinal ?? "latest"}`}
      renderScrollComponent={NativeScrollView}
      data={blocked ? [] : rows}
      keyExtractor={(row) => row.key}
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
          {props.sections}
          <View className="min-h-11 flex-row items-center gap-3 px-1">
            <Text className="min-w-0 flex-1 font-weave-medium text-sm text-foreground">
              {beforeOrdinal === null ? "Latest runs" : `Runs before Run ${beforeOrdinal}`}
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
          {!blocked && rows.length > 0 ? (
            <Text className="px-1 font-sans text-xs text-foreground-muted">
              Repeated reads and groups with at least 32 KB of recorded output are flagged. Input is
              billed input across model calls. ? means unknown.
            </Text>
          ) : null}
        </View>
      }
      ListFooterComponent={
        blocked ? null : (
          <View className="gap-3 pt-3">
            {beforeOrdinal !== null || older !== null ? (
              <View className="flex-row gap-3 px-1">
                <Button
                  label="Latest"
                  disabled={beforeOrdinal === null}
                  onPress={() => setBeforeOrdinal(null)}
                />
                <Button
                  label="Older runs"
                  disabled={older === null}
                  onPress={() => setBeforeOrdinal(older)}
                />
              </View>
            ) : null}
            {shown ? (
              <Text className="px-1 font-sans text-xs text-foreground-muted">{shown.coverage}</Text>
            ) : null}
          </View>
        )
      }
      extraData={expanded}
      renderItem={({ item }) => (
        <ContextRecordView
          row={item}
          expanded={expanded.has(item.key)}
          onToggle={() => toggle(item.key)}
          time={time}
        />
      )}
    />
  );
}

function ContextRecordView(props: {
  readonly row: ContextRecordRow;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly time: (iso: string) => string;
}) {
  const { row } = props;
  const heading = `${row.title} · ${row.model}`;
  const requested = `Requested ${props.time(row.requestedAt)}`;
  return (
    <View className="border-b border-border-subtle">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${heading}, ${row.summary}, ${requested}`}
        accessibilityHint={props.expanded ? "Hides its context" : "Shows its context"}
        accessibilityState={{ expanded: props.expanded }}
        onPress={props.onToggle}
        className="min-h-14 flex-row items-start gap-1.5 px-1 py-2 active:opacity-60"
      >
        <View className="pt-1">
          <SymbolView
            name={props.expanded ? "chevron.down" : "chevron.right"}
            size={11}
            tintColorClassName="accent-foreground-muted"
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-weave-medium text-sm text-foreground">{heading}</Text>
          <Text className="font-sans text-xs text-foreground-secondary">{row.summary}</Text>
          <Text className="font-sans text-xs text-foreground-muted">{requested}</Text>
        </View>
      </Pressable>
      {props.expanded ? <ContextRecordDetails row={row} /> : null}
    </View>
  );
}

function ContextRecordDetails(props: { readonly row: ContextRecordRow }) {
  const { row } = props;
  return (
    <View className="gap-3 pb-3 pl-5 pr-1">
      <Text className="font-sans text-xs text-foreground-secondary">{row.usage}</Text>
      <View className="gap-1">
        <Text className="font-weave-medium text-xs text-foreground">Instructions</Text>
        {row.instructions.length === 0 ? (
          <Text className="font-sans text-xs text-foreground-muted">
            Instruction capture unavailable for this run.
          </Text>
        ) : (
          row.instructions.map((snapshot) => (
            <View key={snapshot.key} className="gap-0.5">
              <Text className="font-sans text-xs text-foreground-muted">{snapshot.source}</Text>
              {snapshot.parts.map((part) => (
                <View key={part.key} className="flex-row items-start gap-2">
                  <Text
                    className={cn(
                      "min-w-0 flex-1 font-sans text-xs",
                      part.large ? "text-warning-foreground" : "text-foreground",
                    )}
                  >
                    {part.label}
                  </Text>
                  <Text className="font-sans text-xs text-foreground-muted">
                    {part.large ? `${part.size} · Large` : part.size}
                  </Text>
                </View>
              ))}
              {snapshot.files.map((file) => (
                <Text key={file.key} className="font-sans text-xs text-foreground-secondary">
                  {file.path} · {file.size}
                </Text>
              ))}
              <Text className="font-sans text-xs text-foreground-muted">{snapshot.tools}</Text>
            </View>
          ))
        )}
      </View>
      <View className="gap-1">
        <Text className="font-weave-medium text-xs text-foreground">Reads</Text>
        {row.reads.length === 0 ? (
          <Text className="font-sans text-xs text-foreground-muted">No reads recorded.</Text>
        ) : (
          row.reads.map((entry) => (
            <View key={entry.key} className="gap-0.5">
              <Text
                className={cn(
                  "font-sans text-xs",
                  entry.flagged ? "text-warning-foreground" : "text-foreground",
                )}
              >
                {entry.label}
              </Text>
              <Text className="font-sans text-xs text-foreground-muted">{entry.meta}</Text>
            </View>
          ))
        )}
      </View>
    </View>
  );
}
