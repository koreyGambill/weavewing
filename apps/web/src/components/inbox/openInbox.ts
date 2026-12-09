import { openChannels } from "../channels/channelNavigation";

interface NotificationTarget {
  readonly environmentId: string;
  readonly id: string;
}

/** Opens the Alerts feed for a legacy notification entry point. */
export function openInbox(notification?: NotificationTarget): void {
  openChannels(null, notification?.environmentId, notification?.id);
}
