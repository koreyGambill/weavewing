import type { EnvironmentId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { inboxBadgeText, inboxSignal, type InboxThreadTarget } from "./inbox.logic";
import { FeedSheet } from "../feed/FeedSheet";
import {
  feedAttention,
  feedCount,
  rememberFeedAttention,
  sumFeedAttention,
  type FeedAttention,
} from "../feed/feed.logic";
import { feedBellLabel } from "../feed/feedLabels";
import { InboxSheet } from "./InboxSheet";
import { useInboxEnvironments } from "./useInboxEnvironments";

/** What one connected computer's Feed asks for, or null until it has loaded. */
function environmentAttention(
  environment: ReturnType<typeof useInboxEnvironments>[number],
): FeedAttention | null {
  if (environment.legacy) {
    const { unread, loading } = inboxSignal([environment]);
    return loading ? null : { urgent: 0, important: 0, unread: 0, legacyUnread: unread };
  }
  return AsyncResult.isInitial(environment.channels)
    ? null
    : {
        ...feedAttention(AsyncResult.getOrElse(environment.channels, () => [])),
        legacyUnread: 0,
      };
}

/**
 * The thread list header's Feed entry: the button's label and unread badge across every
 * environment, and the sheet it opens, which the caller mounts beside the button. A computer
 * that goes offline keeps its last known counts, and both say that they are.
 */
export function useInboxHeader() {
  const environments = useInboxEnvironments();
  const selectDetail = useSelectWorkspaceDetail();
  const [screen, setScreen] = useState<"feed" | "legacy" | null>(null);
  const legacy = environments.filter((environment) => environment.legacy);
  // A computer that took this phone's access away is not merely out of reach.
  const unreachable = useWorkspaceEnvironments().filter(
    ({ isEnabled, connectionState }) =>
      isEnabled && connectionState !== "connected" && connectionState !== "access-removed",
  );
  const [remembered, setRemembered] = useState<ReadonlyMap<EnvironmentId, FeedAttention>>(
    () => new Map(),
  );
  const known = rememberFeedAttention(remembered, [
    ...environments.map((environment) => ({
      environmentId: environment.environmentId,
      attention: environmentAttention(environment),
    })),
    ...unreachable.map(({ environmentId }) => ({ environmentId, attention: null })),
  ]);
  if (known !== remembered) setRemembered(known);
  const offline = unreachable.map(({ environmentId, environmentLabel }) => ({
    environmentId,
    label: environmentLabel,
    lastKnown: known.get(environmentId) ?? null,
  }));
  const attention = sumFeedAttention(known.values());
  const close = (thread: InboxThreadTarget | null) => {
    setScreen(null);
    if (thread === null) return;
    const { messageId, ...params } = thread;
    if (messageId !== undefined)
      requestThreadMessageJump(scopedThreadKey(params.environmentId, params.threadId), messageId);
    selectDetail({ name: "Thread", params });
  };
  return {
    accessibilityLabel: feedBellLabel(
      attention,
      environments.some((environment) =>
        environment.legacy ? environment.failed : AsyncResult.isFailure(environment.channels),
      ),
      // Beside a computer that answers, one that is off and asked for nothing is no news.
      environments.length === 0
        ? offline
        : offline.filter(({ lastKnown }) => lastKnown !== null && feedCount(lastKnown) > 0),
    ),
    badge: inboxBadgeText(feedCount(attention)),
    open: () =>
      setScreen(
        legacy.length > 0 && legacy.length === environments.length && offline.length === 0
          ? "legacy"
          : "feed",
      ),
    sheet:
      screen === "feed" ? (
        <FeedSheet
          environments={environments}
          offline={offline}
          onClose={close}
          onLegacy={() => setScreen("legacy")}
        />
      ) : screen === "legacy" ? (
        <InboxSheet environments={legacy} offline={offline} onClose={close} />
      ) : null,
  };
}
