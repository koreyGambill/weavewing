import { useAtom, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { AuthAccessReadScope, type EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { Link2OffIcon } from "lucide-react";

import {
  type LinkNeedingRenewal,
  offersLinkedEnvironmentsAtom,
  useLinksNeedingRenewal,
} from "~/state/peerLinks";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const NO_ENVIRONMENTS: ReadonlyArray<EnvironmentId> = [];

const dismissedExpiredLinksAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<string | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`expired-link-banner:dismissed:${environmentId}`),
  ),
);

function linkRenewalTitle(links: ReadonlyArray<LinkNeedingRenewal>): string {
  const from = links[0]?.fromLabel ?? "";
  const names = links.map((link) => link.toLabel).join(", ");
  const noun = links.length === 1 ? "link" : "links";
  if (links.every((link) => link.refused)) return `${names} refused ${from}'s ${noun}`;
  if (links.every((link) => !link.refused)) return `${from}'s ${noun} to ${names} expired`;
  return `${from}'s ${noun} to ${names} need renewing`;
}

function linkRenewalDismissKey(links: ReadonlyArray<LinkNeedingRenewal>): string {
  return links
    .map((link) => `${link.from}>${link.to}:${link.refused ? "refused" : link.expiresAtMs}`)
    .join(",");
}

/**
 * A notice while the thread's environment holds a link its agents can no longer use, with the
 * way to renew it. Renewing happens in Settings, where the link's confirm and failure show.
 */
export function useExpiredLinkBanner(environmentId: EnvironmentId): ComposerBannerStackItem | null {
  const navigate = useNavigate();
  const [dismissedKey, setDismissedKey] = useAtom(dismissedExpiredLinksAtom(environmentId));
  const offered = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const links = useLinksNeedingRenewal(
    offered && canReadAccess ? [environmentId] : NO_ENVIRONMENTS,
  );
  const key = linkRenewalDismissKey(links);
  if (links.length === 0 || key === dismissedKey) return null;
  return {
    id: "expired-link",
    variant: "warning",
    group: "environment",
    icon: <Link2OffIcon />,
    title: linkRenewalTitle(links),
    description:
      links.length === 1
        ? "Agents here cannot reach it until it is renewed."
        : "Agents here cannot reach them until they are renewed.",
    actions: (
      <Button
        size="xs"
        variant="outline"
        onClick={() => void navigate({ to: "/settings/connections" })}
      >
        Renew in Settings
      </Button>
    ),
    dismissLabel: "Dismiss expired link notice",
    onDismiss: () => setDismissedKey(key),
  };
}
