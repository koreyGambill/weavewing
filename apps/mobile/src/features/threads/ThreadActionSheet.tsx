import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { canSnooze } from "@weave/client-runtime/state/thread-settled";
import { threadLabelAccent } from "@weave/client-runtime/thread-label-colors";
import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import type { SnoozePresetSetting } from "@weave/contracts/settings";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { IconButton } from "../../components/ui/IconButton";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { useLargeText } from "../../components/ui/useLargeText";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { appAtomRegistry } from "../../state/atom-registry";
import { useThreadLabelColors } from "../../state/thread-label-colors";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import {
  THREAD_FILTER_KIND,
  type ThreadFilterValue,
  type ThreadListFilterState,
} from "../home/useThreadListFilters";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useCanSettleDelegates, useSettleFinishedDelegates } from "./settleFinishedDelegates";
import { snoozeFromMenu } from "./snoozeFromMenu";
import { getThreadListV2NewBranchMenuTitle } from "./thread-list-v2-row-appearance";
import {
  threadSheetActions,
  type ThreadSheetAction,
  type ThreadSheetActionId,
  type ThreadSheetPage,
} from "./threadActionSheet.logic";
import { promptThreadLabel } from "./threadLabelActions";
import { resolveThreadListV2SnoozePresets } from "./threadListV2";
import type { ThreadMoveDestination } from "./threadOrder";
import { useMarkThreadUnread } from "./useMarkThreadUnread";

type OnThread = (thread: EnvironmentThreadShell) => void;

/** What a thread's row hands its sheet: what the list offers for it, and how to do it. */
export interface ThreadActionSource {
  readonly thread: EnvironmentThreadShell;
  readonly variant: "card" | "slim";
  readonly snoozed?: boolean | undefined;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozePresets: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly pinningSupported: boolean;
  readonly autoSettleOptOutSupported: boolean;
  readonly titleRegenerationSupported: boolean;
  readonly reorderSupported?: boolean | undefined;
  readonly groupNames?: readonly string[] | undefined;
  readonly onRememberGroup?: ((name: string) => void) | undefined;
  readonly canMoveUp?: boolean | undefined;
  readonly canMoveDown?: boolean | undefined;
  readonly moveUpTarget?: string | undefined;
  readonly moveDownTarget?: string | undefined;
  readonly onMoveThread?:
    | ((thread: EnvironmentThreadShell, direction: ThreadMoveDestination) => void)
    | undefined;
  readonly onDeleteThread: OnThread;
  readonly onNewThreadOnBranch: OnThread;
  readonly onRenameThread: OnThread;
  readonly onRegenerateThreadTitle: OnThread;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (thread: EnvironmentThreadShell, snoozedUntil: string) => void;
  readonly onUnsnoozeThread: OnThread;
  readonly onUnsettleThread: OnThread;
  readonly onArchiveThread: OnThread;
  readonly onPinThread: OnThread;
  readonly onUnpinThread: OnThread;
  readonly onSetThreadAutoSettle: (thread: EnvironmentThreadShell, enabled: boolean) => void;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly pr: ThreadPrPresentation | null;
  /** How the thread is doing and where it runs, in words. */
  readonly summary: string;
  readonly onDismissWoke: (() => void) | null;
  readonly onCustomSnooze: () => void;
}

/** The sheet of the thread whose row was held, for the list that renders it. */
export function useThreadActionSheet(
  labels: readonly string[],
  filters: Pick<ThreadListFilterState, "valuesOf" | "toggle">,
) {
  const [source, setSource] = useState<ThreadActionSource | null>(null);
  return {
    open: setSource,
    sheet:
      source === null ? null : (
        <ThreadActionSheet
          source={source}
          labels={labels}
          filters={filters}
          onClose={() => setSource(null)}
        />
      ),
  };
}

const PAGE_TITLE: Record<ThreadSheetPage, string> = {
  labels: "Labels",
  snooze: "Snooze until",
  folder: "Move to folder",
  arrange: "Arrange",
  "auto-settle": "Auto-settle",
  copy: "Copy",
};

function QuickButton(props: { readonly action: ThreadSheetAction; readonly onPress: () => void }) {
  const { action } = props;
  const large = useLargeText();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: action.disabled === true }}
      accessibilityHint={action.page ? "Shows the choices in this sheet" : undefined}
      disabled={action.disabled}
      onPress={props.onPress}
      className={cn(
        "items-center gap-1 active:opacity-60",
        large ? "w-1/3" : "min-w-0 flex-1",
        action.disabled && "opacity-45",
      )}
    >
      <View className="size-12 items-center justify-center rounded-full bg-grouped-card">
        <SymbolView
          name={action.icon}
          size={21}
          tintColorClassName={action.destructive ? "accent-danger-foreground" : "accent-foreground"}
          type="monochrome"
        />
      </View>
      <Text
        className={cn(
          "text-center text-xs",
          action.destructive ? "text-danger-foreground" : "text-foreground-muted",
        )}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {action.label}
      </Text>
    </Pressable>
  );
}

function SheetLine(props: {
  readonly icon?: AppSymbolName;
  readonly leading?: ReactNode;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly opensPage?: boolean;
  /** Set where the line is one of several choices, or can be on and off. */
  readonly checked?: boolean;
  readonly multiple?: boolean;
  readonly onPress: () => void;
}) {
  const { checked } = props;
  return (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : props.multiple ? "checkbox" : "radio"}
      accessibilityLabel={props.detail ? `${props.label}, ${props.detail}` : props.label}
      accessibilityState={{
        disabled: props.disabled === true,
        ...(checked === undefined ? {} : { checked }),
      }}
      accessibilityHint={props.opensPage ? "Shows the choices in this sheet" : undefined}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-11 flex-row items-center gap-3 px-5 py-1.5 active:bg-subtle",
        props.disabled && "opacity-45",
      )}
    >
      {props.icon || props.leading ? (
        <View className="w-6 items-center">
          {props.leading ?? (
            <SymbolView
              name={props.icon!}
              size={20}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          )}
        </View>
      ) : null}
      <View className="min-w-0 flex-1">
        <Text className="text-base text-foreground">{props.label}</Text>
        {props.detail ? (
          <Text className="text-xs text-foreground-muted">{props.detail}</Text>
        ) : null}
      </View>
      {props.opensPage || checked ? (
        <SymbolView
          name={checked ? "checkmark" : "chevron.right"}
          size={checked ? 18 : 14}
          tintColorClassName={checked ? "accent-primary-text" : "accent-icon-muted"}
          type="monochrome"
          weight={checked ? "semibold" : "regular"}
        />
      ) : null}
    </Pressable>
  );
}

function ThreadActionSheet(props: {
  readonly source: ThreadActionSource;
  readonly labels: readonly string[];
  readonly filters: Pick<ThreadListFilterState, "valuesOf" | "toggle">;
  readonly onClose: () => void;
}) {
  const { source } = props;
  const ref = { environmentId: source.thread.environmentId, threadId: source.thread.id };
  // The sheet stays open while its labels change, so it reads the thread as it is now.
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(ref)) ?? source.thread;
  const [page, setPage] = useState<ThreadSheetPage | null>(null);
  // What a chosen action does once the sheet is gone; null while it is open.
  const [next, setNext] = useState<(() => void) | null>(null);
  const [openedAt] = useState(() => new Date().toISOString());
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the native sheet's dismissal fallback if its screen unmounts
  useEffect(() => dismissal.dispose, [dismissal]);
  const markThreadUnread = useMarkThreadUnread();
  const settleDelegates = useSettleFinishedDelegates();
  const snoozePresets = resolveThreadListV2SnoozePresets({
    secondary: "snooze",
    now: openedAt,
    presets: source.snoozePresets,
  });
  const { quick, lines } = threadSheetActions({
    settled: source.variant === "slim" && source.snoozed !== true,
    snoozed: source.snoozed === true,
    pinned: thread.pinnedAt != null,
    woke: source.onDismissWoke !== null,
    canSnoozeNow: canSnooze(thread, { now: openedAt }),
    newThreadLabel: thread.branch ? getThreadListV2NewBranchMenuTitle(thread.branch) : null,
    pullRequestsLabel: source.pr?.accessibilityLabel ?? null,
    regeneratingTitle: thread.titleRegeneration != null,
    canSettleDelegates: useCanSettleDelegates(thread),
    canFile: source.groupNames !== undefined,
    canArrange: source.reorderSupported === true,
    supports: {
      settlement: source.settlementSupported,
      snooze: source.snoozeSupported,
      pinning: source.pinningSupported,
      autoSettleOptOut: source.autoSettleOptOutSupported,
      titleRegeneration: source.titleRegenerationSupported,
    },
  });

  // What follows may open a dialog or another screen, which cannot show above a closing sheet.
  const finish = (then: (() => void) | null) => {
    props.onClose();
    then?.();
  };
  const leave = (then: () => void) => {
    if (next !== null) return;
    setNext(() => then);
    dismissal.arm(() => finish(then));
  };
  const run: Record<Exclude<ThreadSheetActionId, ThreadSheetPage>, () => void> = {
    settle: () => void source.onSettleThread(thread),
    unsettle: () => source.onUnsettleThread(thread),
    unsnooze: () => source.onUnsnoozeThread(thread),
    "mark-unread": () => void markThreadUnread(ref),
    rename: () => source.onRenameThread(thread),
    delete: () => source.onDeleteThread(thread),
    "pull-requests": () => {
      if (source.pr) source.onOpenThreadPullRequests(thread, source.pr);
    },
    "dismiss-woke": () => source.onDismissWoke?.(),
    "new-thread-on-branch": () => source.onNewThreadOnBranch(thread),
    "regenerate-title": () => source.onRegenerateThreadTitle(thread),
    pin: () => source.onPinThread(thread),
    unpin: () => source.onUnpinThread(thread),
    "settle-delegates": () => settleDelegates(thread),
    archive: () => source.onArchiveThread(thread),
  };
  const press = ({ id, page: opened }: ThreadSheetAction) => {
    if (opened) setPage(opened);
    else leave(run[id as keyof typeof run]);
  };

  return (
    <Sheet
      title={page === null ? thread.title : PAGE_TITLE[page]}
      hideBar={page === null}
      initialHeight={0.75}
      open={next === null}
      onClose={() => dismissal.complete(() => finish(next))}
      {...(page === null ? {} : { onBack: () => setPage(null), backLabel: "Back to all actions" })}
    >
      <FitSheet
        header={
          page === null ? (
            <View className="flex-row items-start gap-3 pt-5 pr-3 pl-5">
              <View className="min-w-0 flex-1 gap-1 pb-3">
                <Text
                  accessibilityRole="header"
                  // Padding of its own starts it level with the close button, which a screen reader reads next.
                  className="pt-2.5 text-base font-weave-bold text-foreground"
                  numberOfLines={3}
                >
                  {thread.title}
                </Text>
                <Text className="text-xs text-foreground-muted">{source.summary}</Text>
              </View>
              <IconButton
                icon="xmark"
                accessibilityLabel="Close thread actions"
                onPress={() => leave(() => {})}
              />
            </View>
          ) : null
        }
        contentContainerClassName="pt-1"
      >
        {page === "labels" ? (
          <LabelChoices thread={thread} labels={props.labels} />
        ) : page === "snooze" ? (
          <>
            {snoozePresets.map((preset) => (
              <SheetLine
                key={preset.id}
                label={preset.label}
                detail={preset.whenLabel}
                onPress={() =>
                  leave(() =>
                    snoozeFromMenu({
                      event: `snooze:${preset.id}`,
                      displayedPresets: snoozePresets,
                      now: new Date(),
                      presets: source.snoozePresets,
                      onSnooze: (until) => source.onSnoozeThread(thread, until),
                    }),
                  )
                }
              />
            ))}
            <SheetLine label="Custom…" onPress={() => leave(source.onCustomSnooze)} />
          </>
        ) : page === "folder" ? (
          <FolderChoices
            thread={thread}
            names={source.groupNames ?? []}
            onRemember={source.onRememberGroup}
            leave={leave}
          />
        ) : page === "arrange" ? (
          <>
            <SheetLine
              icon="line.3.horizontal"
              label="Arrange threads…"
              onPress={() => leave(() => appAtomRegistry.set(threadArrangementOpenAtom, true))}
            />
            {source.variant === "card" ? (
              <>
                <SheetLine
                  icon="arrow.up"
                  label="Move up"
                  disabled={source.canMoveUp !== true}
                  onPress={() =>
                    leave(() =>
                      source.onMoveThread?.(
                        thread,
                        source.moveUpTarget === undefined
                          ? "up"
                          : { targetId: source.moveUpTarget, placement: "before" },
                      ),
                    )
                  }
                />
                <SheetLine
                  icon="arrow.down"
                  label="Move down"
                  disabled={source.canMoveDown !== true}
                  onPress={() =>
                    leave(() =>
                      source.onMoveThread?.(
                        thread,
                        source.moveDownTarget === undefined
                          ? "down"
                          : { targetId: source.moveDownTarget, placement: "after" },
                      ),
                    )
                  }
                />
              </>
            ) : null}
          </>
        ) : page === "auto-settle" ? (
          <>
            <SheetLine
              label="Follow settings"
              checked={thread.autoSettleDisabledAt == null}
              onPress={() => leave(() => source.onSetThreadAutoSettle(thread, true))}
            />
            <SheetLine
              label="Never"
              checked={thread.autoSettleDisabledAt != null}
              onPress={() => leave(() => source.onSetThreadAutoSettle(thread, false))}
            />
          </>
        ) : page === "copy" ? (
          <>
            <SheetLine
              icon="text.bubble"
              label="Thread"
              onPress={() =>
                leave(() => {
                  const target = threadChipCopyTarget(ref, thread.title);
                  void copyThreadReference(target).then((didCopy) => {
                    if (!didCopy)
                      Dialog.alert(target.failureTitle, "Try copying this thread again.");
                  });
                })
              }
            />
            <SheetLine
              icon="doc.on.doc"
              label="Thread ID"
              onPress={() => leave(() => copyTextWithHaptic(thread.id, { target: "thread-id" }))}
            />
          </>
        ) : (
          <>
            <View className="flex-row flex-wrap gap-y-3 px-3 pb-3">
              {quick.map((action) => (
                <QuickButton key={action.id} action={action} onPress={() => press(action)} />
              ))}
            </View>
            <FilterChoices
              values={props.filters.valuesOf(thread)}
              onPress={(value) => leave(() => props.filters.toggle(value))}
            />
            <View className="mx-5 mb-1 h-px bg-border-subtle" />
            {lines.map((action) => (
              <SheetLine
                key={action.id}
                icon={action.icon}
                label={action.label}
                disabled={action.disabled}
                opensPage={action.page !== undefined}
                onPress={() => press(action)}
              />
            ))}
          </>
        )}
      </FitSheet>
    </Sheet>
  );
}

/** What the thread belongs to. A tap leaves only the threads that share it, or all again. */
function FilterChoices(props: {
  readonly values: readonly ThreadFilterValue[];
  readonly onPress: (value: ThreadFilterValue) => void;
}) {
  const { themeAppearance } = useAppearancePreferences();
  const colors = useThreadLabelColors();
  const large = useLargeText();
  if (props.values.length === 0) return null;
  const chips = props.values.map((value) => {
    const { label, icon } = THREAD_FILTER_KIND[value.kind];
    return (
      <Pressable
        key={`${value.kind}:${value.id}`}
        accessibilityRole="button"
        accessibilityLabel={`${label} ${value.name}`}
        accessibilityHint={value.selected ? "Shows all threads again" : "Shows only these"}
        accessibilityState={{ selected: value.selected }}
        hitSlop={4}
        onPress={() => props.onPress(value)}
        className={cn(
          "min-h-9 flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-60",
          // A share of the sideways row's width would be a share of nothing.
          large ? "max-w-72" : "max-w-full",
          value.selected ? "border-primary bg-primary" : "border-border",
        )}
      >
        {value.kind === "provider" && !value.selected ? (
          <ProviderIcon provider={value.id} size={14} />
        ) : (
          <SymbolView
            name={icon}
            size={14}
            {...(value.kind === "label" && !value.selected
              ? { tintColor: threadLabelAccent(value.id, colors)[themeAppearance] }
              : {
                  tintColorClassName: value.selected
                    ? "accent-primary-foreground"
                    : "accent-icon-muted",
                })}
            type="monochrome"
          />
        )}
        <Text
          className={cn(
            "shrink text-sm font-weave-medium",
            value.selected ? "text-primary-foreground" : "text-foreground",
          )}
          numberOfLines={1}
        >
          {value.name}
        </Text>
      </Pressable>
    );
  });
  return (
    <View className="gap-2 pb-4">
      <Text className="px-5 text-xs text-foreground-muted" accessibilityRole="header">
        Filter by
      </Text>
      {large ? (
        // Wrapped, large chips would push every action below out of sight.
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-2 px-5"
        >
          {chips}
        </ScrollView>
      ) : (
        <View className="flex-row flex-wrap gap-2 px-5">{chips}</View>
      )}
    </View>
  );
}

/** Every label in the list. A tap sets one on the thread or takes it off, and the sheet stays. */
function LabelChoices(props: {
  readonly thread: EnvironmentThreadShell;
  readonly labels: readonly string[];
}) {
  const { thread } = props;
  const setTag = useAtomCommand(threadEnvironment.setTag);
  const { themeAppearance } = useAppearancePreferences();
  const colors = useThreadLabelColors();
  // A label taken off its last thread keeps its line, so it can be set again at the same place.
  const [opened] = useState(() => new Set([...props.labels, ...(thread.tags ?? [])]));
  const names = [...new Set([...opened, ...props.labels, ...(thread.tags ?? [])])].sort((a, b) =>
    a.localeCompare(b),
  );
  const byAgents = new Set(thread.agentTags?.map(({ tag }) => tag));
  const change = (tag: string, tagged: boolean) =>
    void setTag({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, tag, tagged },
    });
  return (
    <>
      <SheetLine
        icon="plus"
        label="New label…"
        onPress={() => promptThreadLabel(thread, (tag) => change(tag, true))}
      />
      {names.map((label) => {
        const on = thread.tags?.includes(label) === true;
        return (
          <SheetLine
            key={label}
            leading={
              <SymbolView
                name="tag.fill"
                size={18}
                tintColor={threadLabelAccent(label, colors)[themeAppearance]}
                type="monochrome"
              />
            }
            label={label}
            detail={on && byAgents.has(label) ? "Added by an agent" : undefined}
            checked={on}
            multiple
            onPress={() => change(label, !on)}
          />
        );
      })}
    </>
  );
}

function FolderChoices(props: {
  readonly thread: EnvironmentThreadShell;
  readonly names: readonly string[];
  readonly onRemember: ((name: string) => void) | undefined;
  readonly leave: (then: () => void) => void;
}) {
  const { thread, leave } = props;
  const setSidebarGroup = useAtomCommand(threadEnvironment.setSidebarGroup);
  const move = (group: string | null, remember = false) => {
    if (group === (thread.sidebarGroup ?? null)) return;
    void setSidebarGroup({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, group },
    }).then((result) => {
      if (remember && group !== null && result._tag === "Success") props.onRemember?.(group);
    });
  };
  return (
    <>
      <SheetLine
        icon="folder.badge.plus"
        label="New folder…"
        onPress={() =>
          leave(() =>
            Dialog.prompt({
              title: "New folder",
              initialValue: "",
              confirmText: "Create",
              onConfirm: (name) => {
                if (name.trim()) move(name.trim(), true);
              },
            }),
          )
        }
      />
      <SheetLine
        label="Ungrouped"
        checked={!thread.sidebarGroup}
        onPress={() => leave(() => move(null))}
      />
      {props.names.map((name) => (
        <SheetLine
          key={name}
          label={name}
          checked={name === thread.sidebarGroup}
          onPress={() => leave(() => move(name))}
        />
      ))}
    </>
  );
}
