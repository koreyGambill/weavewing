import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@weave/client-runtime/clock";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
} from "@weave/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  checkoutDiffAtom,
  NO_CHECKOUT_DIFF_ATOM,
} from "@weave/client-runtime/state/sidebar-row-items";
import { CUT_OFF_TEXT, hasUnseenRestartCut } from "@weave/client-runtime/state/thread-settled";
import { withThreadActivity } from "@weave/client-runtime/thread-activity";
import { threadLabelAccent } from "@weave/client-runtime/thread-label-colors";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import type { EnvironmentId, EnvironmentMachineKind } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { Platform, Text as RNText, useWindowDimensions, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { ProviderInstanceIcon } from "../../components/ProviderIcon";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useLargeText } from "../../components/ui/useLargeText";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useThreadRunningTerminalCount } from "../../state/terminal";
import { useThreadLabelColors } from "../../state/thread-label-colors";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import { useWaitingCardsEnabled } from "../../state/thread-questions";
import { useOpenGoals, useThreadActivity, useThreadArcs } from "../../state/thread-standings";
import { environmentThreadShells } from "../../state/threads";
import { useHasComposerDraft } from "../../state/use-composer-drafts";
import { vcsEnvironment } from "../../state/vcs";
import type { PresentedEnvironmentProject } from "../home/homeThreadList";
import { PullRequestDiffStats } from "../pull-requests/PullRequestPresentation";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { QueuedMessageIcon } from "./queued-message-icon";
import {
  selectedThreadRowColors,
  type getThreadListV2RowAppearance,
} from "./thread-list-v2-row-appearance";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import { useThreadRowLayout } from "./thread-row-layout";
import { threadRowStatusPresentation } from "./thread-row-status";
import { ThreadGlyph } from "./ThreadGlyph";
import { resolveThreadListV2RowStatus, threadHasUnseenCompletion } from "./threadListV2";
import { ArcRing } from "./ThreadRowMarks";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import { useThreadWaitDetail } from "./useThreadWaitDetail";
import { ThreadWaitingBadge } from "./waiting/ThreadWaitingBadge";
import { WorkStatusMark } from "./WorkStatusMark";

const GLYPH_SIZE = 30;
const NO_WORKING_AGENTS_ATOM = Atom.make(0);
// DM Sans has no tabular figures, so a ticking timer in it reflows the row every second.
const TABULAR_DURATION_STYLE = {
  fontFamily: Platform.OS === "ios" ? "System" : "sans-serif",
  fontVariant: ["tabular-nums"],
} as const;

/** What a thread's row says about how the thread is doing. */
export function useThreadRowState(thread: EnvironmentThreadShell) {
  const activity = useThreadActivity(thread);
  const status = withThreadActivity(resolveThreadListV2RowStatus(thread), activity);
  const isUnread = status === "ready" && threadHasUnseenCompletion(thread);
  const waitDetail = useThreadWaitDetail(thread, status);
  const statusLabel = threadRowStatusPresentation(
    status,
    thread.goal?.status === "active",
    isUnread,
    waitDetail,
    useOpenGoals(thread),
    activity,
  );
  // A waiting-cards setting still loading reads as on.
  const attention = threadWaitingAttention(
    thread,
    useWaitingCardsEnabled(thread.environmentId) !== false,
  );
  return {
    status,
    isUnread,
    statusLabel,
    attention,
    cutOff: status === "ready" && hasUnseenRestartCut(thread),
    hasDraft: useHasComposerDraft(scopedThreadKey(thread.environmentId, thread.id)),
    runningTerminalCount: useThreadRunningTerminalCount(thread.environmentId, thread.id),
    arcs: useThreadArcs(thread),
  };
}

function Duration(props: { readonly environmentId: EnvironmentId; readonly startedAt: string }) {
  const startedAtMs = Date.parse(props.startedAt);
  const nowMs = useVisibleSecondClock(Number.isFinite(startedAtMs));
  return Number.isFinite(startedAtMs) ? (
    <RNText style={TABULAR_DURATION_STYLE}>
      {formatWorkingDurationLabel(toServerClock(props.environmentId, nowMs) - startedAtMs)}
    </RNText>
  ) : null;
}

/** A place in the row that stays empty where a thread has nothing for it, so symbols line up. */
function Column(props: { readonly width: number; readonly children: ReactNode }) {
  return (
    <View className="flex-row items-center" style={{ width: props.width }}>
      {props.children}
    </View>
  );
}

/**
 * A thread's glyph and its two lines: the title with its state, then the project and one symbol per
 * column with the time at the end. The row speaks all of it in its own label, so nothing in here
 * is a control or a stop for a screen reader.
 */
export function ThreadRowContent(props: {
  readonly thread: EnvironmentThreadShell;
  readonly state: ReturnType<typeof useThreadRowState>;
  readonly project: PresentedEnvironmentProject | null;
  /** Null where every listed thread runs on the same computer. */
  readonly environmentMachine: EnvironmentMachineKind | null;
  readonly providerInstance: ThreadRowProviderInstance | null;
  readonly providerIconUrl: string | undefined;
  readonly pr: ThreadPrPresentation | null;
  readonly appearance: ReturnType<typeof getThreadListV2RowAppearance>;
  readonly selected?: boolean;
  /** A settled or snoozed thread, whose title steps back. */
  readonly quiet?: boolean;
  readonly pinned?: boolean;
  readonly queued?: boolean;
  readonly woke?: boolean;
  /** When a snoozed thread wakes, which stands in the place of its state and time. */
  readonly wakeLabel?: string | undefined;
  readonly timeLabel: string;
  readonly animateGlyph?: boolean;
  readonly familyDepth?: number | undefined;
  /** Shown below, such as the message that matches a search. */
  readonly children?: ReactNode;
}) {
  const { thread, state, project, appearance, pr } = props;
  const { status, statusLabel, attention, arcs } = state;
  const selected = props.selected === true;
  const { shown, detailsLine, wrapTitle } = useThreadRowLayout();
  const large = useLargeText();
  const { fontScale } = useWindowDimensions();
  const size = useScaledTextRole("label").fontSize * fontScale * 1.1;
  const titleLineHeight = useScaledTextRole("body").lineHeight * fontScale;
  // Beside a title of several lines, the glyph and the marks belong to its first one.
  const firstLine = large || wrapTitle ? { height: titleLineHeight } : undefined;
  const { themeAppearance } = useAppearancePreferences();
  const labelColors = useThreadLabelColors();
  const workingAgentCount = useAtomValue(
    shown.has("agents")
      ? environmentThreadShells.workingChildAgentCountAtom({
          environmentId: thread.environmentId,
          threadId: thread.id,
        })
      : NO_WORKING_AGENTS_ATOM,
  );
  // Only a thread with its own worktree owns its checkout's changes; others share one.
  const diff = useAtomValue(
    shown.has("changes") && thread.worktreePath
      ? checkoutDiffAtom(
          vcsEnvironment.status({
            environmentId: thread.environmentId,
            input: { cwd: thread.worktreePath, includeRemote: false },
          }),
        )
      : NO_CHECKOUT_DIFF_ATOM,
  );

  const selectedTint = selected ? selectedThreadRowColors.iconTintClassName : undefined;
  const mutedTint = selected
    ? selectedThreadRowColors.mutedIconTintClassName
    : appearance.tertiaryIconTintClassName;
  const mutedText = selected
    ? selectedThreadRowColors.mutedForegroundClassName
    : appearance.tertiaryForegroundClassName;
  const symbol = (name: AppSymbolName, tint = mutedTint) => (
    <SymbolView name={name} size={size * 0.95} tintColorClassName={tint} type="monochrome" />
  );
  const counted = (name: AppSymbolName, count: number) => (
    <View className="flex-row items-center gap-0.5">
      {symbol(name)}
      {count > 1 ? <Text className={cn("text-xs tabular-nums", mutedText)}>{count}</Text> : null}
    </View>
  );

  const snoozed = props.wakeLabel !== undefined;
  // A mark that holds the work up outlives a snooze, a settle and the wake bell.
  const heldUp = statusLabel?.status === "blocked" || statusLabel?.status === "needs you";
  const showsMark = statusLabel !== undefined && (heldUp || !(snoozed || props.quiet));
  const marks = (
    <View className="shrink-0 flex-row items-center gap-1.5" style={firstLine}>
      {props.queued ? <QueuedMessageIcon selected={selected} /> : null}
      {state.hasDraft ? symbol("square.and.pencil") : null}
      {props.pinned ? symbol("pin") : null}
      {props.woke ? symbol("bell.badge", selectedTint ?? "accent-primary-text") : null}
      {shown.has("waiting") && statusLabel?.status !== "needs you" ? (
        <ThreadWaitingBadge
          attention={attention}
          {...(selected
            ? {
                foregroundClassName: selectedThreadRowColors.foregroundClassName,
                iconTintClassName: selectedThreadRowColors.iconTintClassName,
              }
            : {})}
        />
      ) : null}
      {showsMark ? (
        <WorkStatusMark
          status={statusLabel.mark ?? statusLabel.status}
          size={size}
          tintClassName={selectedTint}
        />
      ) : null}
    </View>
  );

  const startedAt = snoozed
    ? null
    : status === "working"
      ? resolveThreadWorkingStartedAt(thread)
      : status === "waiting"
        ? (thread.latestRun?.completedAt ?? null)
        : null;
  const time =
    startedAt !== null || snoozed || shown.has("activityTime") ? (
      <Text
        className={cn(
          "shrink-0 text-right text-xs tabular-nums",
          startedAt !== null && !selected && statusLabel ? statusLabel.className : mutedText,
        )}
        style={{ minWidth: size * 2.1 }}
        numberOfLines={1}
      >
        {startedAt === null ? (
          (props.wakeLabel ?? props.timeLabel)
        ) : (
          <Duration environmentId={thread.environmentId} startedAt={startedAt} />
        )}
      </Text>
    ) : null;

  const labels = thread.tags ?? [];
  const shownArcs = arcs.filter((arc) => arc.status !== "dropped");
  const details = (
    <View
      className={cn("min-w-0 flex-row items-center gap-1.5", large ? "w-full flex-wrap" : "flex-1")}
    >
      {shown.has("project") && project ? (
        <>
          <ProjectFavicon
            environmentId={project.icon?.environmentId ?? thread.environmentId}
            faviconPath={project.icon ? project.icon.faviconPath : project.faviconPath}
            projectIcon={project.icon ? project.icon.projectIcon : project.projectIcon}
            size={size}
            projectTitle={project.icon?.title ?? project.title}
            workspaceRoot={project.icon?.workspaceRoot ?? project.workspaceRoot}
          />
          <Text className={cn("min-w-0 shrink text-xs", mutedText)} numberOfLines={1}>
            {project.title}
          </Text>
        </>
      ) : null}
      {state.cutOff ? (
        <Text className={cn("shrink-0 text-xs", mutedText)}>{CUT_OFF_TEXT}</Text>
      ) : null}
      {shown.has("pullRequests") && pr ? (
        <View className="shrink-0 flex-row items-center gap-0.5">
          {symbol(
            pr.kind === "stack"
              ? PullRequestGlyph.stack
              : pr.state === null
                ? PullRequestGlyph.pullRequest
                : pullRequestStatus({ state: pr.state, isDraft: pr.isDraft }).icon,
            selectedTint ??
              (pr.state === null || pr.isDraft
                ? mutedTint
                : pr.state === "open"
                  ? "accent-adaptive-emerald-600-400"
                  : pr.state === "closed"
                    ? "accent-adaptive-rose-600-400"
                    : "accent-adaptive-violet-600-400"),
          )}
          <Text className={cn("text-xs", selected ? mutedText : pr.textClassName)}>{pr.label}</Text>
        </View>
      ) : null}
      {workingAgentCount > 0 ? (
        <View className="flex-row items-center gap-0.5">
          {symbol("robot")}
          <Text className={cn("text-xs tabular-nums", mutedText)}>{workingAgentCount}</Text>
        </View>
      ) : null}
      {diff === null ? null : (
        <PullRequestDiffStats additions={diff.insertions} deletions={diff.deletions} />
      )}
      {shown.has("branch") && (thread.worktreePath || thread.branch) ? (
        <View className="min-w-0 shrink flex-row items-center gap-1">
          {symbol(thread.worktreePath ? "square.on.square" : "arrow.triangle.branch")}
          <Text
            className={cn("shrink text-xs", mutedText)}
            ellipsizeMode="middle"
            numberOfLines={1}
          >
            {thread.branch}
          </Text>
        </View>
      ) : null}
      {shown.has("terminal") && state.runningTerminalCount > 0
        ? counted("terminal", state.runningTerminalCount)
        : null}
      {shown.has("automation") && thread.automationTaskId ? symbol("calendar.badge.clock") : null}
    </View>
  );
  const column = (width: number, content: ReactNode) =>
    // Large text leaves no room to keep empty places.
    large ? content : <Column width={size * width}>{content}</Column>;
  const columns = (
    <>
      {shown.has("arc")
        ? column(
            1.15,
            shownArcs[0] ? (
              <ArcRing arc={shownArcs[0]} size={size} tintClassName={selectedTint} />
            ) : null,
          )
        : null}
      {shown.has("labels")
        ? column(
            2.1,
            labels[0] === undefined ? null : (
              <View className="flex-row items-center gap-px">
                <SymbolView
                  name="tag.fill"
                  size={size * 0.95}
                  tintColor={threadLabelAccent(labels[0], labelColors)[themeAppearance]}
                  type="monochrome"
                />
                {labels.length > 1 ? (
                  <Text className={cn("text-xs tabular-nums", mutedText)}>
                    +{labels.length - 1}
                  </Text>
                ) : null}
              </View>
            ),
          )
        : null}
      {shown.has("provider")
        ? column(
            1.25,
            props.providerInstance ? (
              <ProviderInstanceIcon
                iconUrl={props.providerIconUrl}
                provider={props.providerInstance.driverKind}
                size={size}
                displayName={props.providerInstance.displayName}
                accentColor={props.providerInstance.accentColor}
                showBadge={props.providerInstance.showBadge}
                surfaceColor={appearance.providerIconSurfaceColor}
              />
            ) : null,
          )
        : null}
      {shown.has("machine") && props.environmentMachine !== null
        ? column(
            1.25,
            <EnvironmentMachineSymbol
              kind={props.environmentMachine}
              size={size * 0.95}
              tintColorClassName={mutedTint}
            />,
          )
        : null}
    </>
  );

  return (
    <View
      className={cn("flex-row gap-3.5", firstLine ? "items-start" : "items-center")}
      style={{ paddingLeft: Math.min(props.familyDepth ?? 0, 3) * 12 }}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      {shown.has("glyph") ? (
        <View className="justify-center" style={firstLine}>
          <ThreadGlyph
            threadId={thread.id}
            seed={thread.glyphSeed}
            working={props.animateGlyph !== false && status === "working"}
            size={GLYPH_SIZE}
            markSize={GLYPH_SIZE}
          />
        </View>
      ) : null}
      <View className="min-w-0 flex-1">
        <View className={cn("flex-row gap-2", firstLine ? "items-start" : "items-center")}>
          <Text
            className={cn(
              "min-w-0 flex-1 text-base",
              (state.isUnread || heldUp || status === "working") && "font-weave-medium",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : props.quiet
                  ? appearance.mutedForegroundClassName
                  : appearance.foregroundClassName,
              thread.titleRegeneration != null && "opacity-55",
            )}
            numberOfLines={wrapTitle ? undefined : large ? 2 : 1}
          >
            {thread.title}
          </Text>
          {marks}
          {detailsLine ? null : time}
        </View>
        {detailsLine ? (
          <View className={cn("mt-1 flex-row items-center gap-1.5", large && "flex-wrap")}>
            {details}
            {columns}
            {large ? <View className="flex-1" /> : null}
            {time}
          </View>
        ) : null}
        {props.children}
      </View>
    </View>
  );
}
