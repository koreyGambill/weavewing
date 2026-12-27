import { threadLabelAccent } from "@weave/client-runtime/state/sidebar-grouping";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadTag } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { ThreadGlyph } from "./ThreadGlyph";
import * as Dialog from "../../components/ui/Dialog";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import {
  THREAD_LIST_V2_MONO_FONT as MONO_FONT,
  THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_DIVIDERS,
  selectedThreadRowColors,
  getThreadListV2NewBranchMenuTitle,
  getThreadListV2RowAppearance,
} from "./thread-list-v2-row-appearance";
import { RowPressable } from "../../components/ui/RowPressable";
import { EnvironmentAccentEdge } from "../../components/EnvironmentAccent";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import { threadEnvironment } from "../../state/threads";
import { useThreadRunningTerminalCount } from "../../state/terminal";
import { useAtomCommand } from "../../state/use-atom-command";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import type { ThreadMoveDestination } from "./threadOrder";
import type { PresentedEnvironmentProject } from "../home/homeThreadList";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type { EnvironmentThreadSearchMatch } from "@weave/client-runtime/state/thread-search";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
} from "@weave/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@weave/client-runtime/state/thread-sort";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type EnvironmentMachineKind,
} from "@weave/contracts";
import { toServerClock } from "@weave/client-runtime/clock";
import type { SnoozePresetSetting } from "@weave/contracts/settings";
import {
  canSnooze,
  CUT_OFF_TEXT,
  hasUnseenRestartCut,
} from "@weave/client-runtime/state/thread-settled";
import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import type { MenuAction } from "@react-native-menu/menu";
import { memo, useCallback, useMemo, useState, type ComponentProps } from "react";
import { Platform, Pressable, Text as RNText, useWindowDimensions, View } from "react-native";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import {
  ProviderIcon,
  ProviderInstanceIcon,
  providerInstanceNameLabel,
} from "../../components/ProviderIcon";
import { useNowAfter } from "../../lib/clock";
import { relativeTime } from "../../lib/time";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useHasComposerDraft } from "../../state/use-composer-drafts";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useEnvironmentScope } from "../../state/session";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  resolveThreadPrBadgeAction,
  type ThreadPrPresentation,
} from "../../state/thread-pr-presentation";
import { useWaitingCardsEnabled } from "../../state/thread-questions";
import { useThreadPr } from "../../state/use-thread-pr";
import { environmentThreadShells } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  checkoutDiffAtom,
  NO_CHECKOUT_DIFF_ATOM,
  type ThreadRowItemId,
} from "@weave/client-runtime/state/sidebar-row-items";
import { PullRequestDiffStats } from "../pull-requests/PullRequestPresentation";
import { useThreadRowLayout } from "./thread-row-layout";
import { useSwipeRowDormant } from "../home/swipe-row-activation";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { buildThreadTitleRegenerationMenuItems } from "./thread-title-regeneration-menu";
import {
  THREAD_LIST_V2_SETTLED_PAGE_COUNT,
  resolveThreadListV2SnoozeGateExpiryMs,
  resolveThreadListV2SnoozeMenuSelection,
  resolveThreadListV2SnoozePresets,
  threadHasUnseenCompletion,
  resolveThreadListV2RowStatus,
  resolveThreadListV2ProviderDrivers,
  resolveThreadListV2SwipeActions,
  layoutThreadListV2RowMenuActions,
  threadListV2RowAccessibilityLabel,
} from "./threadListV2";
import { QueuedMessageIcon } from "./queued-message-icon";
import {
  SETTLE_FINISHED_DELEGATES_TITLE,
  useCanSettleDelegates,
  useSettleFinishedDelegates,
} from "./settleFinishedDelegates";
import { ThreadWaitingBadge } from "./waiting/ThreadWaitingBadge";
import { useThreadWaitDetail } from "./useThreadWaitDetail";
import { waitingBadgeLabel } from "./waiting/waitingStrip.logic";
import { shouldRecedeThreadRow } from "./thread-row-emphasis";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";

import { threadRowStatusPresentation } from "./thread-row-status";
import { withThreadActivity } from "@weave/client-runtime/thread-activity";
import { useOpenGoals, useThreadActivity } from "../../state/thread-standings";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import { WorkStatusMark } from "./WorkStatusMark";

// DM Sans has no tabular figures, so a ticking timer in it reflows the row every second.
const TABULAR_DURATION_STYLE = {
  fontFamily: Platform.OS === "ios" ? "System" : "sans-serif",
  fontWeight: "700",
  fontVariant: ["tabular-nums"],
} as const;

function ThreadListV2Duration(props: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: string | null;
  readonly leadingSpace: boolean;
}) {
  const startedAtMs = Date.parse(props.startedAt ?? "");
  const nowMs = useVisibleSecondClock(Number.isFinite(startedAtMs));
  if (!Number.isFinite(startedAtMs)) return null;
  return (
    <>
      {props.leadingSpace ? " " : null}
      <RNText style={TABULAR_DURATION_STYLE}>
        {formatWorkingDurationLabel(toServerClock(props.environmentId, nowMs) - startedAtMs)}
      </RNText>
    </>
  );
}

const CARD_MENU_ACTIONS: MenuAction[] = [
  { id: "settle", title: "Settle", image: "checkmark" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const SLIM_MENU_ACTIONS: MenuAction[] = [
  { id: "unsettle", title: "Un-settle", image: "arrow.uturn.backward" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const SNOOZED_MENU_ACTIONS: MenuAction[] = [
  { id: "unsnooze", title: "Wake thread", image: "clock" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const LEGACY_MENU_ACTIONS: MenuAction[] = [
  { id: "archive", title: "Archive", image: "archivebox" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

function ThreadLabelDot({ color }: { readonly color: string }) {
  return <View className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

function ThreadListV2Section(props: {
  readonly label: string;
  readonly labelColor?: string | undefined;
  readonly pane?: "screen" | "sidebar";
  readonly tone?: "default" | "snoozed";
  /** Carries the selected thread's highlight for a closed group that hides it. */
  readonly selected?: boolean;
  /** How many of the threads it hides wait on the user. */
  readonly needsUserCount?: number;
  readonly disclosure?: {
    readonly expanded: boolean;
    readonly disabled?: boolean;
    readonly onToggle: () => void;
    readonly accessibilityLabel: string;
    readonly accessibilityHint: string;
  };
}) {
  const snoozed = props.tone === "snoozed";
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected === true;
  const className = cn(
    "mb-1.5 mt-4 flex-row items-center gap-2.5",
    props.pane === "sidebar" ? "px-3" : "px-5",
    selected && cn("rounded-xl bg-thread-selected py-1.5", sidebarPane ? "mx-1" : "mx-3"),
  );
  const content = (
    <>
      {props.disclosure ? (
        <SymbolView
          name="chevron.down"
          size={10}
          tintColorClassName={
            selected
              ? selectedThreadRowColors.iconTintClassName
              : sidebarPane
                ? "accent-drawer-foreground-muted"
                : snoozed
                  ? "accent-icon-muted"
                  : "accent-foreground-muted"
          }
          type="monochrome"
          style={{ transform: [{ rotate: props.disclosure.expanded ? "0deg" : "-90deg" }] }}
        />
      ) : null}
      {props.labelColor ? <ThreadLabelDot color={props.labelColor} /> : null}
      <Text
        className={cn(
          "text-xs font-weave-medium",
          selected
            ? selectedThreadRowColors.foregroundClassName
            : sidebarPane
              ? "text-drawer-foreground-muted"
              : snoozed
                ? "text-foreground-secondary"
                : "text-foreground-tertiary",
        )}
      >
        {props.label}
      </Text>
      <View
        className={cn(
          "h-px flex-1",
          snoozed ? "bg-primary/20" : sidebarPane ? "bg-drawer-border" : "bg-border",
        )}
      />
      {props.needsUserCount ? (
        <View className="flex-row items-center gap-1">
          <HeldUpMark status="needs you" selected={selected} />
          <Text
            className={cn(
              "text-xs font-weave-bold tabular-nums",
              selected ? selectedThreadRowColors.foregroundClassName : "text-warning-foreground",
            )}
          >
            {props.needsUserCount}
          </Text>
        </View>
      ) : null}
    </>
  );

  return props.disclosure ? (
    <Pressable
      accessibilityHint={props.disclosure.accessibilityHint}
      accessibilityLabel={props.disclosure.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{
        disabled: props.disclosure.disabled,
        expanded: props.disclosure.expanded,
        selected,
      }}
      className={className}
      disabled={props.disclosure.disabled}
      onPress={props.disclosure.onToggle}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {content}
    </Pressable>
  ) : (
    <View className={className}>{content}</View>
  );
}

const ThreadListV2SectionDivider = memo(function ThreadListV2SectionDivider(props: {
  readonly label: string;
  readonly pane?: "screen" | "sidebar";
}) {
  return <ThreadListV2Section {...props} />;
});

type ThreadListV2ShelfHeaderProps = {
  readonly count: number;
  readonly disabled?: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly pane?: "screen" | "sidebar";
};

const SHELF_LABEL = { snoozed: "Snoozed", settled: "Settled" } as const;

function ThreadListV2ShelfHeader(
  props: ThreadListV2ShelfHeaderProps & { readonly kind: keyof typeof SHELF_LABEL },
) {
  const label = SHELF_LABEL[props.kind];
  return (
    <ThreadListV2Section
      label={props.expanded ? label : `${label} (${props.count})`}
      pane={props.pane}
      tone={props.kind === "snoozed" ? "snoozed" : "default"}
      disclosure={{
        expanded: props.expanded,
        disabled: props.disabled,
        onToggle: props.onToggle,
        accessibilityLabel: `${props.count} ${props.kind} ${props.count === 1 ? "thread" : "threads"}`,
        accessibilityHint: `${props.expanded ? "Collapses" : "Expands"} the ${props.kind} threads.`,
      }}
    />
  );
}

const isThreadLabel = Schema.is(ThreadTag);

export const ThreadListV2SnoozedShelfHeader = memo(function ThreadListV2SnoozedShelfHeader(
  props: ThreadListV2ShelfHeaderProps,
) {
  return <ThreadListV2ShelfHeader {...props} kind="snoozed" />;
});

export function ThreadListV2GroupHeader(props: {
  readonly label: string;
  readonly labelAccent?: boolean;
  readonly count: number;
  readonly expanded: boolean;
  readonly holdsSelectedThread?: boolean;
  readonly needsUserCount?: number;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: () => void;
  readonly actions: readonly AppBarMenuItem[];
}) {
  const { themeAppearance } = useAppearancePreferences();
  const header = (
    <ThreadListV2Section
      label={props.expanded ? props.label : `${props.label} (${props.count})`}
      pane={props.pane}
      selected={props.holdsSelectedThread}
      needsUserCount={props.needsUserCount}
      labelColor={props.labelAccent ? threadLabelAccent(props.label)[themeAppearance] : undefined}
      disclosure={{
        expanded: props.expanded,
        onToggle: props.onToggle,
        accessibilityLabel: `${props.label}, ${props.count} ${props.count === 1 ? "thread" : "threads"}${props.needsUserCount ? `, ${props.needsUserCount} ${props.needsUserCount === 1 ? "needs" : "need"} you` : ""}${props.holdsSelectedThread ? ", holds the open thread" : ""}`,
        accessibilityHint: props.expanded ? "Collapses the group." : "Expands the group.",
      }}
    />
  );
  return props.actions.length > 0 ? (
    <Menu
      title={props.label}
      shouldOpenOnLongPress
      actions={menuActionsFromAppBarItems(props.actions)}
      onPressAction={({ nativeEvent }) =>
        findAppBarMenuItem(props.actions, nativeEvent.event)?.onPress()
      }
    >
      {header}
    </Menu>
  ) : (
    header
  );
}

export const ThreadListV2SettledShelfHeader = memo(function ThreadListV2SettledShelfHeader(
  props: ThreadListV2ShelfHeaderProps,
) {
  return <ThreadListV2ShelfHeader {...props} kind="settled" />;
});

export const ThreadListV2ShowMoreRow = memo(function ThreadListV2ShowMoreRow(props: {
  readonly pane?: "screen" | "sidebar";
  readonly hiddenCount: number;
  /** Older settled threads are loading, or their last read failed. */
  readonly state?: "loading" | "failed";
  readonly onPress: () => void;
}) {
  const label =
    props.state === "loading"
      ? "Loading"
      : props.state === "failed"
        ? "Could not load older threads. Retry"
        : `Show more (${props.hiddenCount} settled hidden)`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.state === undefined
          ? `Show ${Math.min(props.hiddenCount, THREAD_LIST_V2_SETTLED_PAGE_COUNT)} more settled threads`
          : label
      }
      disabled={props.state === "loading"}
      onPress={props.onPress}
      className="mx-4 mt-2 items-center rounded-lg border border-dashed border-border py-2.5"
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Text
        className={
          props.pane === "sidebar"
            ? "text-xs font-weave-medium text-drawer-foreground-muted"
            : "text-xs font-weave-medium text-foreground-muted"
        }
      >
        {label}
      </Text>
    </Pressable>
  );
});

const PENDING_TASK_MENU_ACTIONS: MenuAction[] = [
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

const DRAFT_TASK_MENU_ACTIONS: MenuAction[] = [
  { id: "delete", title: "Discard", image: "trash", attributes: { destructive: true } },
];

export const ThreadListV2PendingRow = memo(function ThreadListV2PendingRow(props: {
  readonly pendingTask: PendingNewTask;
  readonly selected?: boolean;
  readonly project: PresentedEnvironmentProject | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly pane?: "screen" | "sidebar";
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider?: boolean;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly fullSwipeWidth?: number;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
}) {
  const { pendingTask, onSelectPendingTask, onDeletePendingTask } = props;
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const titleTypography = useScaledTextRole("body");
  const metadataTypography = useScaledTextRole("label");
  const projectIconSize = titleTypography.fontSize * 1.25 * fontScale;
  const machineIconSize = metadataTypography.fontSize * fontScale;
  // Android's nonlinear system text scaling can differ from the fontScale estimate.
  const [androidTitleLineHeight, setTitleLineHeight] = useState(
    titleTypography.lineHeight * fontScale,
  );
  const titleLineHeight =
    Platform.OS === "android" ? androidTitleLineHeight : titleTypography.lineHeight * fontScale;
  const dormant = useSwipeRowDormant(props.activationKey);
  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected ?? false;
  const rowAppearance = getThreadListV2RowAppearance(theme, sidebarPane, selected);
  const isDraft = pendingTask.kind === "draft";
  const deleteLabel = isDraft ? "Discard" : "Delete";
  const handleDelete = useCallback(
    () => onDeletePendingTask(pendingTask),
    [onDeletePendingTask, pendingTask],
  );
  const deleteAction = useMemo(
    () => ({
      accessibilityLabel: `${deleteLabel} ${pendingTask.title}`,
      destructive: true,
      icon: "trash" as const,
      label: deleteLabel,
      onPress: handleDelete,
    }),
    [deleteLabel, handleDelete, pendingTask.title],
  );
  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (nativeEvent.event === "delete") onDeletePendingTask(pendingTask);
    },
    [onDeletePendingTask, pendingTask],
  );

  const titleTextInset = props.project ? projectIconSize + 8 : 0;
  const rowContent = (
    <>
      <View className="flex-row items-start gap-2">
        {props.project ? (
          <View className="justify-center" style={{ height: titleLineHeight }}>
            <ProjectFavicon
              environmentId={props.project.icon?.environmentId ?? pendingTask.environmentId}
              faviconPath={
                props.project.icon ? props.project.icon.faviconPath : props.project.faviconPath
              }
              projectIcon={
                props.project.icon ? props.project.icon.projectIcon : props.project.projectIcon
              }
              size={projectIconSize}
              projectTitle={props.project.icon?.title ?? props.project.title}
              workspaceRoot={props.project.icon?.workspaceRoot ?? props.project.workspaceRoot}
            />
          </View>
        ) : null}
        <Text
          className={cn(
            "flex-1 text-base font-weave-medium",
            selected
              ? selectedThreadRowColors.foregroundClassName
              : rowAppearance.foregroundClassName,
          )}
          numberOfLines={2}
          onTextLayout={
            Platform.OS === "android"
              ? ({ nativeEvent }) => {
                  const firstLine = nativeEvent.lines[0];
                  if (firstLine && Math.abs(firstLine.height - titleLineHeight) > 0.5) {
                    setTitleLineHeight(firstLine.height);
                  }
                }
              : undefined
          }
        >
          {pendingTask.title}
        </Text>
        {isDraft ? (
          <View className="flex-row items-center gap-1" style={{ minHeight: titleLineHeight }}>
            <SymbolView
              name="square.and.pencil"
              size={13}
              tintColorClassName={
                selected
                  ? selectedThreadRowColors.iconTintClassName
                  : "accent-adaptive-amber-700-300"
              }
              type="monochrome"
              weight="semibold"
            />
            <Text
              className={cn(
                "text-xs font-weave-bold",
                selected
                  ? selectedThreadRowColors.foregroundClassName
                  : "text-adaptive-amber-700-300",
              )}
            >
              Draft
            </Text>
          </View>
        ) : null}
      </View>
      {!isDraft ? (
        <View className="mt-1" style={{ paddingLeft: titleTextInset }}>
          <Text
            className={cn(
              "text-xs",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : rowAppearance.tertiaryForegroundClassName,
            )}
          >
            Sends on reconnect
          </Text>
        </View>
      ) : null}
      {props.environmentLabel ? (
        <View className="mt-1 flex-row items-center gap-1" style={{ paddingLeft: titleTextInset }}>
          {props.environmentMachine ? (
            <EnvironmentMachineSymbol
              kind={props.environmentMachine}
              size={machineIconSize}
              tintColorClassName={
                selected
                  ? selectedThreadRowColors.mutedIconTintClassName
                  : rowAppearance.tertiaryIconTintClassName
              }
            />
          ) : null}
          <Text
            className={cn(
              "shrink text-xs",
              selected
                ? selectedThreadRowColors.mutedForegroundClassName
                : rowAppearance.tertiaryForegroundClassName,
            )}
            numberOfLines={1}
          >
            {props.environmentLabel}
          </Text>
        </View>
      ) : null}
    </>
  );

  return (
    <>
      {props.showPendingDivider ? (
        <ThreadListV2SectionDivider label="Unsent" pane={props.pane} />
      ) : null}
      <ThreadSwipeable
        dormant={dormant}
        threadKey={pendingTask.key}
        backgroundColor={rowAppearance.swipeBackgroundColor}
        containerStyle={rowAppearance.swipeContainerStyle}
        enableTrackpadSwipe
        fullSwipeAction="primary"
        fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
        listAnimatesLayout
        onDelete={handleDelete}
        onSwipeableClose={props.onSwipeableClose}
        onSwipeableWillOpen={props.onSwipeableWillOpen}
        primaryAction={deleteAction}
        secondaryAction={null}
        resetKey={pendingTask.key}
        simultaneousWith={props.simultaneousSwipeGesture}
        threadTitle={pendingTask.title}
      >
        {() => (
          <Menu
            actions={isDraft ? DRAFT_TASK_MENU_ACTIONS : PENDING_TASK_MENU_ACTIONS}
            onPressAction={handleMenuAction}
            shouldOpenOnLongPress
          >
            <RowPressable
              accessibilityHint={
                isDraft
                  ? `Opens the draft in the new task composer. Swipe left to ${deleteLabel.toLowerCase()}.`
                  : `Sends when the environment reconnects. Opens the task for editing. Swipe left to ${deleteLabel.toLowerCase()}.`
              }
              accessibilityLabel={pendingTask.title}
              accessibilityRole="button"
              accessibilityState={{ selected: props.selected ?? false }}
              key={pendingTask.key}
              className={rowAppearance.className}
              interactionClassName={rowAppearance.interactionClassName}
              interactionOpacity={rowAppearance.interactionOpacity}
              onPress={() => onSelectPendingTask(pendingTask)}
              style={rowAppearance.cardStyle}
            >
              {sidebarPane ? (
                rowContent
              ) : (
                <View>
                  <View className={THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME}>{rowContent}</View>
                  {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
                    <View className="ml-5 h-px bg-border-subtle" />
                  ) : null}
                </View>
              )}
            </RowPressable>
          </Menu>
        )}
      </ThreadSwipeable>
    </>
  );
});

function HeldUpMark(props: { readonly status: WorkStatus; readonly selected: boolean }) {
  return (
    <WorkStatusMark
      status={props.status}
      size={13}
      tintClassName={props.selected ? selectedThreadRowColors.iconTintClassName : undefined}
    />
  );
}

export const ThreadListV2Row = memo(function ThreadListV2Row(props: {
  readonly thread: EnvironmentThreadShell;
  readonly variant: "card" | "slim";
  readonly hasQueuedMessages?: boolean;
  readonly snoozed?: boolean;
  readonly pinned?: boolean;
  readonly wokeAt: string | null;
  readonly snoozeWakeLabelText?: string;
  readonly timeLabel: string;
  readonly snoozePresetMinute: string;
  readonly project: PresentedEnvironmentProject | null;
  readonly providers: ReadonlyArray<ThreadListProvider> | undefined;
  readonly providerInstance: ThreadRowProviderInstance | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly pane?: "screen" | "sidebar";
  readonly showTrailingDivider?: boolean;
  readonly selected?: boolean;
  readonly fullSwipeWidth?: number;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (thread: EnvironmentThreadShell, snoozedUntil: string) => void;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => void;
  readonly onSetThreadAutoSettle: (thread: EnvironmentThreadShell, enabled: boolean) => void;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozePresets: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly pinningSupported: boolean;
  readonly autoSettleOptOutSupported: boolean;
  readonly titleRegenerationSupported: boolean;
  readonly reorderSupported?: boolean;
  readonly groupNames?: readonly string[] | undefined;
  readonly onRememberGroup?: (name: string) => void;
  readonly animateGlyph?: boolean;
  readonly familyDepth?: number | undefined;
  readonly onMoveThread?: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => void;
  readonly canMoveUp?: boolean;
  readonly canMoveDown?: boolean;
  readonly moveUpTarget?: string | undefined;
  readonly moveDownTarget?: string | undefined;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly searchMatch?: EnvironmentThreadSearchMatch;
  readonly searchQuery?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
}) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const metadataTypography = useScaledTextRole("label");
  const machineIconSize = metadataTypography.fontSize * fontScale;
  const {
    thread,
    variant,
    onSelectThread,
    onOpenThreadPullRequests,
    onDeleteThread,
    onRenameThread,
    onRegenerateThreadTitle,
    onNewThreadOnBranch,
    onSettleThread,
    onSnoozeThread,
    onUnsnoozeThread,
    onUnsettleThread,
    onArchiveThread,
    onPinThread,
    onUnpinThread,
    onSetThreadAutoSettle,
    onMoveThread,
  } = props;
  const snoozedRow = props.snoozed === true;
  const pinnedRow = props.pinned === true;
  const dormant = useSwipeRowDormant(props.activationKey);

  const selectThread = () => onSelectThread(thread);
  const { providerDrivers, providerIconUrl } = useMemo(() => {
    const provider = props.providers?.find(
      (candidate) =>
        candidate.instanceId ===
        (thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId),
    );
    return {
      providerDrivers: resolveThreadListV2ProviderDrivers(thread, props.providers),
      providerIconUrl: provider?.iconUrl,
    };
  }, [thread, props.providers]);

  const providerInstance = props.providerInstance;
  const providerNameLabel = providerInstance
    ? providerInstanceNameLabel({
        provider: providerInstance.driverKind,
        iconUrl: providerIconUrl,
        displayName: providerInstance.displayName,
        showBadge: providerInstance.showBadge,
      })
    : null;
  const runningTerminalCount = useThreadRunningTerminalCount(thread.environmentId, thread.id);
  const hasDraft = useHasComposerDraft(scopedThreadKey(thread.environmentId, thread.id));
  const pr = useThreadPr(thread);
  const { layout: rowLayout, placements, wrapTitle } = useThreadRowLayout();
  const showsWaiting = rowLayout.title.includes("waiting") || rowLayout.details.includes("waiting");
  // A waiting-cards setting still loading reads as on.
  const attention = threadWaitingAttention(
    thread,
    useWaitingCardsEnabled(thread.environmentId) !== false,
  );
  const prBadgeLabel = pr ? resolveThreadPrBadgeAction(pr).accessibilityLabel : null;
  const handleOpenPullRequests = useCallback(() => {
    if (pr) onOpenThreadPullRequests(thread, pr);
  }, [onOpenThreadPullRequests, pr, thread]);

  const { themeAppearance, themeVariables: theme } = useAppearancePreferences();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected === true;
  const rowAppearance = getThreadListV2RowAppearance(theme, sidebarPane, selected);

  const activity = useThreadActivity(thread);
  const status = withThreadActivity(resolveThreadListV2RowStatus(thread), activity);
  const isUnread = status === "ready" && threadHasUnseenCompletion(thread);
  const showsWoke = status === "ready" && props.wokeAt !== null;
  const waitDetail = useThreadWaitDetail(thread, status);
  const statusLabel = threadRowStatusPresentation(
    status,
    thread.goal?.status === "active",
    isUnread,
    waitDetail,
    useOpenGoals(thread),
    activity,
  );
  const glyphWorking = status === "working";
  // What outlives a snooze, a settle or the Woke bell: it still holds the work up.
  const heldUp =
    statusLabel?.status === "blocked" || statusLabel?.status === "needs you" ? statusLabel : null;
  const recede = shouldRecedeThreadRow({ status, selected, working: glyphWorking });
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const cutOff = status === "ready" && hasUnseenRestartCut(thread);
  const timeLabel = cutOff ? CUT_OFF_TEXT : props.timeLabel;
  // The time can be switched off; that a turn was cut off is no time.
  const showsTimeLabel = cutOff || placements.activityTime !== "hidden";
  const baseAccessibilityLabel = threadListV2RowAccessibilityLabel({
    title: thread.title,
    variant,
    woke: showsWoke,
    statusLabel: statusLabel?.accessibilityLabel,
    markLabel: heldUp?.accessibilityLabel,
    timeLabel,
    snoozeWakeLabel: snoozedRow ? props.snoozeWakeLabelText : undefined,
    environmentLabel: props.environmentLabel,
    hasWorktree: Boolean(thread.worktreePath),
    fromAutomation: Boolean(thread.automationTaskId),
    runningTerminalCount,
    hasDraft,
    providerNameLabel,
    hasQueuedMessages: props.hasQueuedMessages === true,
    regeneratingTitle: isRegeneratingTitle,
    waitingLabel: waitingBadgeLabel(attention),
  });

  const rowAccessibilityLabel = thread.tags?.length
    ? `${baseAccessibilityLabel}, Labels: ${thread.tags.join(", ")}`
    : baseAccessibilityLabel;
  const setTag = useAtomCommand(threadEnvironment.setTag);

  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  const setSidebarGroup = useAtomCommand(threadEnvironment.setSidebarGroup);
  const handleAcknowledgeWoke = useCallback(() => {
    if (props.wokeAt === null) return;
    void visitThread({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, visitedAt: props.wokeAt },
    });
  }, [props.wokeAt, thread.environmentId, thread.id, visitThread]);
  // VoiceOver cannot focus buttons inside the accessible row.
  const rowAccessibilityActions = useMemo(
    () => [
      ...(prBadgeLabel ? [{ name: "openPullRequests", label: prBadgeLabel }] : []),
      ...(showsWoke ? [{ name: "dismissWoke", label: "Dismiss Woke notification" }] : []),
    ],
    [prBadgeLabel, showsWoke],
  );

  const handleDelete = useCallback(() => onDeleteThread(thread), [onDeleteThread, thread]);
  const handleRename = useCallback(() => onRenameThread(thread), [onRenameThread, thread]);
  const canOperateThread = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const { onRememberGroup } = props;
  const handleRegenerateTitle = useCallback(
    () => onRegenerateThreadTitle(thread),
    [onRegenerateThreadTitle, thread],
  );
  const handleSettle = useCallback(() => onSettleThread(thread), [onSettleThread, thread]);
  const canSettleDelegates = useCanSettleDelegates(thread);
  const settleDelegates = useSettleFinishedDelegates();
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  // Recycling changes identity without remounting; clear local UI directly because equality may skip the render closure.
  const rowIdentity = `${thread.environmentId}:${thread.id}`;
  const [boundIdentity, setBoundIdentity] = useState(rowIdentity);
  if (boundIdentity !== rowIdentity) {
    setBoundIdentity(rowIdentity);
    setCustomSnoozeOpen(false);
  }
  const handleSnooze = useCallback(
    (snoozedUntil: string) => onSnoozeThread(thread, snoozedUntil),
    [onSnoozeThread, thread],
  );
  const handleUnsnooze = useCallback(() => onUnsnoozeThread(thread), [onUnsnoozeThread, thread]);
  const handleUnsettle = useCallback(() => onUnsettleThread(thread), [onUnsettleThread, thread]);
  const handlePin = useCallback(() => onPinThread(thread), [onPinThread, thread]);
  const handleUnpin = useCallback(() => onUnpinThread(thread), [onUnpinThread, thread]);
  const handleSetAutoSettle = useCallback(
    (enabled: boolean) => onSetThreadAutoSettle(thread, enabled),
    [onSetThreadAutoSettle, thread],
  );
  const handleMoveUp = useCallback(
    () =>
      onMoveThread?.(
        thread,
        props.moveUpTarget === undefined
          ? "up"
          : { targetId: props.moveUpTarget, placement: "before" },
      ),
    [onMoveThread, props.moveUpTarget, thread],
  );
  const handleMoveDown = useCallback(
    () =>
      onMoveThread?.(
        thread,
        props.moveDownTarget === undefined
          ? "down"
          : { targetId: props.moveDownTarget, placement: "after" },
      ),
    [onMoveThread, props.moveDownTarget, thread],
  );
  const handleArchive = useCallback(() => onArchiveThread(thread), [onArchiveThread, thread]);

  const canUnsettle = variant === "slim";
  // The gate's only time-dependent edge is the queued-turn grace window, so its
  // expiry is known without a clock: evaluate at the message's own timestamp.
  // A gate held by runtime status has no expiry, and no clock tick opens it.
  const snoozeGateExpiryMs = props.snoozeSupported
    ? resolveThreadListV2SnoozeGateExpiryMs(thread, { now: thread.latestUserMessageAt ?? "" })
    : null;
  // The window is inclusive, so wake just past it.
  const snoozeGateNowMs = useNowAfter(snoozeGateExpiryMs === null ? null : snoozeGateExpiryMs + 1);
  const snoozeGateNow = new Date(snoozeGateNowMs).toISOString();
  const swipeActions = resolveThreadListV2SwipeActions({
    variant,
    settlementSupported: props.settlementSupported,
    snoozeSupported: props.snoozeSupported,
    snoozable: canSnooze(thread, { now: snoozeGateNow }),
    snoozed: snoozedRow,
  });
  const snoozePresets = resolveThreadListV2SnoozePresets({
    secondary: swipeActions.secondary,
    now: props.snoozePresetMinute || snoozeGateNow,
    presets: props.snoozePresets,
  });
  const snoozePresetActions = useMemo<MenuAction[]>(
    () => [
      ...snoozePresets.map((preset) => ({
        id: `snooze:${preset.id}`,
        title: preset.label,
        subtitle: preset.whenLabel,
      })),
      { id: "snooze:custom", title: "Custom…" },
    ],
    [snoozePresets],
  );
  const reorderMenuItems = useMemo<MenuAction[]>(
    () =>
      props.reorderSupported === true
        ? [
            { id: "arrange", title: "Arrange threads…", image: "line.3.horizontal" },
            {
              id: "move-up",
              title: "Move up",
              image: "arrow.up",
              attributes: { disabled: props.canMoveUp !== true },
            } satisfies MenuAction,
            {
              id: "move-down",
              title: "Move down",
              image: "arrow.down",
              attributes: { disabled: props.canMoveDown !== true },
            } satisfies MenuAction,
          ]
        : [],
    [props.canMoveDown, props.canMoveUp, props.reorderSupported],
  );
  const pinMenuItems = useMemo<MenuAction[]>(
    () =>
      props.pinningSupported
        ? [
            thread.pinnedAt != null
              ? { id: "unpin", title: "Unpin", image: "pin.slash" }
              : { id: "pin", title: "Pin", image: "pin" },
          ]
        : [],
    [props.pinningSupported, thread.pinnedAt],
  );
  const autoSettleMenuItems = useMemo<MenuAction[]>(
    () =>
      props.autoSettleOptOutSupported
        ? [
            {
              id: "auto-settle",
              title: "Auto-settle behavior",
              image: "timer",
              subactions: [
                {
                  id: "auto-settle:enabled",
                  title: "Follow settings",
                  state: thread.autoSettleDisabledAt == null ? "on" : "off",
                },
                {
                  id: "auto-settle:disabled",
                  title: "Never",
                  state: thread.autoSettleDisabledAt == null ? "off" : "on",
                },
              ],
            } satisfies MenuAction,
          ]
        : [],
    [props.autoSettleOptOutSupported, thread.autoSettleDisabledAt],
  );
  const delegateMenuItems = useMemo<MenuAction[]>(
    () =>
      canSettleDelegates
        ? [
            {
              id: "settle-delegates",
              title: SETTLE_FINISHED_DELEGATES_TITLE,
              image: "checkmark.circle",
            },
          ]
        : [],
    [canSettleDelegates],
  );
  const titleMenuItems = useMemo<MenuAction[]>(
    () => [
      { id: "rename", title: "Rename", image: "square.and.pencil" },
      ...buildThreadTitleRegenerationMenuItems({
        supported: props.titleRegenerationSupported,
        isRegenerating: isRegeneratingTitle,
      }),
      { id: "mark-unread", title: "Mark unread", image: "envelope.badge" },
    ],
    [props.titleRegenerationSupported, isRegeneratingTitle],
  );
  const groupMenuItems = useMemo<MenuAction[]>(() => {
    if (props.groupNames === undefined) return [];
    return [
      {
        id: "sidebar-group",
        title: "Move to folder",
        image: "folder",
        subactions: [
          { id: "sidebar-group:new", title: "New folder", image: "folder.badge.plus" },
          {
            id: "sidebar-group:none",
            title: "Ungrouped",
            state: thread.sidebarGroup ? "off" : "on",
          },
          ...props.groupNames.map((name): MenuAction => ({
            id: `sidebar-group:name:${name}`,
            title: name,
            state: name === thread.sidebarGroup ? "on" : "off",
          })),
        ],
      },
    ];
  }, [props.groupNames, thread.sidebarGroup]);
  const menuActions = useMemo<MenuAction[]>(() => {
    const nested = Platform.OS === "ios";
    const direct: MenuAction[] = [
      ...(thread.branch
        ? [
            {
              id: "new-thread-on-branch",
              title: getThreadListV2NewBranchMenuTitle(thread.branch),
              image: "square.and.pencil",
            },
          ]
        : []),
      ...(canOperateThread
        ? [
            {
              id: "thread-labels",
              title: "Labels",
              image: "tag",
              subactions: [
                { id: "thread-label:add", title: "Add label", image: "plus" },
                ...(thread.tags ?? []).map((label) => ({
                  id: `thread-label:remove:${label}`,
                  title: `Remove ${label}`,
                  image: "minus",
                })),
              ],
            },
          ]
        : []),
      { id: "copy-thread", title: "Copy thread", image: "text.bubble" },
      { id: "copy-thread-id", title: "Copy thread ID", image: "doc.on.doc" },
    ];
    if (snoozedRow) {
      return layoutThreadListV2RowMenuActions({
        nested,
        direct: [...direct, SNOOZED_MENU_ACTIONS[0]!],
        reorder: [],
        pin: [],
        secondary: [
          ...titleMenuItems,
          ...delegateMenuItems,
          ...autoSettleMenuItems,
          LEGACY_MENU_ACTIONS[0]!,
          SNOOZED_MENU_ACTIONS[1]!,
        ],
      });
    }
    if (!props.settlementSupported) {
      return layoutThreadListV2RowMenuActions({
        nested,
        direct: [...direct, LEGACY_MENU_ACTIONS[0]!],
        reorder: reorderMenuItems,
        pin: pinMenuItems,
        secondary: [...titleMenuItems, ...delegateMenuItems, LEGACY_MENU_ACTIONS[1]!],
      });
    }
    if (canUnsettle) {
      return layoutThreadListV2RowMenuActions({
        nested,
        direct: [...direct, SLIM_MENU_ACTIONS[0]!],
        reorder: reorderMenuItems.filter(
          (action) => action.id !== "move-up" && action.id !== "move-down",
        ),
        pin: pinMenuItems,
        secondary: [
          ...titleMenuItems,
          ...delegateMenuItems,
          ...autoSettleMenuItems,
          LEGACY_MENU_ACTIONS[0]!,
          SLIM_MENU_ACTIONS[1]!,
        ],
      });
    }
    return layoutThreadListV2RowMenuActions({
      nested,
      direct: [
        ...direct,
        ...groupMenuItems,
        CARD_MENU_ACTIONS[0]!,
        ...(swipeActions.secondary === "snooze"
          ? [{ id: "snooze", title: "Snooze", image: "clock", subactions: snoozePresetActions }]
          : []),
      ],
      reorder: reorderMenuItems,
      pin: pinMenuItems,
      secondary: [
        ...titleMenuItems,
        ...delegateMenuItems,
        ...autoSettleMenuItems,
        LEGACY_MENU_ACTIONS[0]!,
        CARD_MENU_ACTIONS[1]!,
      ],
    });
  }, [
    autoSettleMenuItems,
    canOperateThread,
    delegateMenuItems,
    groupMenuItems,
    canUnsettle,
    pinMenuItems,
    props.settlementSupported,
    reorderMenuItems,
    snoozePresetActions,
    snoozedRow,
    swipeActions.secondary,
    thread.branch,
    thread.tags,
    titleMenuItems,
  ]);
  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (canOperateThread && nativeEvent.event.startsWith("thread-label:")) {
        const change = (tag: string, tagged: boolean) =>
          void setTag({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, tag, tagged },
          });
        if (nativeEvent.event === "thread-label:add") {
          Dialog.prompt({
            title: "Add label",
            initialValue: "",
            confirmText: "Add",
            onConfirm: (value) => {
              const tag = value.trim();
              if (!isThreadLabel(tag)) {
                Dialog.alert("Invalid label", "Use one line of text with 1 to 64 characters.");
              } else if (!thread.tags?.includes(tag)) {
                change(tag, true);
              }
            },
          });
        } else {
          const tag = nativeEvent.event.slice("thread-label:remove:".length);
          if (thread.tags?.includes(tag)) change(tag, false);
        }
        return;
      }
      if (
        props.groupNames !== undefined &&
        canOperateThread &&
        nativeEvent.event.startsWith("sidebar-group:")
      ) {
        const commit = (group: string | null, remember = false) => {
          if (group === (thread.sidebarGroup ?? null)) return;
          void setSidebarGroup({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, group },
          }).then((result) => {
            if (remember && group !== null && result._tag === "Success") onRememberGroup?.(group);
          });
        };
        if (nativeEvent.event === "sidebar-group:new") {
          Dialog.prompt({
            title: "New folder",
            initialValue: "",
            confirmText: "Create",
            onConfirm: (name) => {
              if (name.trim()) commit(name.trim(), true);
            },
          });
        } else if (nativeEvent.event === "sidebar-group:none") {
          commit(null);
        } else if (nativeEvent.event.startsWith("sidebar-group:name:")) {
          const name = nativeEvent.event.slice("sidebar-group:name:".length);
          if (props.groupNames.includes(name)) commit(name);
        }
        return;
      }
      if (nativeEvent.event === "new-thread-on-branch") onNewThreadOnBranch(thread);
      if (nativeEvent.event === "settle") handleSettle();
      if (nativeEvent.event === "unsettle") handleUnsettle();
      if (nativeEvent.event === "settle-delegates") settleDelegates(thread);
      if (nativeEvent.event === "unsnooze") handleUnsnooze();
      if (nativeEvent.event === "pin") handlePin();
      if (nativeEvent.event === "unpin") handleUnpin();
      if (nativeEvent.event === "auto-settle:enabled") handleSetAutoSettle(true);
      if (nativeEvent.event === "auto-settle:disabled") handleSetAutoSettle(false);
      if (nativeEvent.event === "arrange") appAtomRegistry.set(threadArrangementOpenAtom, true);
      if (nativeEvent.event === "move-up") handleMoveUp();
      if (nativeEvent.event === "move-down") handleMoveDown();
      if (nativeEvent.event === "archive") handleArchive();
      if (nativeEvent.event === "rename") handleRename();
      if (nativeEvent.event === "regenerate-title") handleRegenerateTitle();
      if (nativeEvent.event === "mark-unread") {
        void markThreadUnread({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
      }
      if (nativeEvent.event === "copy-thread") {
        const target = threadChipCopyTarget(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.title,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (!didCopy) Dialog.alert(target.failureTitle, "Try copying this thread again.");
        });
      }
      if (nativeEvent.event === "copy-thread-id") {
        copyTextWithHaptic(thread.id, { target: "thread-id" });
      }
      if (nativeEvent.event === "delete") handleDelete();
      if (nativeEvent.event === "snooze:custom") {
        setCustomSnoozeOpen(true);
        return;
      }
      const snoozeSelection = resolveThreadListV2SnoozeMenuSelection({
        event: nativeEvent.event,
        displayedPresets: snoozePresets,
        now: new Date(),
        presets: props.snoozePresets,
      });
      if (snoozeSelection._tag === "selected") {
        const until = snoozeSelection.preset.snoozedUntil;
        const when = new Date(until).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        });
        Dialog.confirm({
          title: "Snooze this chat?",
          message: `This chat moves to Snoozed and comes back on ${when}.`,
          confirmText: "Snooze",
          onConfirm: () => handleSnooze(until),
        });
      } else if (snoozeSelection._tag === "expired") {
        Dialog.alert(
          "Could not snooze thread",
          "That snooze time has passed. Choose another time.",
        );
      }
    },
    [
      onNewThreadOnBranch,
      canOperateThread,
      props.groupNames,
      onRememberGroup,
      setSidebarGroup,
      setTag,
      thread,
      handleArchive,
      handleDelete,
      handleRegenerateTitle,
      handleRename,
      handleMoveDown,
      handleMoveUp,
      handlePin,
      handleSettle,
      handleSnooze,
      handleSetAutoSettle,
      handleUnpin,
      handleUnsettle,
      handleUnsnooze,
      markThreadUnread,
      setCustomSnoozeOpen,
      settleDelegates,
      snoozePresets,
      props.snoozePresets,
    ],
  );
  const primaryAction = useMemo(() => {
    if (swipeActions.primary === "archive") {
      return {
        accessibilityLabel: `Archive ${thread.title}`,
        icon: "archivebox" as const,
        label: "Archive",
        onPress: handleArchive,
      };
    }
    if (swipeActions.primary === "unsnooze") {
      return {
        accessibilityLabel: `Wake ${thread.title} now`,
        icon: "clock" as const,
        label: "Wake",
        onPress: handleUnsnooze,
      };
    }
    return swipeActions.primary === "unsettle"
      ? {
          accessibilityLabel: `Un-settle ${thread.title}`,
          icon: "arrow.uturn.backward" as const,
          label: "Un-settle",
          onPress: handleUnsettle,
        }
      : {
          accessibilityLabel: `Settle ${thread.title}`,
          icon: "checkmark" as const,
          label: "Settle",
          onPress: handleSettle,
        };
  }, [
    handleArchive,
    handleSettle,
    handleUnsettle,
    handleUnsnooze,
    swipeActions.primary,
    thread.title,
  ]);
  const secondaryAction = useMemo(
    () =>
      swipeActions.secondary === "snooze"
        ? {
            accessibilityLabel: `Choose when to snooze ${thread.title}`,
            icon: "clock" as const,
            label: "Snooze",
            menu: {
              actions: snoozePresetActions,
              onPressAction: handleMenuAction,
              title: "Snooze until",
            },
            onPress: () => undefined,
          }
        : null,
    [handleMenuAction, snoozePresetActions, swipeActions.secondary, thread.title],
  );
  const swipeAccessibilityHint = !canOperateThread
    ? "Opens the thread"
    : secondaryAction === null
      ? `Opens the thread. Swipe left to ${primaryAction.label.toLowerCase()}.`
      : `Opens the thread. Swipe left for ${primaryAction.label.toLowerCase()} and snooze actions.`;

  const glyph =
    placements.glyph !== "hidden" ? (
      <ThreadGlyph
        threadId={thread.id}
        seed={thread.glyphSeed}
        working={props.animateGlyph !== false && glyphWorking}
        size={48}
        markSize={40}
        attention={
          isUnread ||
          status === "approval" ||
          status === "input" ||
          status === "failed" ||
          status === "limited"
        }
      />
    ) : null;
  const familyInset = Math.min(props.familyDepth ?? 0, 3) * 12;
  const failureText =
    (status === "failed" || status === "limited") && thread.runtime?.lastError ? (
      <Text
        className={cn(
          "mt-1 text-xs",
          selected
            ? selectedThreadRowColors.mutedForegroundClassName
            : status === "limited"
              ? "text-warning-foreground"
              : "text-danger-foreground",
        )}
        numberOfLines={1}
      >
        {thread.runtime.lastError}
      </Text>
    ) : null;
  const metadataProps = {
    thread,
    project: placements.project !== "hidden" ? props.project : null,
    environmentLabel: props.environmentLabel,
    environmentMachine: props.environmentMachine,
    providerInstance,
    appearance: rowAppearance,
    selected,
    machineIconSize,
    providerDrivers,
    providerIconUrl,
    providerNameLabel,
    hasDraft,
    runningTerminalCount,
    pr,
    prBadgeLabel,
    handleOpenPullRequests,
  };
  const rowMetadata = (
    <ThreadRowMetadata {...metadataProps} items={rowLayout.details} line="details" />
  );
  const titleMetadata = (
    <ThreadRowMetadata {...metadataProps} items={rowLayout.title} line="title" />
  );

  const labelsLine = thread.tags?.length ? (
    <View className="mt-1 flex-row flex-wrap gap-1">
      {thread.tags.map((label) => (
        <View
          key={label}
          className="max-w-full flex-row items-center gap-1.5 rounded-sm bg-secondary px-1.5 py-0.5"
        >
          <ThreadLabelDot color={threadLabelAccent(label)[themeAppearance]} />
          <Text className="shrink text-xs text-secondary-foreground">{label}</Text>
        </View>
      ))}
    </View>
  ) : null;

  const cardContent = (
    <View className="flex-row items-start gap-1.5" style={{ paddingLeft: familyInset }}>
      {glyph}
      <View className="min-w-0 flex-1">
        <View className="flex-row items-start gap-2">
          <Text
            className={cn(
              "min-w-0 flex-1 text-lg",
              !recede && "font-weave-medium",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : rowAppearance.foregroundClassName,
              isRegeneratingTitle && "opacity-55",
            )}
            numberOfLines={wrapTitle ? undefined : 2}
          >
            {thread.title}
          </Text>
          {titleMetadata}
        </View>
        {props.searchMatch ? (
          <View className="mt-1">
            <ThreadSearchMatchExcerpt
              sidebar={sidebarPane}
              match={props.searchMatch}
              query={props.searchQuery ?? ""}
              selected={selected}
            />
          </View>
        ) : null}
        <View className="flex-row items-end gap-2">
          <View className="min-w-0 flex-1">{rowMetadata}</View>
          <View className="mt-1 max-w-[55%] shrink-0 flex-row flex-wrap items-center justify-end gap-1.5">
            {props.hasQueuedMessages ? <QueuedMessageIcon selected={selected} /> : null}
            <ThreadWaitingBadge
              attention={showsWaiting ? attention : null}
              {...(selected
                ? {
                    foregroundClassName: selectedThreadRowColors.foregroundClassName,
                    iconTintClassName: selectedThreadRowColors.iconTintClassName,
                  }
                : {})}
            />
            {pinnedRow ? (
              <SymbolView
                name="pin"
                size={11}
                tintColorClassName={rowAppearance.mutedIconTintClassName}
                type="monochrome"
              />
            ) : null}
            {showsWoke && heldUp ? <HeldUpMark status={heldUp.status} selected={selected} /> : null}
            {showsWoke ? (
              <Pressable
                className="-m-2.5 flex-row items-center gap-1 p-2.5"
                accessibilityRole="button"
                accessibilityLabel="Dismiss Woke notification"
                onPress={handleAcknowledgeWoke}
                onLongPress={() => undefined}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <SymbolView
                  name="bell.badge"
                  size={13}
                  tintColorClassName={
                    selected
                      ? selectedThreadRowColors.iconTintClassName
                      : "accent-warning-foreground"
                  }
                  type="monochrome"
                  weight="semibold"
                />
                <Text
                  className={cn(
                    "text-xs font-weave-bold",
                    selected
                      ? selectedThreadRowColors.foregroundClassName
                      : "text-warning-foreground",
                  )}
                >
                  Woke
                </Text>
              </Pressable>
            ) : statusLabel ? (
              <View className="flex-row items-center gap-1">
                <WorkStatusMark
                  status={statusLabel.status}
                  size={13}
                  tintClassName={selected ? selectedThreadRowColors.iconTintClassName : undefined}
                />
                <Text
                  className={cn(
                    "text-xs font-weave-bold",
                    selected ? selectedThreadRowColors.foregroundClassName : statusLabel.className,
                  )}
                >
                  {statusLabel.label}
                  {status === "working" ? (
                    <ThreadListV2Duration
                      environmentId={thread.environmentId}
                      startedAt={resolveThreadWorkingStartedAt(thread)}
                      leadingSpace={statusLabel.label !== null}
                    />
                  ) : status === "waiting" ? (
                    <ThreadListV2Duration
                      environmentId={thread.environmentId}
                      startedAt={thread.latestRun?.completedAt ?? null}
                      leadingSpace={statusLabel.label !== null}
                    />
                  ) : null}
                </Text>
              </View>
            ) : showsTimeLabel ? (
              <Text
                className={cn(
                  "text-xs tabular-nums",
                  selected
                    ? selectedThreadRowColors.foregroundClassName
                    : rowAppearance.tertiaryForegroundClassName,
                )}
              >
                {timeLabel}
              </Text>
            ) : null}
          </View>
        </View>
        {failureText}
        {labelsLine}
      </View>
    </View>
  );

  const fadedCardContent = recede ? (
    <View style={{ opacity: 0.55 }}>{cardContent}</View>
  ) : (
    cardContent
  );

  const rowContent = (close: () => void) =>
    variant === "card" ? (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        className={rowAppearance.className}
        accessibilityHint={swipeAccessibilityHint}
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityActions={rowAccessibilityActions}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "openPullRequests") handleOpenPullRequests();
          if (event.nativeEvent.actionName === "dismissWoke") handleAcknowledgeWoke();
        }}
        onPress={() => {
          close();
          selectThread();
        }}
        style={rowAppearance.cardStyle}
      >
        <EnvironmentAccentEdge environmentId={thread.environmentId} selected={selected} />
        {sidebarPane ? (
          fadedCardContent
        ) : (
          <View>
            <View className={cn(THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME, "pl-2.5")}>
              {fadedCardContent}
            </View>
            {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
              <View className="ml-5 h-px bg-border-subtle" />
            ) : null}
          </View>
        )}
      </RowPressable>
    ) : (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        accessibilityHint={swipeAccessibilityHint}
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityActions={rowAccessibilityActions}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "openPullRequests") handleOpenPullRequests();
          if (event.nativeEvent.actionName === "dismissWoke") handleAcknowledgeWoke();
        }}
        className={rowAppearance.className}
        onPress={() => {
          close();
          selectThread();
        }}
        style={rowAppearance.style}
      >
        <EnvironmentAccentEdge environmentId={thread.environmentId} selected={selected} />
        <View
          className={cn(
            THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME,
            "min-h-[44px] flex-row items-start gap-1.5 py-2 pl-2.5",
            sidebarPane && "pr-3",
          )}
        >
          {glyph}
          <View className="min-w-0 flex-1">
            <View className="flex-row items-start gap-2">
              <Text
                className={cn(
                  "min-w-0 flex-1 text-lg",
                  selected
                    ? selectedThreadRowColors.foregroundClassName
                    : rowAppearance.mutedForegroundClassName,
                  isRegeneratingTitle && "opacity-55",
                )}
                numberOfLines={wrapTitle ? undefined : 2}
              >
                {thread.title}
              </Text>
              {titleMetadata}
            </View>
            <View className="flex-row items-end gap-2">
              <View className="min-w-0 flex-1">{rowMetadata}</View>
              <View className="mt-1 max-w-[55%] shrink-0 flex-row flex-wrap items-center justify-end gap-1.5">
                {props.hasQueuedMessages ? <QueuedMessageIcon selected={selected} /> : null}
                <ThreadWaitingBadge
                  attention={showsWaiting ? attention : null}
                  {...(selected
                    ? {
                        foregroundClassName: selectedThreadRowColors.foregroundClassName,
                        iconTintClassName: selectedThreadRowColors.iconTintClassName,
                      }
                    : {})}
                />
                {heldUp ? <HeldUpMark status={heldUp.status} selected={selected} /> : null}
                {snoozedRow || showsTimeLabel ? (
                  <Text
                    className={cn(
                      "text-xs tabular-nums",
                      selected
                        ? selectedThreadRowColors.mutedForegroundClassName
                        : snoozedRow
                          ? rowAppearance.mutedForegroundClassName
                          : rowAppearance.tertiaryForegroundClassName,
                    )}
                    style={{ fontFamily: MONO_FONT }}
                  >
                    {snoozedRow && props.snoozeWakeLabelText !== undefined
                      ? props.snoozeWakeLabelText
                      : timeLabel}
                  </Text>
                ) : null}
              </View>
            </View>
            {failureText}
            {labelsLine}
            {props.searchMatch ? (
              <ThreadSearchMatchExcerpt
                sidebar={sidebarPane}
                match={props.searchMatch}
                query={props.searchQuery ?? ""}
                selected={selected}
              />
            ) : null}
          </View>
        </View>
      </RowPressable>
    );

  if (!canOperateThread)
    return <View style={rowAppearance.swipeContainerStyle}>{rowContent(() => {})}</View>;

  return (
    <View collapsable={false}>
      {customSnoozeOpen && (
        <CustomSnoozeSheet onClose={() => setCustomSnoozeOpen(false)} onSnooze={handleSnooze} />
      )}
      <ThreadSwipeable
        dormant={dormant}
        threadKey={`${thread.environmentId}:${thread.id}`}
        backgroundColor={rowAppearance.swipeBackgroundColor}
        compactActions={variant === "slim"}
        containerStyle={rowAppearance.swipeContainerStyle}
        enableTrackpadSwipe
        fullSwipeAction="primary"
        fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
        listAnimatesLayout
        onDelete={handleDelete}
        onSwipeableClose={props.onSwipeableClose}
        onSwipeableWillOpen={props.onSwipeableWillOpen}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        resetKey={`${thread.environmentId}:${thread.id}:${variant}:${snoozedRow}:${thread.settledAt}:${thread.unsettledAt}:${thread.snoozedUntil}:${thread.pinnedAt}`}
        simultaneousWith={props.simultaneousSwipeGesture}
        threadTitle={thread.title}
      >
        {(close) => (
          <Menu
            accessibilityLabel={rowAccessibilityLabel}
            actions={menuActions}
            onPressAction={handleMenuAction}
            shouldOpenOnLongPress
          >
            {rowContent(close)}
          </Menu>
        )}
      </ThreadSwipeable>
    </View>
  );
});

type ThreadRowSources = {
  readonly thread: EnvironmentThreadShell;
  readonly project: PresentedEnvironmentProject | null;
  readonly providers: readonly ThreadListProvider[] | undefined;
  readonly providerInstance: ThreadRowProviderInstance | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind | undefined;
};

export function RecentThreadRow(
  props: ThreadRowSources & {
    readonly queued: boolean;
    readonly disabled: boolean;
    readonly onPress: () => void;
  },
) {
  const { thread, providerInstance } = props;
  const key = scopedThreadKey(thread.environmentId, thread.id);
  const hasDraft = useHasComposerDraft(key);
  const runningTerminalCount = useThreadRunningTerminalCount(thread.environmentId, thread.id);
  const pr = useThreadPr(thread);
  const { layout: rowLayout, wrapTitle } = useThreadRowLayout();
  const showsWaiting = rowLayout.title.includes("waiting") || rowLayout.details.includes("waiting");
  // A waiting-cards setting still loading reads as on.
  const attention = threadWaitingAttention(
    thread,
    useWaitingCardsEnabled(thread.environmentId) !== false,
  );
  const { fontScale } = useWindowDimensions();
  const machineIconSize = useScaledTextRole("label").fontSize * fontScale;
  const appearance = getThreadListV2RowAppearance(useUniwindTheme(), false, false);
  const activity = useThreadActivity(thread);
  const status = withThreadActivity(resolveThreadListV2RowStatus(thread), activity);
  const isUnread = status === "ready" && threadHasUnseenCompletion(thread);
  const working = status === "working";
  const waitDetail = useThreadWaitDetail(thread, status);
  const statusLabel = threadRowStatusPresentation(
    status,
    thread.goal?.status === "active",
    isUnread,
    waitDetail,
    useOpenGoals(thread),
    activity,
  );
  const timeLabel =
    status === "ready" && hasUnseenRestartCut(thread)
      ? CUT_OFF_TEXT
      : relativeTime(resolveThreadActivityTimestamp(thread) ?? thread.createdAt);
  const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerIconUrl = props.providers?.find(
    (provider) => provider.instanceId === instanceId,
  )?.iconUrl;
  const providerNameLabel = providerInstance
    ? providerInstanceNameLabel({
        provider: providerInstance.driverKind,
        displayName: providerInstance.displayName,
        showBadge: providerInstance.showBadge,
        iconUrl: providerIconUrl,
      })
    : null;
  const metadataProps = {
    thread,
    project: props.project,
    environmentLabel: props.environmentLabel,
    environmentMachine: props.environmentMachine,
    providerInstance,
    selected: false,
    appearance,
    machineIconSize,
    providerDrivers: resolveThreadListV2ProviderDrivers(thread, props.providers),
    providerIconUrl,
    providerNameLabel,
    hasDraft,
    runningTerminalCount,
    pr,
  };
  const label = threadListV2RowAccessibilityLabel({
    title: thread.title,
    variant: "card",
    woke: false,
    statusLabel: statusLabel?.accessibilityLabel,
    timeLabel,
    snoozeWakeLabel: undefined,
    environmentLabel: props.environmentLabel,
    hasWorktree: Boolean(thread.worktreePath),
    fromAutomation: Boolean(thread.automationTaskId),
    hasDraft,
    runningTerminalCount,
    providerNameLabel,
    hasQueuedMessages: props.queued,
    regeneratingTitle: false,
    waitingLabel: waitingBadgeLabel(attention),
  });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="min-h-11 flex-row items-start gap-1.5 border-b border-border-subtle py-3 pr-4 pl-2.5 active:bg-subtle"
    >
      <EnvironmentAccentEdge environmentId={thread.environmentId} selected={false} />
      <ThreadGlyph
        threadId={thread.id}
        seed={thread.glyphSeed}
        size={48}
        markSize={40}
        working={working}
        attention={
          isUnread ||
          status === "approval" ||
          status === "input" ||
          status === "failed" ||
          status === "limited"
        }
      />
      <View className="min-w-0 flex-1">
        <View className="flex-row items-start gap-2">
          <Text
            className="min-w-0 flex-1 text-lg font-weave-medium"
            numberOfLines={wrapTitle ? undefined : 2}
          >
            {thread.title}
          </Text>
          <ThreadRowMetadata {...metadataProps} items={rowLayout.title} line="title" />
        </View>
        <View className="flex-row items-end gap-2">
          <View className="min-w-0 flex-1">
            <ThreadRowMetadata {...metadataProps} items={rowLayout.details} line="details" />
          </View>
          <View className="max-w-[50%] flex-row flex-wrap items-center justify-end gap-1.5">
            {props.queued ? <QueuedMessageIcon selected={false} /> : null}
            <ThreadWaitingBadge attention={showsWaiting ? attention : null} />
            {thread.pinnedAt ? (
              <SymbolView name="pin" size={11} tintColorClassName="accent-icon-muted" />
            ) : null}
            {statusLabel ? <WorkStatusMark status={statusLabel.status} size={13} /> : null}
            <Text
              className={cn(
                "text-xs tabular-nums",
                statusLabel?.className ?? "text-foreground-muted",
              )}
            >
              {statusLabel ? statusLabel.label : timeLabel}
              {status === "working" || status === "waiting" ? (
                <ThreadListV2Duration
                  environmentId={thread.environmentId}
                  startedAt={
                    status === "working"
                      ? resolveThreadWorkingStartedAt(thread)
                      : (thread.latestRun?.completedAt ?? null)
                  }
                  leadingSpace={statusLabel?.label != null}
                />
              ) : null}
            </Text>
          </View>
        </View>
      </View>
    </Pressable>
  );
}

const NO_WORKING_AGENTS_ATOM = Atom.make(0);

function ThreadRowMetadata({
  thread,
  project,
  environmentLabel,
  environmentMachine,
  providerInstance,
  appearance,
  selected,
  machineIconSize,
  providerDrivers,
  providerIconUrl,
  providerNameLabel,
  hasDraft,
  runningTerminalCount,
  pr,
  prBadgeLabel,
  handleOpenPullRequests,
  items,
  line,
}: Omit<ThreadRowSources, "providers"> & {
  readonly appearance: ReturnType<typeof getThreadListV2RowAppearance>;
  readonly selected: boolean;
  readonly machineIconSize: number;
  readonly providerDrivers: ReturnType<typeof resolveThreadListV2ProviderDrivers>;
  readonly providerIconUrl: string | undefined;
  readonly providerNameLabel: string | null;
  readonly hasDraft: boolean;
  readonly runningTerminalCount: number;
  readonly pr: ReturnType<typeof useThreadPr>;
  readonly prBadgeLabel?: string | null;
  readonly handleOpenPullRequests?: () => void;
  readonly items: ReadonlyArray<ThreadRowItemId>;
  /** The title line shows icons only, beside the title; the details line adds their labels. */
  readonly line: "title" | "details";
}) {
  const compact = line === "title";
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const workingAgentCount = useAtomValue(
    items.includes("agents")
      ? environmentThreadShells.workingChildAgentCountAtom(threadRef)
      : NO_WORKING_AGENTS_ATOM,
  );
  // Only a thread with its own worktree owns its checkout's changes; others share one.
  const diff = useAtomValue(
    items.includes("changes") && thread.worktreePath
      ? checkoutDiffAtom(
          vcsEnvironment.status({
            environmentId: thread.environmentId,
            input: { cwd: thread.worktreePath, includeRemote: false },
          }),
        )
      : NO_CHECKOUT_DIFF_ATOM,
  );
  const metadataText = selected
    ? selectedThreadRowColors.mutedForegroundClassName
    : appearance.tertiaryForegroundClassName;
  const metadataTint = selected
    ? selectedThreadRowColors.mutedIconTintClassName
    : appearance.tertiaryIconTintClassName;
  const pullRequestMarker = pr ? (
    <>
      <SymbolView
        name={
          pr.kind === "stack"
            ? PullRequestGlyph.stack
            : pr.state === null
              ? PullRequestGlyph.pullRequest
              : pullRequestStatus({ state: pr.state, isDraft: pr.isDraft }).icon
        }
        size={12}
        tintColorClassName={
          pr.state === null || pr.isDraft
            ? appearance.mutedIconTintClassName
            : pr.state === "open"
              ? "accent-adaptive-emerald-600-400"
              : pr.state === "closed"
                ? "accent-adaptive-rose-600-400"
                : "accent-adaptive-violet-600-400"
        }
      />
      <Text
        accessibilityLabel={pr.accessibilityLabel}
        className={cn("text-xs", pr.textClassName)}
        style={{ fontFamily: MONO_FONT }}
      >
        {pr.label}
      </Text>
    </>
  ) : null;
  const renderItem = (id: ThreadRowItemId) => {
    switch (id) {
      case "pullRequests":
        if (!pullRequestMarker) return null;
        return handleOpenPullRequests ? (
          <Pressable
            key={id}
            // Padding cancelled by negative margin grows the touch target into
            // the row padding without moving the badge.
            className="-m-2.5 flex-row items-center gap-1 p-2.5"
            accessibilityRole="button"
            accessibilityLabel={prBadgeLabel ?? undefined}
            onPress={handleOpenPullRequests}
            // Handle long-press so opening the iOS row menu cannot also open the PR on release.
            onLongPress={() => undefined}
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            {pullRequestMarker}
          </Pressable>
        ) : (
          <View key={id} className="flex-row items-center gap-1">
            {pullRequestMarker}
          </View>
        );
      case "agents":
        return workingAgentCount === 0 ? null : (
          <View
            key={id}
            className="flex-row items-center gap-1"
            accessible
            accessibilityLabel={`${workingAgentCount} ${workingAgentCount === 1 ? "agent" : "agents"} working`}
          >
            <SymbolView name="robot" size={machineIconSize} tintColorClassName={metadataTint} />
            <Text className={cn("text-xs tabular-nums", metadataText)}>{workingAgentCount}</Text>
          </View>
        );
      case "changes":
        return diff === null ? null : (
          <PullRequestDiffStats key={id} additions={diff.insertions} deletions={diff.deletions} />
        );
      case "branch":
        if (!thread.worktreePath && !thread.branch) return null;
        return (
          <View key={id} className="min-w-0 shrink flex-row items-center gap-1">
            <SymbolView
              name={thread.worktreePath ? "square.on.square" : "arrow.triangle.branch"}
              size={machineIconSize}
              tintColorClassName={metadataTint}
            />
            {thread.branch ? (
              <Text
                className={cn("shrink text-xs", metadataText)}
                ellipsizeMode="middle"
                numberOfLines={1}
                style={compact ? { maxWidth: 96 } : undefined}
              >
                {thread.branch}
              </Text>
            ) : null}
          </View>
        );
      case "terminal":
        return runningTerminalCount > 0 ? (
          <View key={id} className="flex-row items-center gap-1">
            <SymbolView name="terminal" size={machineIconSize} tintColorClassName={metadataTint} />
            {runningTerminalCount > 1 ? (
              <Text className={cn("text-xs tabular-nums", metadataText)}>
                {runningTerminalCount}
              </Text>
            ) : null}
          </View>
        ) : null;
      case "provider":
        return providerInstance ? (
          <View key={id} className="flex-row items-center">
            {providerDrivers.slice(0, -1).map(
              (driver, index) => (
                /* oxlint-disable react/no-array-index-key -- Provider history can repeat a driver; these decorative icons have no local state. */ <View
                  key={`${driver}:${index}`}
                  className="-mr-1 opacity-30"
                >
                  <ProviderIcon provider={driver} size={12} />
                </View>
              ) /* oxlint-enable react/no-array-index-key */,
            )}
            <ProviderInstanceIcon
              iconUrl={providerIconUrl}
              provider={providerInstance.driverKind}
              size={14}
              displayName={providerInstance.displayName}
              accentColor={providerInstance.accentColor}
              showBadge={providerInstance.showBadge}
              surfaceColor={appearance.providerIconSurfaceColor}
            />
            {providerNameLabel && !compact ? (
              <Text
                className={cn("ml-1.5 text-xs", metadataText)}
                ellipsizeMode="middle"
                numberOfLines={1}
                style={{ maxWidth: 140 }}
              >
                {providerNameLabel}
              </Text>
            ) : null}
          </View>
        ) : null;
      case "machine":
        return environmentLabel ? (
          <View key={id} className="min-w-0 shrink flex-row items-center gap-1">
            <EnvironmentMachineSymbol
              kind={environmentMachine ?? "server"}
              size={machineIconSize}
              tintColorClassName={metadataTint}
            />
            {compact ? null : (
              <Text className={cn("shrink text-xs", metadataText)} numberOfLines={1}>
                {environmentLabel}
              </Text>
            )}
          </View>
        ) : null;
      case "automation":
        return thread.automationTaskId ? (
          <SymbolView
            key={id}
            name="calendar.badge.clock"
            size={machineIconSize}
            tintColorClassName={metadataTint}
          />
        ) : null;
      case "waiting":
        return null;
    }
  };
  const rendered = items.map(renderItem).filter((node) => node !== null);
  // The draft mark leads the title line and the project mark leads the details line.
  const leading = compact ? (
    hasDraft ? (
      <SymbolView
        name="square.and.pencil"
        size={machineIconSize}
        tintColorClassName={metadataTint}
      />
    ) : null
  ) : (
    <>
      {project ? (
        <ProjectFavicon
          environmentId={project.icon?.environmentId ?? thread.environmentId}
          faviconPath={project.icon ? project.icon.faviconPath : project.faviconPath}
          projectIcon={project.icon ? project.icon.projectIcon : project.projectIcon}
          size={machineIconSize}
          projectTitle={project.icon?.title ?? project.title}
          workspaceRoot={project.icon?.workspaceRoot ?? project.workspaceRoot}
        />
      ) : null}
    </>
  );
  // A details line with nothing but the project mark is left out, so the row stays short.
  if (rendered.length === 0 && (!compact || leading === null)) return null;
  return (
    <View
      className={cn(
        "min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1",
        compact ? "mt-1.5 max-w-[45%] shrink-0 justify-end" : "mt-1",
      )}
    >
      {leading}
      {rendered}
    </View>
  );
}
