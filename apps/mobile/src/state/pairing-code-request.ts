import { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import type { AuthGrantScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

export const issuePairingCode = Effect.fn("mobile.issuePairingCode")(function* (input: {
  readonly transport: RpcSession;
  readonly scopes: ReadonlyArray<AuthGrantScope>;
}) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
  if (prepared === null) return yield* Effect.interrupt;

  return yield* executeConnectedEnvironmentHttpRequest({
    group: "auth",
    method: "POST",
    url: (urls) => urls.pairingCredential(),
    timeoutMs: 8_000,
    request: ({ client, headers }) =>
      Effect.gen(function* () {
        // The helper can renew authorization before dispatch. Recheck the route at the POST.
        const current = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
        const transport = Option.getOrNull(yield* SubscriptionRef.get(supervisor.session));
        const state = yield* SubscriptionRef.get(supervisor.state);
        if (state.phase !== "connected" || current !== prepared || transport !== input.transport) {
          return yield* Effect.interrupt;
        }
        return yield* client.pairingCredential({ headers, payload: { scopes: input.scopes } });
      }),
  });
});
