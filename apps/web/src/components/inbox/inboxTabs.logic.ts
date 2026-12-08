import type { Notification } from "@weave/contracts";
import { notificationTab } from "@weave/client-runtime/state/notifications";

import type { InboxTab } from "../../threadContextSidebarStore";

/**
 * What one Inbox tab lists, from items already sorted newest first, plus the tab bar's marks. An
 * unread critical notification in the Inbox makes it urgent. Waiting lists threads instead.
 */
export function selectInboxTab<Item extends { readonly notification: Notification }>(
  items: ReadonlyArray<Item>,
  tab: InboxTab,
  nowMs: number,
) {
  let snoozedCount = 0;
  let urgent = false;
  const shown: Item[] = [];
  for (const item of items) {
    const itemTab = notificationTab(item.notification, nowMs);
    if (itemTab === "snoozed") snoozedCount += 1;
    if (
      itemTab === "inbox" &&
      item.notification.readAt === null &&
      item.notification.severity === "critical"
    )
      urgent = true;
    if (tab !== "waiting" && itemTab === tab) shown.push(item);
  }
  return { shown, snoozedCount, urgent };
}
