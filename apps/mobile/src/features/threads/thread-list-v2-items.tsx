import { threadLabelAccent } from "@weave/client-runtime/thread-label-colors";
import { useThreadLabelColors } from "../../state/thread-label-colors";
import { handleThreadLabelAction } from "./threadLabelActions";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadRowContent, useThreadRowState } from "./ThreadRowContent";
import type { ThreadArc } from "@weave/client-runtime/state/thread-standings";
import * as Dialog from "../../components/ui/Dialog";
import { useMarkThreadUnread } from "./useMarkThreadUnread";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import {
  THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_DIVIDERS,
  selectedThreadRowColors,
  getThreadListV2NewBranchMenuTitle,
  getThreadListV2RowAppearance,
} from "./thread-list-v2-row-appearance";
import { RowPressable } from "../../components/ui/RowPressable";
import { EnvironmentAccentEdge } from "../../components/EnvironmentAccent";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { snoozeFromMenu } from "./snoozeFromMenu";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ThreadMoveDestination } from "./threadOrder";
import type { PresentedEnvironmentProject } from "../home/homeThreadList";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type { EnvironmentThreadSearchMatch } from "@weave/client-runtime/state/thread-search";
import { resolveThreadActivityTimestamp } from "@weave/client-runtime/state/thread-sort";
import { AuthOrchestrationOperateScope, type EnvironmentMachineKind } from "@weave/contracts";
import type { SnoozePresetSetting } from "@weave/contracts/settings";
import { canSnooze, CUT_OFF_TEXT } from "@weave/client-runtime/state/thread-settled";
import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import type { MenuAction } from "@react-native-menu/menu";
import { memo, useCallback, useMemo, useState, type ComponentProps } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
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
import { providerInstanceNameLabel } from "../../components/ProviderIcon";
import { useNowAfter } from "../../lib/clock";
import { relativeTime } from "../../lib/time";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useEnvironmentScope } from "../../state/session";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  resolveThreadPrBadgeAction,
  type ThreadPrPresentation,
} from "../../state/thread-pr-presentation";
import { useThreadPr } from "../../state/use-thread-pr";
import { useSwipeRowDormant } from "../home/swipe-row-activation";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { buildThreadTitleRegenerationMenuItems } from "./thread-title-regeneration-menu";
import {
  THREAD_LIST_V2_SETTLED_PAGE_COUNT,
  resolveThreadListV2SnoozeGateExpiryMs,
  resolveThreadListV2SnoozePresets,
  resolveThreadListV2SwipeActions,
  layoutThreadListV2RowMenuActions,
  threadListV2RowAccessibilityLabel,
} from "./threadListV2";
import {
  SETTLE_FINISHED_DELEGATES_TITLE,
  useCanSettleDelegates,
  useSettleFinishedDelegates,
} from "./settleFinishedDelegates";
import { waitingBadgeLabel } from "./waiting/waitingStrip.logic";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";

import type { WorkStatus } from "@weave/client-runtime/work-status";
import { WorkStatusMark } from "./WorkStatusMark";

// Two lines at the smallest, which also gives a finger enough to hit.
const THREAD_ROW_CLASS_NAME = "min-h-15 justify-center py-2 pr-4.5 pl-4";

const threadProviderIconUrl = (
  thread: Pick<EnvironmentThreadShell, "runtime" | "modelSelection">,
  providers: ReadonlyArray<ThreadListProvider> | undefined,
) =>
  providers?.find(
    ({ instanceId }) =>
      instanceId === (thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId),
  )?.iconUrl;

/** Adds the labels and arcs that the row shows as symbols to what it says. */
const withRowGroups = (
  label: string,
  thread: Pick<EnvironmentThreadShell, "tags">,
  arcs: readonly ThreadArc[],
) =>
  [
    label,
    ...(thread.tags?.length ? [`Labels: ${thread.tags.join(", ")}`] : []),
    ...(arcs.length > 0 ? [`Arc: ${arcs.map(({ name }) => name).join(", ")}`] : []),
  ].join(", ");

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
  const labelColors = useThreadLabelColors();
  const header = (
    <ThreadListV2Section
      label={props.expanded ? props.label : `${props.label} (${props.count})`}
      pane={props.pane}
      selected={props.holdsSelectedThread}
      needsUserCount={props.needsUserCount}
      labelColor={
        props.labelAccent ? threadLabelAccent(props.label, labelColors)[themeAppearance] : undefined
      }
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
                selected ? selectedThreadRowColors.iconTintClassName : "accent-foreground-muted"
              }
              type="monochrome"
              weight="semibold"
            />
            <Text
              className={cn(
                "text-xs font-weave-bold",
                selected ? selectedThreadRowColors.foregroundClassName : "text-foreground-muted",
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
  const { width: windowWidth } = useWindowDimensions();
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
  const providerInstance = props.providerInstance;
  const providerIconUrl = threadProviderIconUrl(thread, props.providers);
  const providerNameLabel = providerInstance
    ? providerInstanceNameLabel({
        provider: providerInstance.driverKind,
        iconUrl: providerIconUrl,
        displayName: providerInstance.displayName,
        showBadge: providerInstance.showBadge,
      })
    : null;
  const state = useThreadRowState(thread);
  const { status, statusLabel, attention, hasDraft, runningTerminalCount } = state;
  const pr = useThreadPr(thread);
  const prBadgeLabel = pr ? resolveThreadPrBadgeAction(pr).accessibilityLabel : null;
  const handleOpenPullRequests = useCallback(() => {
    if (pr) onOpenThreadPullRequests(thread, pr);
  }, [onOpenThreadPullRequests, pr, thread]);

  const { themeVariables: theme } = useAppearancePreferences();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected === true;
  const rowAppearance = getThreadListV2RowAppearance(theme, sidebarPane, selected);

  const showsWoke = status === "ready" && props.wokeAt !== null;
  // What outlives a snooze, a settle or the Woke bell: it still holds the work up.
  const heldUp =
    statusLabel?.status === "blocked" || statusLabel?.status === "needs you" ? statusLabel : null;
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const timeLabel = state.cutOff ? CUT_OFF_TEXT : props.timeLabel;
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

  const rowAccessibilityLabel = withRowGroups(baseAccessibilityLabel, thread, state.arcs);
  const setTag = useAtomCommand(threadEnvironment.setTag);

  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnread = useMarkThreadUnread();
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
                  ...(thread.agentTags?.some(({ tag }) => tag === label)
                    ? { subtitle: "Added by an agent" }
                    : {}),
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
    thread.agentTags,
    thread.branch,
    thread.tags,
    titleMenuItems,
  ]);
  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (canOperateThread && nativeEvent.event.startsWith("thread-label:")) {
        handleThreadLabelAction(
          nativeEvent.event,
          thread,
          (tag, tagged) =>
            void setTag({
              environmentId: thread.environmentId,
              input: { threadId: thread.id, tag, tagged },
            }),
        );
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
        void markThreadUnread({ environmentId: thread.environmentId, threadId: thread.id });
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
      snoozeFromMenu({
        event: nativeEvent.event,
        displayedPresets: snoozePresets,
        now: new Date(),
        presets: props.snoozePresets,
        onSnooze: handleSnooze,
      });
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

  const card = variant === "card";
  const content = (
    <ThreadRowContent
      thread={thread}
      state={state}
      project={props.project}
      environmentMachine={props.environmentLabel ? (props.environmentMachine ?? "server") : null}
      providerInstance={providerInstance}
      providerIconUrl={providerIconUrl}
      pr={pr}
      appearance={rowAppearance}
      selected={selected}
      quiet={!card}
      pinned={pinnedRow}
      queued={props.hasQueuedMessages === true}
      woke={showsWoke}
      wakeLabel={snoozedRow ? props.snoozeWakeLabelText : undefined}
      timeLabel={props.timeLabel}
      animateGlyph={props.animateGlyph !== false}
      familyDepth={props.familyDepth}
    >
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
    </ThreadRowContent>
  );
  const rowContent = (close: () => void) => (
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
        content
      ) : (
        <View>
          <View className={THREAD_ROW_CLASS_NAME}>{content}</View>
          {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
            <View className="ml-5 h-px bg-border-subtle" />
          ) : null}
        </View>
      )}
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
  const state = useThreadRowState(thread);
  const pr = useThreadPr(thread);
  const appearance = getThreadListV2RowAppearance(useUniwindTheme(), false, false);
  const timeLabel = relativeTime(resolveThreadActivityTimestamp(thread) ?? thread.createdAt);
  const providerIconUrl = threadProviderIconUrl(thread, props.providers);
  const providerNameLabel = providerInstance
    ? providerInstanceNameLabel({
        provider: providerInstance.driverKind,
        displayName: providerInstance.displayName,
        showBadge: providerInstance.showBadge,
        iconUrl: providerIconUrl,
      })
    : null;
  const label = withRowGroups(
    threadListV2RowAccessibilityLabel({
      title: thread.title,
      variant: "card",
      woke: false,
      statusLabel: state.statusLabel?.accessibilityLabel,
      timeLabel: state.cutOff ? CUT_OFF_TEXT : timeLabel,
      snoozeWakeLabel: undefined,
      environmentLabel: props.environmentLabel,
      hasWorktree: Boolean(thread.worktreePath),
      fromAutomation: Boolean(thread.automationTaskId),
      hasDraft: state.hasDraft,
      runningTerminalCount: state.runningTerminalCount,
      providerNameLabel,
      hasQueuedMessages: props.queued,
      regeneratingTitle: false,
      waitingLabel: waitingBadgeLabel(state.attention),
    }),
    thread,
    state.arcs,
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(THREAD_ROW_CLASS_NAME, "border-b border-border-subtle active:bg-subtle")}
    >
      <EnvironmentAccentEdge environmentId={thread.environmentId} selected={false} />
      <ThreadRowContent
        thread={thread}
        state={state}
        project={props.project}
        environmentMachine={props.environmentLabel ? (props.environmentMachine ?? "server") : null}
        providerInstance={providerInstance}
        providerIconUrl={providerIconUrl}
        pr={pr}
        appearance={appearance}
        pinned={thread.pinnedAt != null}
        queued={props.queued}
        timeLabel={timeLabel}
      />
    </Pressable>
  );
}
