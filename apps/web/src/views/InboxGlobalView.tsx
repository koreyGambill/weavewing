import { InboxView } from "../components/inbox/InboxView";
import { useWaitingOnYou } from "../components/waiting/threadList/waitingOnYou";
import { ViewCount, type ViewCountProps } from "./ViewCount";
import { useInboxSignal } from "../state/inbox";

/** The Inbox as a view that spans threads: its tabs, rows and detail, unchanged. */
export function InboxGlobalView({ actions }: { actions: HTMLDivElement | null }) {
  return (
    <section aria-label="Inbox" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <InboxView actions={actions} />
    </section>
  );
}

/**
 * Threads waiting on the user plus unread notifications, the two things the Inbox asks of them.
 * An unread critical notification turns the mark red.
 */
export function InboxUnreadCount({ mark }: ViewCountProps) {
  const { unread, severity } = useInboxSignal();
  const total = unread + useWaitingOnYou().threads.waiting.length;
  return total === 0 ? null : (
    <ViewCount mark={mark} alert={severity === "critical"}>
      {total}
    </ViewCount>
  );
}
