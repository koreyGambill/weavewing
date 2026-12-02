import { subscribeDynamic } from "@t3tools/client-runtime/rpc";
import { applyAuthAccessStreamEvent } from "@t3tools/client-runtime/state/auth";
import {
  environmentConnectionAtom,
  followStreamInEnvironment,
} from "@t3tools/client-runtime/state/runtime";
import { type AuthClientSession, type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../connection/runtime";

const NO_TRANSPORT = Atom.make(AsyncResult.initial<ReadonlyArray<AuthClientSession>>());

export function environmentClientsConnectionAtom(environmentId: EnvironmentId) {
  return environmentConnectionAtom(connectionAtomRuntime, environmentId);
}

/** The transport the client list is read on, or null while the environment is not connected. */
export function connectedTransport(
  result: Atom.Type<ReturnType<typeof environmentClientsConnectionAtom>>,
) {
  return result._tag === "Success" && result.value?.[0].phase === "connected"
    ? Option.getOrNull(result.value[1])
    : null;
}

export function useEnvironmentClientSessions(environmentId: EnvironmentId) {
  const transport = useAtomValue(
    environmentClientsConnectionAtom(environmentId),
    connectedTransport,
  );
  const atom = useMemo(() => {
    if (transport === null) return NO_TRANSPORT;
    // The access RPC checks its own transport's grant. A fresh atom per transport also
    // drops the prior snapshot or denial before the replacement route answers.
    return connectionAtomRuntime
      .atom(
        followStreamInEnvironment(
          environmentId,
          subscribeDynamic(WS_METHODS.subscribeAuthAccess, (current) =>
            current === transport ? Effect.succeed({}) : Effect.never,
          ).pipe(
            Stream.mapAccum(
              (): ReadonlyArray<AuthClientSession> => [],
              (clientSessions, event) => {
                const next = applyAuthAccessStreamEvent(
                  { clientSessions, pairingLinks: [] },
                  event,
                ).clientSessions;
                return [next, [next]];
              },
            ),
          ),
        ),
      )
      .pipe(Atom.setIdleTTL(0), Atom.withLabel("mobile-environment-client-sessions"));
  }, [environmentId, transport]);
  return { atom, transport, result: useAtomValue(atom), refresh: useAtomRefresh(atom) };
}
