import { AuthOrchestrationOperateScope, type EnvironmentId } from "@weave/contracts";
import type { SidebarThreadOrder } from "@weave/client-runtime/state/sidebar-grouping";
import { sidebarThreadLabels } from "@weave/client-runtime/state/sidebar-grouping";
import { resolveThreadActivityTimestamp } from "@weave/client-runtime/state/thread-sort";
import { useNowAfter } from "../../lib/clock";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { relativeTime } from "../../lib/time";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { useArcKeysByThread } from "../../state/thread-standings";
import { useThreadPr } from "../../state/use-thread-pr";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadRowState } from "./ThreadRowContent";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { canSnooze } from "@weave/client-runtime/state/thread-settled";
import { threadLabelAccent } from "@weave/client-runtime/thread-label-colors";
import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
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
import { threadEnvironment } from "../../state/threads";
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
  threadWakeReason,
  type ThreadSheetAction,
  type ThreadSheetActionId,
  type ThreadSheetPage,
} from "./threadActionSheet.logic";
import { promptThreadLabel } from "./threadLabelActions";
import {
  resolveThreadListV2SnoozeGateExpiryMs,
  resolveThreadListV2SnoozePresets,
  resolveThreadListV2WokeAt,
  threadShelf,
  type ThreadListV2ThreadListItem,
} from "./threadListV2";
import type { ThreadMoveDestination } from "./threadOrder";
import { useMarkThreadUnread } from "./useMarkThreadUnread";

type OnThread = (thread: EnvironmentThreadShell) => void;

/** What the list knows and can do, which a thread's sheet reads as it is now. */
export interface ThreadActionHost {
  readonly threads: readonly EnvironmentThreadShell[];
  /** The rows, for where a thread can move to. */
  readonly items: readonly { readonly type: string }[];
  readonly now: string;
  readonly queuedThreadKeys: ReadonlySet<string>;
  readonly filters: Pick<ThreadListFilterState, "valuesOf" | "toggle">;
  readonly grouping: {
    readonly order: SidebarThreadOrder;
    readonly groupNames: readonly string[];
    readonly rememberGroup: (name: string) => void;
  };
  readonly projectTitleOf: (thread: EnvironmentThreadShell) => string | undefined;
  /** The computer's name, or null where the whole list runs on one. */
  readonly environmentLabelOf: (thread: EnvironmentThreadShell) => string | null;
  readonly onMoveThread: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => unknown;
  readonly onDeleteThread: OnThread;
  readonly onNewThreadOnBranch: OnThread;
  readonly onRenameThread: OnThread;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => unknown;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => unknown;
  readonly onSnoozeThread: (thread: EnvironmentThreadShell, snoozedUntil: string) => unknown;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => unknown;
  readonly onUnsettleThread: OnThread;
  readonly onArchiveThread: OnThread;
  readonly onPinThread: (thread: EnvironmentThreadShell) => unknown;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => unknown;
  readonly onSetThreadAutoSettle: (thread: EnvironmentThreadShell, enabled: boolean) => unknown;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
}

const findThread = (
  threads: readonly EnvironmentThreadShell[],
  { environmentId, id }: Pick<EnvironmentThreadShell, "environmentId" | "id">,
) =>
  threads.find(
    (thread) =>
      thread.environmentId === environmentId && thread.id === id && thread.archivedAt === null,
  );

const sayThreadIsGone = () =>
  Dialog.alert(
    "This thread is no longer in the list",
    "It may have been archived or deleted on another device.",
  );

/**
 * The sheet of the thread whose row was held, and the picker for a snooze time of one's own. Both
 * belong to the list and to one thread, never to a row, which the list may give to another thread
 * while they are open.
 */
export function useThreadActionSheet(host: ThreadActionHost) {
  const [held, setHeld] = useState<EnvironmentThreadShell | null>(null);
  const [snoozing, setSnoozing] = useState<EnvironmentThreadShell | null>(null);
  return {
    open: setHeld,
    pickSnoozeTime: setSnoozing,
    sheet: (
      <>
        {held === null ? null : (
          <ThreadActionSheet
            key={scopedThreadKey(held.environmentId, held.id)}
            held={held}
            host={host}
            onPickSnoozeTime={setSnoozing}
            onClose={() => setHeld(null)}
          />
        )}
        {snoozing === null ? null : (
          // The iOS picker points at the view it is in.
          <View pointerEvents="none" className="absolute top-1/4 left-1/2 size-px">
            <CustomSnoozeSheet
              onClose={() => setSnoozing(null)}
              onSnooze={(until) => {
                const thread = findThread(host.threads, snoozing);
                if (thread) host.onSnoozeThread(thread, until);
                else sayThreadIsGone();
              }}
            />
          </View>
        )}
      </>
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
  readonly held: EnvironmentThreadShell;
  readonly host: ThreadActionHost;
  readonly onPickSnoozeTime: OnThread;
  readonly onClose: () => void;
}) {
  const { held, host } = props;
  const ref = { environmentId: held.environmentId, threadId: held.id };
  const listed = findThread(host.threads, held);
  // A thread that is gone keeps its last words on the sheet while it closes.
  const thread = listed ?? held;
  const environments = useAtomValue(threadListEnvironmentsAtom);
  const canOperate = useEnvironmentScope(held.environmentId, AuthOrchestrationOperateScope);
  const arcKeys = useArcKeysByThread(true).get(scopedThreadKey(held.environmentId, held.id));
  const state = useThreadRowState(thread);
  const pr = useThreadPr(thread);
  const [openedPage, setPage] = useState<ThreadSheetPage | null>(null);
  // What a chosen action does once the sheet is gone; null while it is open.
  const [next, setNext] = useState<(() => void) | null>(null);
  const [openedAt] = useState(() => new Date().toISOString());
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the native sheet's dismissal fallback if its screen unmounts
  useEffect(() => dismissal.dispose, [dismissal]);
  const markThreadUnread = useMarkThreadUnread();
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const settleDelegates = useSettleFinishedDelegates();
  const canSettleDelegates = useCanSettleDelegates(thread);

  const has = (ids: ReadonlySet<EnvironmentId>) => ids.has(thread.environmentId);
  const shelf = threadShelf(thread, { ...environments, ...host });
  const wokeAt =
    state.status === "ready" ? resolveThreadListV2WokeAt(thread, { now: host.now }) : null;
  const row = host.items.find(
    (item): item is ThreadListV2ThreadListItem =>
      item.type === "v2-thread" &&
      "item" in item &&
      findThread([(item as ThreadListV2ThreadListItem).item.thread], thread) !== undefined,
  );
  const snoozeSupported = has(environments.snoozeEnvironmentIds);
  const snoozeGateExpiryMs = snoozeSupported
    ? resolveThreadListV2SnoozeGateExpiryMs(thread, { now: thread.latestUserMessageAt ?? "" })
    : null;
  const snoozeGateNowMs = useNowAfter(snoozeGateExpiryMs === null ? null : snoozeGateExpiryMs + 1);
  const presets = environments.snoozePresetsByEnvironmentId.get(thread.environmentId);
  const snoozePresets = resolveThreadListV2SnoozePresets({
    secondary: "snooze",
    now: openedAt,
    presets,
  });
  const { quick, lines } = threadSheetActions({
    canOperate,
    settled: shelf === "settled",
    snoozed: shelf === "snoozed",
    pinned: thread.pinnedAt != null,
    wakeReason: wokeAt === null ? null : threadWakeReason(thread, wokeAt),
    canSnoozeNow: canSnooze(thread, { now: new Date(snoozeGateNowMs).toISOString() }),
    newThreadLabel: thread.branch ? getThreadListV2NewBranchMenuTitle(thread.branch) : null,
    pullRequest:
      pr === null
        ? null
        : {
            label:
              pr.kind === "stack" || pr.others > 0
                ? `Show ${pr.changeRequest.plural}`
                : `Open ${pr.changeRequest.singular}`,
            detail: pr.accessibilityLabel,
          },
    regeneratingTitle: thread.titleRegeneration != null,
    canSettleDelegates,
    canFile: has(environments.sidebarGroupEnvironmentIds),
    canArrange:
      thread.pinnedAt != null
        ? has(environments.pinReorderEnvironmentIds)
        : host.grouping.order === "fixed" && has(environments.activeReorderEnvironmentIds),
    supports: {
      settlement: has(environments.settlementEnvironmentIds),
      snooze: snoozeSupported,
      pinning: has(environments.pinningEnvironmentIds),
      autoSettleOptOut: has(environments.autoSettleOptOutEnvironmentIds),
      titleRegeneration: has(environments.titleRegenerationEnvironmentIds),
    },
  });
  // A choice that stopped being offered, such as snoozing a thread another device snoozed, closes.
  const page =
    [...quick, ...lines].find((action) => action.page === openedPage && !action.disabled)?.page ??
    null;
  const summary = [
    shelf === "snoozed" ? "Snoozed" : shelf === "settled" ? "Settled" : null,
    state.statusLabel?.accessibilityLabel ??
      relativeTime(resolveThreadActivityTimestamp(thread) ?? thread.createdAt),
    host.projectTitleOf(thread),
    host.environmentLabelOf(thread),
  ]
    .filter(Boolean)
    .join(" · ");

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
  const isGone = listed === undefined;
  const closed = () => finish(next ?? (isGone ? sayThreadIsGone : null));
  const armClose = useEffectEvent(() => dismissal.arm(closed));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- iOS can drop the native sheet's dismissal callback, so its close is also timed
  useEffect(() => {
    if (isGone) armClose();
  }, [isGone]);
  const run: Record<Exclude<ThreadSheetActionId, ThreadSheetPage>, () => void> = {
    settle: () => void host.onSettleThread(thread),
    unsettle: () => host.onUnsettleThread(thread),
    unsnooze: () => void host.onUnsnoozeThread(thread),
    "mark-unread": () => void markThreadUnread(ref),
    rename: () => host.onRenameThread(thread),
    delete: () => host.onDeleteThread(thread),
    "pull-requests": () => {
      if (pr) host.onOpenThreadPullRequests(thread, pr);
    },
    "dismiss-woke": () => {
      if (wokeAt === null) return;
      void visitThread({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, visitedAt: wokeAt },
      });
    },
    "new-thread-on-branch": () => host.onNewThreadOnBranch(thread),
    "regenerate-title": () => void host.onRegenerateThreadTitle(thread),
    pin: () => void host.onPinThread(thread),
    unpin: () => void host.onUnpinThread(thread),
    "settle-delegates": () => settleDelegates(thread),
    archive: () => host.onArchiveThread(thread),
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
      open={next === null && !isGone}
      onClose={() => dismissal.complete(closed)}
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
                <Text className="text-xs text-foreground-muted">{summary}</Text>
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
          <LabelChoices thread={thread} threads={host.threads} />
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
                      presets,
                      onSnooze: (until) => void host.onSnoozeThread(thread, until),
                    }),
                  )
                }
              />
            ))}
            <SheetLine
              label="Custom…"
              onPress={() => leave(() => props.onPickSnoozeTime(thread))}
            />
          </>
        ) : page === "folder" ? (
          <FolderChoices
            thread={thread}
            names={host.grouping.groupNames}
            onRemember={host.grouping.rememberGroup}
            leave={leave}
          />
        ) : page === "arrange" ? (
          <>
            <SheetLine
              icon="line.3.horizontal"
              label="Arrange threads…"
              onPress={() => leave(() => appAtomRegistry.set(threadArrangementOpenAtom, true))}
            />
            {shelf === "open" ? (
              <>
                <SheetLine
                  icon="arrow.up"
                  label="Move up"
                  disabled={row?.canMoveUp !== true}
                  onPress={() =>
                    leave(
                      () =>
                        void host.onMoveThread(
                          thread,
                          row?.moveUpTarget === undefined
                            ? "up"
                            : { targetId: row?.moveUpTarget, placement: "before" },
                        ),
                    )
                  }
                />
                <SheetLine
                  icon="arrow.down"
                  label="Move down"
                  disabled={row?.canMoveDown !== true}
                  onPress={() =>
                    leave(
                      () =>
                        void host.onMoveThread(
                          thread,
                          row?.moveDownTarget === undefined
                            ? "down"
                            : { targetId: row?.moveDownTarget, placement: "after" },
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
              onPress={() => leave(() => void host.onSetThreadAutoSettle(thread, true))}
            />
            <SheetLine
              label="Never"
              checked={thread.autoSettleDisabledAt != null}
              onPress={() => leave(() => void host.onSetThreadAutoSettle(thread, false))}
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
            {quick.length > 0 ? (
              <View className="flex-row flex-wrap gap-y-3 px-3 pb-3">
                {quick.map((action) => (
                  <QuickButton key={action.id} action={action} onPress={() => press(action)} />
                ))}
              </View>
            ) : (
              <Text className="px-5 pb-4 text-sm text-foreground-muted">
                This connection can look at the thread, but not change it.
              </Text>
            )}
            <FilterChoices
              values={host.filters.valuesOf(thread, arcKeys ?? [])}
              onPress={(value) => leave(() => host.filters.toggle(value))}
            />
            <View className="mx-5 mb-1 h-px bg-border-subtle" />
            {lines.map((action) => (
              <SheetLine
                key={action.id}
                icon={action.icon}
                label={action.label}
                detail={action.detail}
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
  readonly threads: readonly EnvironmentThreadShell[];
}) {
  const { thread } = props;
  const setTag = useAtomCommand(threadEnvironment.setTag);
  const { themeAppearance } = useAppearancePreferences();
  const colors = useThreadLabelColors();
  const inUse = sidebarThreadLabels(props.threads);
  // A label taken off its last thread keeps its line, so it can be set again at the same place.
  const [opened] = useState(() => new Set([...inUse, ...(thread.tags ?? [])]));
  const names = [...new Set([...opened, ...inUse, ...(thread.tags ?? [])])].sort((a, b) =>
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
