import { useAtomValue } from "@effect/atom-react";
import { SirenIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { channelsAtom } from "../../state/channels";
import { Alert, AlertAction, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { urgentAlertCounts, urgentHeadline } from "./channelAttention";
import { openChannels } from "./channelNavigation";

const NOTHING_DISMISSED: ReadonlyMap<string, number> = new Map();

/**
 * Keeps outstanding urgent alerts in view across the app. Dismissing hides only the headline; the
 * red Feed dot stays until each alert is acknowledged.
 */
export function UrgentAlertHeadline() {
  const entries = useAtomValue(channelsAtom);
  const counts = urgentAlertCounts(entries);
  const [dismissed, setDismissed] = useState(NOTHING_DISMISSED);
  const headline = urgentHeadline(counts, dismissed);
  if (headline.dismissed !== dismissed) setDismissed(headline.dismissed);
  if (headline.target === null) return null;
  const { urgent, target } = headline;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--workspace-topbar-height,0px)+--spacing(2))] z-50 flex justify-center px-4">
      <Alert variant="error" surface="glass" role="alert" className="pointer-events-auto max-w-md">
        <SirenIcon aria-hidden />
        <AlertTitle>
          {urgent === 1 ? "1 urgent alert needs" : `${urgent} urgent alerts need`} acknowledgment
        </AlertTitle>
        <AlertAction>
          <Button size="xs" variant="outline" onClick={() => openChannels(target)}>
            Open Feed
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss urgent alert headline"
            onClick={() => setDismissed(new Map([...dismissed, ...counts]))}
          >
            <XIcon aria-hidden />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
