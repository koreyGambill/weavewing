import { useAtomValue } from "@effect/atom-react";
import { SirenIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { channelsAtom } from "../../state/channels";
import { Alert, AlertAction, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { urgentAlertCount, urgentHeadline } from "./channelAttention";
import { openChannels } from "./channelNavigation";

/**
 * Keeps outstanding urgent alerts in view across the app. Dismissing hides only the headline; the
 * red Feed dot stays until each alert is acknowledged.
 */
export function UrgentAlertHeadline() {
  const entries = useAtomValue(channelsAtom);
  const urgent = urgentAlertCount(entries.map(({ channel }) => channel));
  const [dismissed, setDismissed] = useState<number | null>(null);
  const headline = urgentHeadline(urgent, dismissed);
  if (headline.dismissed !== dismissed) setDismissed(headline.dismissed);
  if (!headline.show) return null;
  const target = entries.find(
    ({ channel }) => channel.kind === "alerts" && (channel.unacknowledgedAlerts?.urgent ?? 0) > 0,
  );
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--workspace-topbar-height,0px)+--spacing(2))] z-50 flex justify-center px-4">
      <Alert variant="error" surface="glass" role="alert" className="pointer-events-auto max-w-md">
        <SirenIcon aria-hidden />
        <AlertTitle>
          {urgent === 1 ? "1 urgent alert needs" : `${urgent} urgent alerts need`} acknowledgment
        </AlertTitle>
        <AlertAction>
          <Button
            size="xs"
            variant="outline"
            onClick={() => openChannels(null, target?.environmentId ?? null)}
          >
            Open Feed
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss urgent alert headline"
            onClick={() => setDismissed(urgent)}
          >
            <XIcon aria-hidden />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
