import { EnvironmentSupervisor } from "@weave/client-runtime/connection";
import type { RpcSession } from "@weave/client-runtime/rpc";
import { executeAuthenticatedEnvironmentHttpRequest } from "@weave/client-runtime/state/environmentHttpAuth";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

/**
 * Signs out every other client on a bearer connection, only while `transport` is still the
 * connected route. Interrupts without sending once the route is replaced.
 */
export const revokeOtherClientsOnTransport = Effect.fn("mobile.revokeOtherClientsOnTransport")(
  function* (input: { readonly transport: RpcSession }) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const preparedOnTransport = Effect.gen(function* () {
      const state = yield* SubscriptionRef.get(supervisor.state);
      const session = Option.getOrNull(yield* SubscriptionRef.get(supervisor.session));
      if (state.phase !== "connected" || session !== input.transport) return null;
      return Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
    });
    const prepared = yield* preparedOnTransport;
    // The server preserves only the HTTP caller's session, so sign out only with a bearer token.
    if (!prepared?.httpAuthorization) return yield* Effect.interrupt;

    const result = yield* executeAuthenticatedEnvironmentHttpRequest({
      prepared,
      group: "auth",
      method: "POST",
      url: (urls) => urls.revokeOtherClients(),
      timeoutMs: 8_000,
      request: Effect.fn("mobile.dispatchRevokeOtherClients")(function* ({ client, headers }) {
        if ((yield* preparedOnTransport) !== prepared) return yield* Effect.interrupt;
        return yield* client.revokeOtherClients({ headers });
      }),
    });
    return result.revokedCount;
  },
);
