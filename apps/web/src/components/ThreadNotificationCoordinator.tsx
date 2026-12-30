import { threadHandoffStore } from "../threadHandoff";
import { resolveThreadRouteTarget, threadRouteTargetKey } from "../threadRoutes";
import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@weave/client-runtime/state/models";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import { createNotificationAlertGate } from "@weave/client-runtime/state/notifications";
import { isShownUnderParent } from "@weave/client-runtime/state/threads";
import type { AnyRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@weave/client-runtime/state/entities";
import type {
  ChannelIncident,
  EnvironmentId,
  NotificationSeverity,
  OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
  WaitingItemSummary,
} from "@weave/contracts";
import { hasBanner } from "@weave/shared/channelMute";
import { monitorHoldsWakeCompletion } from "@weave/shared/orchestrationV2PendingBackgroundWork";
import type { ClientSettings } from "@weave/contracts/settings";
import * as Option from "effect/Option";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";
import {
  BellIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { isWindowsPlatform } from "../lib/utils";
import { environmentSummaries } from "../state/presentation";
import { OVERRIDE_NOTIFICATION_PREFIX } from "@weave/contracts";
import { serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { environmentThreadDetails, environmentThreadShells } from "../state/threads";
import { type AttentionCard, attentionCardSeen } from "../attentionCardInView";
import { visibleThreadTab, showThreadAttention } from "../threadAttention";
import { cacheFightPresentation, dismissCacheFight, showCacheFight } from "../cacheFight";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";
import { selectThreadTileLayout, useRightPanelStore } from "../rightPanelStore";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import { type ChannelEntry, channelPosts, channelsAtom } from "../state/channels";
import { openChannels } from "./channels/channelNavigation";
import {
  channelNotificationLabel,
  createChannelAnswerObserver,
  createChannelNotificationObserver,
} from "./channels/channelNotifications";
import { openInbox } from "./inbox/openInbox";
import { isSettingsFloatingNow } from "./settings/settingsFloating";
import { useSettingsTile } from "./settings/settingsTile";
import { closeAppModal, isAppModalPage } from "./sidebar/mainAppLocation";
import { resolveSidebarThreadStatus, type SidebarThreadStatus } from "./Sidebar.logic";
import {
  askedSince,
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";
import { toastManager } from "./ui/toast";

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: SidebarThreadStatus;
}

type ToastId = ReturnType<typeof toastManager.add>;

/**
 * How long a chat may take to draw a card and scroll to it before its notice comes anyway. The
 * thread list hears of a request first; in the running app its card followed after up to 2.6 seconds.
 */
const CARD_WAIT_MS = 3_000;

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  reconnecting: boolean;
  readonly seenCacheFights: Set<RunId>;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

/**
 * Turns thread status transitions in every connected environment into sounds, in-app toasts,
 * and desktop notifications, and keeps the dock badge in step with the unread ones.
 */
/**
 * Opens a notification's target in the side panel, first closing a modal Settings or Usage
 * page that would cover it. Floating or tiled Settings sits beside the panel and stays open.
 */
export function openFromNotification(router: AnyRouter, open: () => void) {
  const { pathname } = router.state.location;
  const settingsBeside =
    pathname !== "/usage" &&
    (isSettingsFloatingNow() || useSettingsTile.getState().ownerKey !== null);
  if (isAppModalPage(pathname) && !settingsBeside) void closeAppModal(router);
  open();
}

export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const pending = new Map<
    string,
    { environmentId: EnvironmentId; threadId: ThreadId; notification: Notification }
  >();
  const watched = new Map<EnvironmentId, WatchedEnvironment>();

  const trackNotification = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    notification: Notification,
  ) => {
    pending.get(notification.tag)?.notification.close();
    pending.set(notification.tag, { environmentId, threadId, notification });
    setNotificationBadge(pending.size);
  };
  // Toast ids by thread key, so hiding or opening a thread, or removing its environment, closes them.
  const openToasts = new Map<string, Array<ToastId>>();
  const forgetToast = (key: string, toastId: ToastId) => {
    const remaining = (openToasts.get(key) ?? []).filter((id) => id !== toastId);
    if (remaining.length === 0) openToasts.delete(key);
    else openToasts.set(key, remaining);
  };
  const closeToasts = (shouldClose: (key: string) => boolean) => {
    for (const [key, toastIds] of openToasts) {
      if (!shouldClose(key)) continue;
      for (const toastId of toastIds) toastManager.close(toastId);
      openToasts.delete(key);
    }
  };
  // The thread the user can really see. A thread passed quickly is on the route but never shown.
  const activeThread = (): { environmentId?: EnvironmentId; threadId?: ThreadId } => {
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    if (target?.kind !== "server") return {};
    const { opening, presentedKey } = threadHandoffStore.getState();
    const shown =
      !opening && (presentedKey === undefined || presentedKey === threadRouteTargetKey(target));
    return shown ? target.threadRef : {};
  };
  const closeOpenedThreadToasts = () => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return;
    const opened = threadKey({ environmentId, threadId });
    closeToasts((key) => key === opened);
  };
  // A notification shown before the tag filter turned on must not stay on screen. While hiding,
  // one whose thread left the live list (archived) cannot be judged, so it closes too.
  const closeHiddenPending = () => {
    const hidden = registry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const live = registry.get(environmentThreadShells.anyEnvironmentHidingAtom)
      ? new Set(registry.get(environmentThreadShells.threadRefsAtom).map(threadKey))
      : null;
    const shouldClose = (key: string) => hidden.has(key) || (live !== null && !live.has(key));
    closeToasts(shouldClose);
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (!shouldClose(threadKey(entry))) continue;
      entry.notification.close();
      pending.delete(tag);
    }
    if (count !== pending.size) setNotificationBadge(pending.size);
  };
  const clearPending = () => {
    for (const { notification } of pending.values()) notification.close();
    pending.clear();
    setNotificationBadge(0);
  };

  /** Every request the thread's open chat has loaded; the thread list names only one. */
  const pendingRequestIds = ({ thread }: NotificationState) =>
    registry
      .get(
        environmentThreadDetails.quietThreadAtom(scopeThreadRef(thread.environmentId, thread.id)),
      )
      ?.projection.runtimeRequests.flatMap(({ id, status }) => (status === "pending" ? [id] : []));

  /** The card of what the thread needs, if that is the only thing it needs from the user. */
  const soleCard = (
    state: NotificationState,
    asked: WaitingItemSummary | null,
  ): AttentionCard | null => {
    const { raw, status, thread } = state;
    const failed = status === "failed" || status === "limited";
    const requestId = raw.pendingRuntimeRequest?.id;
    const needs = threadWaitingAttention(thread, true).total + (failed ? 1 : 0);
    if (needs !== 1 || !pendingRequestIds(state)?.every((id) => id === requestId)) return null;
    if (asked !== null) return `${asked.kind}:${asked.ref}`;
    if (failed) return thread.latestRun ? `failure:${thread.latestRun.runId}` : null;
    const waits = status === "approval" || status === "input";
    return waits && requestId !== undefined ? `${status}:${requestId}` : null;
  };

  /** Whether what `state` announced still waits. When nothing says that it ended, it does. */
  const stillOpen = (
    latest: NotificationState,
    state: NotificationState,
    asked: WaitingItemSummary | null,
  ) => {
    if (asked !== null)
      return latest.raw.waiting?.some(
        ({ key, state, sent }) => key === asked.key && state === "open" && sent !== true,
      );
    if (latest.attention === state.attention) return true;
    if (latest.attention === null || state.requestId === null) return false;
    return pendingRequestIds(latest)?.some((id) => id === state.requestId) !== false;
  };

  const looking = () => document.visibilityState === "visible" && document.hasFocus();

  /** Calls `tell` unless the user sees the card in time. Any other change tells at once. */
  const awaitCard = (
    card: AttentionCard,
    tabId: string,
    state: NotificationState,
    asked: WaitingItemSummary | null,
    tell: () => void,
  ) => {
    const { environmentId, id } = state.thread;
    const until = performance.now() + CARD_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      const latest = watched.get(environmentId)?.previous.get(id);
      const open = latest !== undefined && stillOpen(latest, state, asked);
      const alone = open && looking() && soleCard(latest, asked) === card;
      const seen = alone && attentionCardSeen(tabId, card);
      if (alone && !seen && performance.now() < until) {
        timer = setTimeout(look, 50);
        return;
      }
      window.removeEventListener("blur", look);
      document.removeEventListener("visibilitychange", look);
      if (open && !seen) tell();
    };
    window.addEventListener("blur", look);
    document.addEventListener("visibilitychange", look);
    look();
  };

  const present = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
    /** The sound and the cue came at once; only the notice waited. */
    waited = false,
  ) => {
    const { thread, status } = state;
    if (
      registry
        .get(environmentThreadShells.hiddenThreadKeysAtom)
        .has(threadKey({ environmentId, threadId: thread.id }))
    )
      return;
    const {
      notificationMode: mode,
      inAppNotificationsEnabled,
      threadGlyphAlertsEnabled,
    } = getClientSettings();
    const active = activeThread();
    const route =
      active.environmentId && active.threadId
        ? { environmentId: active.environmentId, threadId: active.threadId }
        : null;
    const documentVisible = document.visibilityState === "visible";
    const shownInTab = visibleThreadTab(
      { environmentId, threadId: thread.id },
      route,
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, route),
      documentVisible,
      window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches,
    );
    const visible = shownInTab !== null;
    if (threadGlyphAlertsEnabled && documentVisible && !waited) {
      showThreadAttention({
        environmentId,
        threadId: thread.id,
        seed: thread.glyphSeed,
        title: thread.title,
        presentation: visible ? "pane" : "overlay",
      });
    }
    const startedAt = Date.parse(thread.latestRun?.startedAt ?? "");
    const asked =
      kind === "completion"
        ? askedSince(state.raw.waiting, Number.isFinite(startedAt) ? startedAt : null)
        : null;
    const body = asked === null ? thread.title : `${thread.title}: ${asked.title}`;
    const title =
      asked !== null
        ? asked.kind === "question"
          ? "Question for you"
          : "Task for you"
        : kind === "completion"
          ? "Thread completed"
          : status === "approval"
            ? "Approval needed"
            : status === "limited"
              ? "Usage limit reached"
              : status === "failed"
                ? "Thread failed"
                : "Input needed";
    if (hasNotificationSound(mode) && !waited) {
      void playNotificationSound(asked === null ? kind : "input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    const alreadyInView =
      kind === "completion" && asked === null
        ? visible
        : active.environmentId === environmentId && active.threadId === thread.id;
    if (inAppNotificationsEnabled && looking() && !alreadyInView) {
      const card = waited ? null : soleCard(state, asked);
      if (card !== null && shownInTab !== null)
        return awaitCard(card, shownInTab, state, asked, () =>
          present(environmentId, state, kind, true),
        );
      const toastKey = threadKey({ environmentId, threadId: thread.id });
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => forgetToast(toastKey, toastId),
        type:
          asked !== null
            ? "warning"
            : kind === "completion"
              ? "success"
              : status === "failed"
                ? "error"
                : "warning",
        title,
        description: body,
        data: {
          hideCopyButton: true,
          leadingIcon:
            kind === "completion" && asked === null ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : status === "approval" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "limited" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: "Open thread",
          onClick: () => {
            toastManager.close(toastId);
            void router.navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: thread.id },
            });
          },
        },
      });
      openToasts.set(toastKey, [...(openToasts.get(toastKey) ?? []), toastId]);
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      (documentVisible && document.hasFocus()) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, {
        body,
        tag: threadNotificationTag(environmentId, thread.id),
        silent: true,
        // Windows drops clicks after a toast moves into Notification Center.
        requireInteraction: kind === "completion" && isWindowsPlatform(navigator.platform),
      });
      trackNotification(environmentId, thread.id, notification);
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: thread.id },
        });
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  /** Whether this window shows it as a banner, or as the label a banner leaves. */
  const inBanner = (isIt: (entry: ChannelEntry, incident: ChannelIncident) => boolean) =>
    registry
      .get(channelsAtom)
      .some(
        (entry) =>
          hasBanner(entry.channel) &&
          entry.channel.incidents?.some((it) => it.endedAt === null && isIt(entry, it)),
      );

  // Critical alerts whatever the focus; warnings alert only away from the app, toasting inside it.
  const presentChannelNotification = (item: {
    title: string;
    body?: string;
    severity: NotificationSeverity;
    source: "alert" | "post" | "answer";
    tag: string;
    inBanner?: boolean;
    open: () => void;
  }) => {
    const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
    const critical = item.severity === "critical";
    const info = item.severity === "info";
    const looking = document.visibilityState === "visible" && document.hasFocus();
    const label = channelNotificationLabel(item.source, item.severity);
    if (critical && hasNotificationSound(mode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (looking && inAppNotificationsEnabled && !item.inBanner) {
      const toastId: ToastId = toastManager.add({
        type: critical ? "error" : info ? "info" : "warning",
        title: item.title,
        description: label,
        data: {
          hideCopyButton: true,
          leadingIcon: (
            <BellIcon
              aria-hidden
              className={
                critical
                  ? "size-4 text-destructive-foreground"
                  : info
                    ? "size-4 text-muted-foreground"
                    : "size-4 text-warning-foreground"
              }
            />
          ),
        },
        actionProps: {
          children: "Open Feed",
          onClick: () => {
            toastManager.close(toastId);
            openFromNotification(router, item.open);
          },
        },
      });
    }
    if (
      !hasDesktopNotifications(mode) ||
      (looking && !critical) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(`${label}: ${item.title}`, {
        body: item.body?.slice(0, 200) ?? "",
        tag: item.tag,
        silent: true,
      });
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        openFromNotification(router, item.open);
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
    newSnapshot = false,
  ) => {
    const baselining = entry.reconnecting || newSnapshot;
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const changed: Array<[NotificationState | undefined, NotificationState]> = [];
    for (const rawThread of threads) {
      if (
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        )
      ) {
        continue;
      }
      const prior = previous.get(rawThread.id);
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.subagentRequest === subagentRequest
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      let status = resolveSidebarThreadStatus(thread);
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      const needsAttention =
        status === "input" || status === "approval" || status === "failed" || status === "limited";
      const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : requestId !== null
          ? `${status}:${requestId}`
          : `${thread.latestRun?.runId ?? ""}:${status}`;
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      const settled = completed && !monitorHoldsWakeCompletion(rawThread);
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state = {
        raw: rawThread,
        subagentRequest,
        thread,
        status,
        attention,
        requestId,
        settled,
        completedAt: settled ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([prior, state]);
    }
    entry.reconnecting = false;
    entry.previous = next;
    entry.gate.retain(new Set(next.keys()));
    const now = Date.now();
    for (const [prior, state] of changed) {
      const outcome = state.raw.cacheOutcome;
      if (outcome !== undefined && !entry.seenCacheFights.has(outcome.runId)) {
        const fight = cacheFightPresentation(outcome);
        if (fight !== null) {
          entry.seenCacheFights.add(outcome.runId);
          if (
            prior !== undefined &&
            !baselining &&
            state.thread.archivedAt === null &&
            document.visibilityState === "visible" &&
            getClientSettings().cacheFightEnabled &&
            !registry
              .get(environmentThreadShells.hiddenThreadKeysAtom)
              .has(threadKey({ environmentId, threadId: state.thread.id }))
          ) {
            showCacheFight({ ...fight, thread: { environmentId, threadId: state.thread.id } });
          }
        }
      }
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        quiet:
          state.raw.latestRunStopRequested === true || state.raw.latestRunReactionOnly === true,
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
      });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      reconnecting: false,
      seenCacheFights: new Set(),
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, kind) => {
        const state = entry.previous.get(threadId);
        if (state) present(environmentId, state, kind);
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    let generation: number | undefined;
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        threads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (threads !== null) {
          const newSnapshot = generation !== shell.generation;
          generation = shell.generation;
          observeThreads(environmentId, entry, threads, newSnapshot);
          return;
        }
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    // The inbox stream exists only on servers that announce it.
    let stopInbox: (() => void) | null = null;
    const unsubscribeConfig = registry.subscribe(
      serverEnvironment.configValueAtom(environmentId),
      (config) => {
        const supported = config?.environment.capabilities.notifications === true;
        if (supported && stopInbox === null) {
          const gate = createNotificationAlertGate();
          stopInbox = registry.subscribe(
            serverEnvironment.notificationsLive({ environmentId, input: {} }),
            (result) => {
              const inbox = AsyncResult.getOrElse(result, () => null);
              if (!inbox) return;
              for (const item of gate.observe(
                inbox.items.filter(
                  (item) =>
                    item.source.kind !== "report" &&
                    !item.id.startsWith(OVERRIDE_NOTIFICATION_PREFIX),
                ),
                Date.now(),
                inbox.quietThrough,
              )) {
                presentChannelNotification({
                  title: item.title,
                  // What the user has to do matters more than what happened.
                  ...(item.need
                    ? { body: `Your turn: ${item.need}` }
                    : item.body
                      ? { body: item.body }
                      : {}),
                  severity: item.severity,
                  source: "alert",
                  tag: `inbox:${environmentId}:${item.id}`,
                  // The server gives both the same time, and sends the incident first.
                  inBanner: inBanner(
                    (entry, { loudAt }) =>
                      entry.environmentId === environmentId && loudAt === item.updatedAt,
                  ),
                  open: () => openInbox({ environmentId, id: item.id }),
                });
              }
            },
            { immediate: true },
          );
        } else if (!supported && stopInbox !== null) {
          stopInbox();
          stopInbox = null;
        }
      },
      { immediate: true },
    );
    entry.unsubscribe = () => {
      unsubscribeConfig();
      stopInbox?.();
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      entry.gate.clear();
    };
    return entry;
  };

  const syncEnvironments = () => {
    const {
      notificationMode,
      inAppNotificationsEnabled,
      threadGlyphAlertsEnabled,
      cacheFightEnabled,
    } = getClientSettings();
    const enabled =
      notificationMode !== "off" ||
      inAppNotificationsEnabled ||
      threadGlyphAlertsEnabled ||
      cacheFightEnabled;
    if (!cacheFightEnabled) dismissCacheFight();
    if (notificationMode === "off" && !inAppNotificationsEnabled) closeToasts(() => true);
    const environmentIds = enabled ? registry.get(environmentSummaries.environmentIdsAtom) : [];
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
  };

  const watchedChannels = new Map<string, () => void>();
  const syncChannelNotifications = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const eligible =
      notificationMode !== "off" || inAppNotificationsEnabled
        ? registry
            .get(channelsAtom)
            .filter(
              ({ channel }) =>
                channel.kind === "feed" &&
                channel.settings.unreadDot !== "muted" &&
                channel.settings.notify !== "never",
            )
        : [];
    for (const [key, stop] of watchedChannels) {
      if (eligible.some((entry) => entry.key === key)) continue;
      stop();
      watchedChannels.delete(key);
    }
    for (const { key, environmentId, channel } of eligible) {
      if (watchedChannels.has(key)) continue;
      const observe = createChannelNotificationObserver();
      const observeAnswers = createChannelAnswerObserver();
      const stop = registry.subscribe(
        channelPosts({ environmentId, input: { channelId: channel.id, limit: 10 } }),
        (result) => {
          // An old page being read again would make what came in between look new.
          if (result.waiting) return;
          const snapshot = AsyncResult.getOrElse(result, () => null);
          const current = registry.get(channelsAtom).find((entry) => entry.key === key)?.channel;
          if (!snapshot || !current) return;
          for (const post of observe(current, snapshot.posts)) {
            const severity =
              post.outcome === "fail" ? "critical" : post.outcome === "warn" ? "warning" : "info";
            presentChannelNotification({
              title: post.title,
              body: post.body,
              severity,
              source: "post",
              tag: `channel:${key}:${post.id}`,
              inBanner: inBanner((entry, { postId }) => entry.key === key && postId === post.id),
              open: () => openChannels(key, null, null, post.id),
            });
          }
          for (const { post, answer } of observeAnswers(current, snapshot.posts)) {
            presentChannelNotification({
              title: post.title,
              body: answer.body,
              severity: "info",
              source: "answer",
              tag: `channel:${key}:${post.id}:${answer.id}`,
              open: () => openChannels(key, null, null, post.id),
            });
          }
        },
        { immediate: true },
      );
      watchedChannels.set(key, stop);
    }
  };
  const stopChannelList = registry.subscribe(channelsAtom, syncChannelNotifications, {
    immediate: true,
  });
  const stopChannelSettings = subscribeClientSettings(syncChannelNotifications);

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    closeToasts((key) => !activeIds.has(parseThreadKey(key).environmentId));
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (activeIds.has(entry.environmentId)) continue;
      entry.notification.close();
      pending.delete(tag);
    }
    if (count !== pending.size) setNotificationBadge(pending.size);
  };

  // Listeners that only exist for some notification modes, rebuilt when the mode changes.
  let appliedMode: ClientSettings["notificationMode"] | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const nextMode = getClientSettings().notificationMode;
    if (nextMode === appliedMode) return;
    appliedMode = nextMode;
    stopModeListeners();
    clearPending();
    const stops: Array<() => void> = [];
    if (hasDesktopNotifications(nextMode)) {
      const unsubscribeBadgeClear = window.desktopBridge?.onNotificationBadgeClear(clearPending);
      window.addEventListener("focus", clearPending);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        window.removeEventListener("focus", clearPending);
        clearPending();
      });
    }
    if (hasNotificationSound(nextMode)) {
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
      stops.push(() => {
        document.removeEventListener("pointerdown", unlockNotificationAudio);
        document.removeEventListener("keydown", unlockNotificationAudio);
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  const onSettings = () => {
    applyMode();
    syncEnvironments();
  };
  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncEnvironments();
    },
  );
  const unsubscribeHidden = [
    registry.subscribe(environmentThreadShells.hiddenThreadKeysAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.anyEnvironmentHidingAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.threadRefsAtom, closeHiddenPending),
  ];
  const unsubscribeRoute = router.subscribe("onResolved", closeOpenedThreadToasts);
  const unsubscribeHandoff = threadHandoffStore.subscribe(closeOpenedThreadToasts);
  onSettings();

  return () => {
    unsubscribeSettings();
    unsubscribeEnvironmentIds();
    for (const unsubscribe of unsubscribeHidden) unsubscribe();
    unsubscribeRoute();
    unsubscribeHandoff();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    stopChannelSettings();
    stopChannelList();
    for (const stop of watchedChannels.values()) stop();
    stopModeListeners();
    closeToasts(() => true);
  };
}
