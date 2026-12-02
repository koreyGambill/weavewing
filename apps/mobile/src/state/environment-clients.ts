import { subscribeDynamic } from "@t3tools/client-runtime/rpc";
import {
  applyAuthAccessStreamEvent,
  EMPTY_AUTH_ACCESS_SNAPSHOT,
} from "@t3tools/client-runtime/state/auth";
import {
  environmentConnectionAtom,
  followStreamInEnvironment,
} from "@t3tools/client-runtime/state/runtime";
import { type AuthAccessSnapshot, type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../connection/runtime";

const NO_TRANSPORT = Atom.make(AsyncResult.initial<AuthAccessSnapshot>());

export function environmentClientsConnectionAtom(environmentId: EnvironmentId) {
  return environmentConnectionAtom(connectionAtomRuntime, environmentId);
}

/** The transport the access lists are read on, or null while the environment is not connected. */
export function connectedTransport(
  result: Atom.Type<ReturnType<typeof environmentClientsConnectionAtom>>,
) {
  return result._tag === "Success" && result.value?.[0].phase === "connected"
    ? Option.getOrNull(result.value[1])
    : null;
}

/** Clients and pairing links of one environment, read on its current transport while mounted. */
export function useEnvironmentAccess(environmentId: EnvironmentId) {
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
              (): AuthAccessSnapshot => EMPTY_AUTH_ACCESS_SNAPSHOT,
              (access, event) => {
                const next = applyAuthAccessStreamEvent(access, event);
                return [next, [next]];
              },
            ),
          ),
        ),
      )
      .pipe(Atom.setIdleTTL(0), Atom.withLabel("mobile-environment-access"));
  }, [environmentId, transport]);
  return { atom, transport, result: useAtomValue(atom), refresh: useAtomRefresh(atom) };
}
