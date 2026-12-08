import { LegendList } from "@legendapp/list/react-native";
import {
  AuthOrchestrationReadScope,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Sheet } from "../../../components/ui/Sheet";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { readEnvironmentScope } from "../../../state/session";
import { useThreadLineage } from "../../../state/thread-lineage";
import { SheetNote as Note } from "../SheetNote";
import { ThreadGlyph } from "../ThreadGlyph";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import { answerArtifactView } from "../waiting/answerArtifact.logic";
import {
  lineageRowDetail,
  PARENT_RELATION_LABELS,
  type LineageGroupId,
  type ThreadLineage,
  type ThreadLineageOrigin,
} from "./threadLineage.logic";

type LineageItem =
  | { readonly kind: "header"; readonly key: string; readonly title: string }
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly thread: OrchestrationV2ThreadShell;
      readonly relation: string;
    }
  | { readonly kind: "parent-missing"; readonly key: string; readonly loading: boolean };

const BRANCH_RELATIONS: Record<LineageGroupId, string> = {
  "side-chats": "Side chat",
  forks: "Fork",
  siblings: "Branch of the parent",
};

function lineageItems(lineage: ThreadLineage, familyPending: boolean): LineageItem[] {
  const items: LineageItem[] = [];
  if (lineage.parentThreadId !== null) {
    items.push({ kind: "header", key: "header:parent", title: "Parent" });
    items.push(
      lineage.parent === null
        ? { kind: "parent-missing", key: "parent-missing", loading: familyPending }
        : {
            kind: "thread",
            key: `parent:${lineage.parent.id}`,
            thread: lineage.parent,
            relation: PARENT_RELATION_LABELS[lineage.parentRelation ?? "fork"],
          },
    );
  }
  for (const group of lineage.groups) {
    items.push({ kind: "header", key: `header:${group.id}`, title: group.title });
    for (const thread of group.threads) {
      items.push({
        kind: "thread",
        key: `${group.id}:${thread.id}`,
        thread,
        relation: BRANCH_RELATIONS[group.id],
      });
    }
  }
  return items;
}

/**
 * The thread's parent, side chats, forks and its parent's other branches, read only. Tapping a
 * row closes the sheet, then opens that thread. Subagents stay in the Agents sheet.
 */
export function ThreadLineageSheet(props: {
  readonly threadRef: ScopedThreadRef;
  readonly selectedThread?: ThreadLineageOrigin;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const navigation = useDismissThenOpenThread(props.onClose, (target) =>
    readEnvironmentScope(target.environmentId, AuthOrchestrationReadScope),
  );
  const { lineage, family, canRead, refresh } = useThreadLineage(
    props.threadRef,
    props.selectedThread,
  );
  const view = answerArtifactView(family);
  const denied = view.kind === "denied";
  const items = denied || !canRead ? [] : lineageItems(lineage, view.kind === "loading");
  const openThread = (threadId: ThreadId) =>
    navigation.openThread({ environmentId: props.threadRef.environmentId, threadId });

  let status: ReactNode = null;
  if (denied) {
    status = <Note text="This device can no longer read this thread." />;
  } else if (!canRead) {
    status = <Note text="Loading lineage…" />;
  } else if (view.kind === "failed" || view.kind === "missing" || view.kind === "older-server") {
    status = (
      <Note
        text={`Could not load every branch. ${view.kind === "failed" ? view.message : ""}`.trim()}
        onRetry={refresh}
        retrying={family.isPending}
        danger
      />
    );
  } else if (items.length === 0) {
    status =
      view.kind === "loading" ? (
        <Note text="Loading lineage…" />
      ) : (
        <Note text="No parent, forks or side chats yet. Fork from a reply to start a branch." />
      );
  }

  return (
    <Sheet title="Lineage" open={navigation.open} onClose={navigation.onSheetClose}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={items}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        estimatedItemSize={60}
        recycleItems={false}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: Math.max(20, insets.bottom),
        }}
        ListHeaderComponent={status}
        renderItem={({ item }) =>
          item.kind === "header" ? (
            <Text
              accessibilityRole="header"
              className="px-1 pt-4 pb-1 font-weave-medium text-xs text-foreground-muted"
            >
              {item.title}
            </Text>
          ) : item.kind === "parent-missing" ? (
            <View className="min-h-14 justify-center border-b border-border-subtle px-1 py-2">
              <Text className="font-sans text-sm text-foreground-secondary">
                {item.loading ? "Loading parent…" : "Parent thread unavailable on this device"}
              </Text>
            </View>
          ) : (
            <LineageRow item={item} onOpen={openThread} />
          )
        }
      />
    </Sheet>
  );
}

function LineageRow(props: {
  readonly item: Extract<LineageItem, { kind: "thread" }>;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const { thread } = props.item;
  const title = thread.title.trim() || "Untitled thread";
  const detail = lineageRowDetail({ thread, relation: props.item.relation });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${title}, ${detail}`}
      onPress={() => props.onOpen(thread.id)}
      className="min-h-14 flex-row items-center gap-3 border-b border-border-subtle px-1 py-2 active:opacity-60"
    >
      <ThreadGlyph
        threadId={thread.id}
        seed={thread.glyphSeed}
        working={thread.activityRunStatus != null}
        attention={thread.pendingRuntimeRequest !== null}
        size={32}
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="font-weave-medium text-sm text-foreground" numberOfLines={2}>
          {title}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted" numberOfLines={1}>
          {detail}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={13} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}
