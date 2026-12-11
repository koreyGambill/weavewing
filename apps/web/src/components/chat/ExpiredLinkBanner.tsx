import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link2OffIcon } from "lucide-react";
import { useState } from "react";

import {
  type LinkNeedingRenewal,
  offersLinkedEnvironmentsAtom,
  useLinksNeedingRenewal,
} from "~/state/peerLinks";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const NO_ENVIRONMENTS: ReadonlyArray<EnvironmentId> = [];

function linkRenewalTitle(links: ReadonlyArray<LinkNeedingRenewal>): string {
  const from = links[0]?.fromLabel ?? "";
  const names = links.map((link) => link.toLabel).join(", ");
  if (links.every((link) => link.refused)) return `${names} refused ${from}'s link`;
  if (links.every((link) => !link.refused)) return `${from}'s link to ${names} expired`;
  return `${from}'s links to ${names} need renewing`;
}

/**
 * A notice while the thread's environment holds a link its agents can no longer use, with the
 * way to renew it. Renewing happens in Settings, where the link's confirm and failure show.
 */
export function useExpiredLinkBanner(environmentId: EnvironmentId): ComposerBannerStackItem | null {
  const navigate = useNavigate();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const offered = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  const links = useLinksNeedingRenewal(offered ? [environmentId] : NO_ENVIRONMENTS);
  const key = links.map((link) => `${link.from}>${link.to}`).join(",");
  if (links.length === 0 || key === dismissedKey) return null;
  return {
    id: "expired-link",
    variant: "warning",
    group: "environment",
    icon: <Link2OffIcon />,
    title: linkRenewalTitle(links),
    description: "Agents here cannot reach it until it is renewed.",
    actions: (
      <Button
        size="xs"
        variant="outline"
        onClick={() => void navigate({ to: "/settings/connections" })}
      >
        Renew
      </Button>
    ),
    dismissLabel: "Dismiss expired link notice",
    onDismiss: () => setDismissedKey(key),
  };
}
