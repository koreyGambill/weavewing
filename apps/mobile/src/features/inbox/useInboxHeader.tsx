import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { inboxBadgeText, inboxSignal, type InboxThreadTarget } from "./inbox.logic";
import { FeedSheet, feedEntries } from "../feed/FeedSheet";
import { feedAttention } from "../feed/feed.logic";
import { feedBellLabel } from "../feed/feedLabels";
import { InboxSheet } from "./InboxSheet";
import { useInboxEnvironments } from "./useInboxEnvironments";

/**
 * The thread list header's Feed entry: the button's label and unread badge across every
 * connected environment, and the sheet it opens, which the caller mounts beside the button.
 */
export function useInboxHeader() {
  const environments = useInboxEnvironments();
  const selectDetail = useSelectWorkspaceDetail();
  const [screen, setScreen] = useState<"feed" | "legacy" | null>(null);
  const legacy = environments.filter((environment) => environment.legacy);
  const attention = feedAttention(feedEntries(environments).map(({ channel }) => channel));
  const legacyUnread = inboxSignal(legacy).unread;
  const count = (attention.urgent + attention.important || attention.unread) + legacyUnread;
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
      legacyUnread,
      environments.some((environment) =>
        environment.legacy ? environment.failed : AsyncResult.isFailure(environment.channels),
      ),
    ),
    badge: inboxBadgeText(count),
    open: () =>
      setScreen(legacy.length > 0 && legacy.length === environments.length ? "legacy" : "feed"),
    sheet:
      screen === "feed" ? (
        <FeedSheet
          environments={environments}
          onClose={close}
          onLegacy={() => setScreen("legacy")}
        />
      ) : screen === "legacy" ? (
        <InboxSheet environments={legacy} onClose={close} />
      ) : null,
  };
}
