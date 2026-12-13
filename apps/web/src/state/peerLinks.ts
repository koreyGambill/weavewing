import { useAtomValue } from "@effect/atom-react";
import {
  linkableMachines,
  linkedEnvironmentNames,
  offersLinkedEnvironments,
} from "@weave/client-runtime/link-request";
import { minuteTickMs } from "@weave/client-runtime/clock";
import {
  createPeerLinkEnvironmentAtoms,
  peerLinksNeedingRenewal,
} from "@weave/client-runtime/state/peerLinks";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";

import { desktopSameHostEnvironmentIds } from "../connection/desktopLocal";
import { useDesktopLocalBootstraps } from "../connection/useDesktopLocalBootstraps";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useNowMinute } from "../hooks/useNowMinute";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { useEnvironmentIdentities, useEnvironments } from "./environments";
import { environmentPresentations } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { orchestrationEnvironment } from "./orchestration";
import { useEnvironmentsWithScope } from "./session";

export const peerLinkEnvironment = createPeerLinkEnvironmentAtoms(connectionAtomRuntime);

/** Whether `environmentId` offers links, so its threads may name another machine. */
export const offersLinkedEnvironmentsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    offersLinkedEnvironments(get(environmentPresentations.serverConfigsAtom).get(environmentId)),
  ).pipe(Atom.withLabel(`peer-links:offered:${environmentId}`)),
);

export const cannotHandoffThreadAtom = Atom.make(false);

export const canHandoffThreadAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(offersLinkedEnvironmentsAtom(environmentId)) &&
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .threadHandoff === true &&
      get(
        orchestrationEnvironment.v2.dispatchCommand.permissionAtom(environmentId, {
          type: "thread.transfer",
        }),
      ),
  ),
);

export function readCanHandoffThread(environmentId: EnvironmentId) {
  return appAtomRegistry.get(canHandoffThreadAtom(environmentId));
}

export const handoffThreadDialogAtom = Atom.make<ScopedThreadRef | null>(null).pipe(Atom.keepAlive);

export function openThreadHandoff(thread: ScopedThreadRef) {
  appAtomRegistry.set(handoffThreadDialogAtom, thread);
}

const offersNoLinksAtom = Atom.make(false).pipe(Atom.withLabel("peer-links:offered:none"));

/**
 * The machines `environmentId` links to, by name, while it offers links, and none otherwise.
 * Its agents can read threads there. Listing asks each linked machine whether it answers, so
 * every caller shares one briefly cached list.
 */
export function useLinkedEnvironments(
  environmentId: EnvironmentId | null,
): ReadonlyMap<EnvironmentId, string> {
  const offered = useAtomValue(
    environmentId === null ? offersNoLinksAtom : offersLinkedEnvironmentsAtom(environmentId),
  );
  const identities = useEnvironmentIdentities();
  const links = useEnvironmentQuery(
    offered && environmentId !== null
      ? peerLinkEnvironment.list({ environmentId, input: {} })
      : null,
  );
  return linkedEnvironmentNames({
    links: offered ? (links.data?.links ?? []) : [],
    environments: identities,
  });
}

export function usePeerLinkHosts() {
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      offersLinkedEnvironments(environment.serverConfig),
  );
  const readable = useEnvironmentsWithScope(supported, AuthAccessReadScope);
  return supported.filter((environment) => readable.has(environment.environmentId));
}

/**
 * The user's other machines, for picking one to link `environmentId` to. Reads
 * that environment's links only while `enabled`, since listing them asks every
 * linked machine whether it answers.
 */
export function useLinkableMachines(environmentId: EnvironmentId, enabled: boolean) {
  const { environments } = useEnvironments();
  const desktopBootstraps = useDesktopLocalBootstraps();
  const links = useEnvironmentQuery(
    enabled ? peerLinkEnvironment.list({ environmentId, input: {} }) : null,
  );
  return linkableMachines({
    environments,
    threadEnvironmentId: environmentId,
    links: links.data?.links ?? [],
    sameHost: desktopSameHostEnvironmentIds(environments, desktopBootstraps),
  });
}

const peerLinkListsAtom = environmentAtomList("peer-links:renewal", (environmentId) =>
  peerLinkEnvironment.list({ environmentId, input: {} }),
);

export interface LinkNeedingRenewal {
  readonly from: EnvironmentId;
  readonly fromLabel: string;
  readonly to: EnvironmentId;
  readonly toLabel: string;
  readonly refused: boolean;
  readonly expiresAtMs: number;
  /** The ends this app lacks full access to; renewing needs it on both, so empty means here. */
  readonly lacksFullAccessTo: ReadonlyArray<string>;
}

/**
 * The links from `environmentIds` that agents can no longer use until a person renews them,
 * named as this client names their ends. Pass only environments that offer links.
 */
export function useLinksNeedingRenewal(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<LinkNeedingRenewal> {
  const results = useAtomValue(peerLinkListsAtom(environmentIdsKey(environmentIds)));
  const identities = useEnvironmentIdentities();
  const manageable = useEnvironmentsWithScope(identities, AuthAccessWriteScope);
  const now = DateTime.makeUnsafe(minuteTickMs(useNowMinute()));
  const nameOf = (environmentId: EnvironmentId, fallback: string) =>
    identities.find((identity) => identity.environmentId === environmentId)?.label ?? fallback;
  return environmentIds.flatMap((from, index) => {
    const links = AsyncResult.getOrElse(results[index]!, () => null)?.links ?? [];
    return peerLinksNeedingRenewal(links, now).map((link) => {
      const fromLabel = nameOf(from, from);
      const toLabel = nameOf(link.environmentId, link.label);
      return {
        from,
        fromLabel,
        to: link.environmentId,
        toLabel,
        refused: link.status === "unauthorized",
        expiresAtMs: DateTime.toEpochMillis(link.expiresAt),
        lacksFullAccessTo: [
          ...(manageable.has(from) ? [] : [fromLabel]),
          ...(manageable.has(link.environmentId) ? [] : [toLabel]),
        ],
      };
    });
  });
}
