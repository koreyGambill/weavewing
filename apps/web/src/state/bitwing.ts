import { WS_METHODS, type BitwingTicketDetail, type EnvironmentId } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { isBitwingOn } from "@weave/client-runtime/state/server";

import { connectionAtomRuntime } from "../connection/runtime";
import { formatEnvironmentQueryError } from "./query";
import { serverEnvironment } from "./server";

// Which copy answers and which ledger it may open decide what a read returns, so they name the
// source while Bitwing is usable. Install progress and unrelated configuration pushes do not.
const bitwingActiveSource = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const view = get(serverEnvironment.wingTools(environmentId));
    if (view.kind !== "ready" || !isBitwingOn(view)) return null;
    const { version, managed, ledger } = view.status.bitwing;
    const copy = managed === "in-use" ? "managed" : "path";
    return [version ?? "", copy, ledger?.key ?? ""].join(":");
  }).pipe(Atom.withLabel("bitwing:active-source")),
);

/**
 * Advances when Bitwing becomes usable or another copy or ledger answers, and holds while it is
 * not usable: the panel closes then, so a refresh would only send reads that fail.
 */
const bitwingSource = Atom.family((environmentId: EnvironmentId) => {
  let lastActive: string | null = null;
  let generation = 0;
  return Atom.make((get) => {
    const active = get(bitwingActiveSource(environmentId));
    if (active !== null && active !== lastActive) generation++;
    lastActive = active;
    return generation;
  }).pipe(Atom.withLabel("bitwing:source"));
});

const queryOptions = {
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    bitwingSource(environmentId),
};

export const bitwingTickets = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "bitwing:tickets",
  tag: WS_METHODS.bitwingTickets,
  ...queryOptions,
});

export const bitwingTicket = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "bitwing:ticket",
  tag: WS_METHODS.bitwingTicket,
  ...queryOptions,
});

export const bitwingGroups = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "bitwing:groups",
  tag: WS_METHODS.bitwingGroups,
  ...queryOptions,
});

export interface BitwingThreadTicket {
  readonly ticket: BitwingTicketDetail | null;
  readonly pending: boolean;
  readonly error: string | null;
}

const NO_THREAD_TICKETS = Atom.make<ReadonlyArray<BitwingThreadTicket>>([]).pipe(
  Atom.withLabel("bitwing:thread-tickets:none"),
);

const threadTicketsFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((keys: string) =>
    Atom.make((get): ReadonlyArray<BitwingThreadTicket> =>
      keys.split(" ").map((key) => {
        const result = get(bitwingTicket({ environmentId, input: { key } }));
        return {
          ticket: AsyncResult.getOrElse(result, () => null),
          pending: result.waiting || result._tag === "Initial",
          error: result._tag === "Failure" ? formatEnvironmentQueryError(result.cause) : null,
        };
      }),
    ).pipe(Atom.withLabel("bitwing:thread-tickets")),
  ),
);

/** Each ticket a thread links, read one by one so a missing ticket does not hide the rest. */
export function bitwingThreadTickets(
  target: { readonly environmentId: EnvironmentId; readonly keys: ReadonlyArray<string> } | null,
) {
  return target === null || target.keys.length === 0
    ? NO_THREAD_TICKETS
    : threadTicketsFamily(target.environmentId)(target.keys.join(" "));
}

/**
 * Whether this connection may use Work's Bitwing tab on an environment: it may read Bitwing there
 * and Bitwing is on, or the panel can offer a retry after a failed status check.
 */
export const bitwingAvailable = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(bitwingTickets.permissionAtom(environmentId)) &&
      (get(serverEnvironment.bitwingOn(environmentId)) ||
        (get(serverEnvironment.wingTools(environmentId)).kind === "unreachable" &&
          get(serverEnvironment.refreshWingTools.permissionAtom(environmentId)))),
  ).pipe(Atom.withLabel("bitwing:available")),
);
