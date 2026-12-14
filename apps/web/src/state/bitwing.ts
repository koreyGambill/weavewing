import { WS_METHODS, type BitwingTicketDetail, type EnvironmentId } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { formatEnvironmentQueryError } from "./query";
import { serverEnvironment } from "./server";

// Unrelated configuration pushes rebuild the view. Only a change to Bitwing itself should
// rerun every mounted ticket query, each of which starts a CLI process.
const bitwingSource = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const view = get(serverEnvironment.wingTools(environmentId));
    if (view.kind !== "ready") return view.kind;
    // Which copy answers and which ledger it may open decide what a read returns; install
    // progress does not.
    const { state, version, managed, ledger } = view.status.bitwing;
    const copy = managed === "in-use" ? "managed" : "path";
    return [state, version ?? "", copy, ledger?.state ?? "", ledger?.key ?? ""].join(":");
  }).pipe(Atom.withLabel("bitwing:source")),
);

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
 * Whether this connection may use the Bitwing panel on an environment: it may read Bitwing there
 * and Bitwing is found and turned on. Each machine answers for itself.
 */
export const bitwingAvailable = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(bitwingTickets.permissionAtom(environmentId)) &&
      get(serverEnvironment.bitwingOn(environmentId)),
  ).pipe(Atom.withLabel("bitwing:available")),
);
