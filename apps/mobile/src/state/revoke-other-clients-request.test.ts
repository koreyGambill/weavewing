import { expect, it } from "@effect/vitest";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentSupervisor,
  type PreparedConnection,
  RelayConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/http";

import { revokeOtherClientsOnTransport } from "./revoke-other-clients-request";

it.effect.each([false, true])("sends only on the confirmed transport (replaced: %s)", (replaced) =>
  Effect.gen(function* () {
    const target = new RelayConnectionTarget({
      environmentId: EnvironmentId.make("fixture-environment"),
      label: "Fixture",
    });
    const connection: PreparedConnection = {
      environmentId: target.environmentId,
      label: target.label,
      httpBaseUrl: "https://confirmed.example.test",
      socketUrl: "wss://confirmed.example.test/ws",
      httpAuthorization: { _tag: "Bearer", token: "fixture-token" },
      target,
    };
    const confirmed = {} as RpcSession;
    const posts: string[] = [];
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        posts.push(`${request.method} ${url.origin}${url.pathname}`);
        return HttpClientResponse.fromWeb(request, Response.json({ revokedCount: 2 }));
      }),
    );
    const supervisor = {
      target,
      state: yield* SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      session: yield* SubscriptionRef.make<Option.Option<RpcSession>>(
        Option.some(replaced ? ({} as RpcSession) : confirmed),
      ),
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
        Option.some(connection),
      ),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"];
    const result = yield* revokeOtherClientsOnTransport({ transport: confirmed }).pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.exit,
    );

    expect(Exit.isSuccess(result) ? result.value : "interrupted").toBe(
      replaced ? "interrupted" : 2,
    );
    expect(Exit.isFailure(result) && Exit.hasInterrupts(result)).toBe(replaced);
    expect(posts).toEqual(
      replaced ? [] : ["POST https://confirmed.example.test/api/auth/clients/revoke-others"],
    );
  }),
);
