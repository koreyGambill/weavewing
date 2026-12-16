import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { effectiveSnoozed } from "@weave/client-runtime/state/thread-settled";
import { formatModelSlugName } from "@weave/shared/model";
import { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { SymbolView } from "../../components/ui/AppSymbol";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import { ThreadInstructions } from "./instructions/ThreadInstructions";
import { resolveThreadListV2Status } from "./threadListV2";
import { threadRowStatusPresentation } from "./thread-row-status";

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function ThreadDetailsSheet(props: {
  readonly thread: EnvironmentThreadShell;
  readonly projectName?: string;
  readonly computerName?: string;
  readonly parentChat?: { readonly title: string; readonly onOpen?: () => void };
  /** False for an unsaved draft, which has no instructions to read yet. */
  readonly savedThread: boolean;
  readonly onClose: () => void;
}) {
  const { thread, parentChat } = props;
  const [openedAt] = useState(() => new Date().toISOString());
  const [openingParent, setOpeningParent] = useState(false);
  const [dismissal] = useState(createInboxDismissal);
  const [showInstructions, setShowInstructions] = useState(false);
  const insets = useSafeAreaInsets();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the native dismissal fallback when the sheet unmounts
  useEffect(() => dismissal.dispose, [dismissal]);
  const finish = () => {
    props.onClose();
    parentChat?.onOpen?.();
  };
  const status = threadRowStatusPresentation(resolveThreadListV2Status(thread), false, false);
  const statusLabel = thread.archivedAt
    ? "Archived"
    : effectiveSnoozed(thread, { now: openedAt })
      ? "Snoozed"
      : (status?.accessibilityLabel ??
        (thread.settledOverride === "settled" ? "Settled" : "Ready"));
  const fields = [
    ["Project", props.projectName],
    ["Computer", props.computerName],
    ["Status", statusLabel],
    ["Model", formatModelSlugName(thread.modelSelection.model)],
    ["Created", dateTime.format(new Date(thread.createdAt))],
    ["Last updated", dateTime.format(new Date(thread.updatedAt))],
    ["Thread ID", thread.id],
  ] as const;
  const proposed = (thread.recordDraftCount ?? 0) + (thread.pendingDecisionCount ?? 0);
  const close = () => dismissal.complete(openingParent ? finish : props.onClose);

  if (showInstructions) {
    return (
      <Sheet
        title="Instructions"
        fullHeight
        onClose={close}
        onBack={() => setShowInstructions(false)}
      >
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            gap: 12,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(20, insets.bottom),
          }}
        >
          {Platform.OS === "android" ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to thread details"
              onPress={() => setShowInstructions(false)}
              className="min-h-11 flex-row items-center gap-1.5 self-start rounded-xl px-2 active:bg-subtle"
            >
              <SymbolView name="chevron.left" size={13} tintColorClassName="accent-primary-text" />
              <Text className="font-weave-medium text-sm text-primary-text">Thread details</Text>
            </Pressable>
          )}
          <ThreadInstructions
            key={JSON.stringify([thread.environmentId, thread.id])}
            threadRef={{ environmentId: thread.environmentId, threadId: thread.id }}
          />
        </ScrollView>
      </Sheet>
    );
  }

  return (
    <Sheet title="Thread details" open={!openingParent} onClose={close}>
      <FitSheet header={null} contentContainerClassName="px-5 pb-5 pt-2">
        <Text selectable className="pb-3 text-lg font-weave-semibold">
          {thread.title}
        </Text>
        {parentChat?.onOpen ? (
          <Pressable
            accessibilityRole="link"
            className="flex-row items-center gap-3 border-b border-border-subtle py-2.5 active:opacity-60"
            onPress={() => {
              setOpeningParent(true);
              dismissal.arm(finish);
            }}
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-xs text-foreground-muted">Parent chat</Text>
              <Text>{parentChat.title}</Text>
            </View>
            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
          </Pressable>
        ) : parentChat ? (
          <View className="gap-0.5 border-b border-border-subtle py-2.5">
            <Text className="text-xs text-foreground-muted">Parent chat</Text>
            <Text selectable>{parentChat.title}</Text>
          </View>
        ) : null}
        {props.savedThread ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              proposed > 0 ? `Instructions, ${proposed} proposed` : "Instructions"
            }
            accessibilityHint="Shows the standing instructions and decisions agents follow in this thread, with proposals and history"
            className="flex-row items-center gap-3 border-b border-border-subtle py-2.5 active:opacity-60"
            onPress={() => setShowInstructions(true)}
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <Text>Instructions</Text>
              {proposed > 0 ? (
                <Text className="text-xs text-foreground-muted">{`${proposed} proposed`}</Text>
              ) : null}
            </View>
            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
          </Pressable>
        ) : null}
        {fields.map(([label, value]) =>
          value ? (
            <View key={label} className="gap-0.5 border-b border-border-subtle py-2.5">
              <Text className="text-xs text-foreground-muted">{label}</Text>
              <Text selectable>{value}</Text>
            </View>
          ) : null,
        )}
      </FitSheet>
    </Sheet>
  );
}
