import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { SymbolView } from "../../components/ui/AppSymbol";
import { createInboxDismissal } from "../inbox/inboxDismissal";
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
  readonly onClose: () => void;
}) {
  const { thread, parentChat } = props;
  const [openedAt] = useState(() => new Date().toISOString());
  const [openingParent, setOpeningParent] = useState(false);
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the native dismissal fallback when the sheet unmounts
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

  return (
    <Sheet
      title="Thread details"
      open={!openingParent}
      onClose={() => dismissal.complete(openingParent ? finish : props.onClose)}
    >
      <FitSheet header={null} contentContainerClassName="px-5 pb-5 pt-2">
        <Text selectable className="pb-3 text-lg font-t3-semibold">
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
