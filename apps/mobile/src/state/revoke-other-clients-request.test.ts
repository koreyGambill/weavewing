import { expect, it } from "@effect/vitest";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentSupervisor,
  type PreparedConnection,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "@weave/client-runtime/connection";
import type { RpcSession } from "@weave/client-runtime/rpc";
import { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/http";

import { revokeOtherClientsOnTransport } from "./revoke-other-clients-request";

it.effect.each([
  { name: "direct bearer connection", replaced: false, unauthorized: false },
  { name: "replaced transport", replaced: true, unauthorized: false },
  { name: "connection without a bearer token", replaced: false, unauthorized: true },
])("sends only on a confirmed bearer session: $name", ({ replaced, unauthorized }) =>
  Effect.gen(function* () {
    const target = new BearerConnectionTarget({
      environmentId: EnvironmentId.make("fixture-environment"),
      label: "Fixture",
      connectionId: "bearer:fixture-environment",
    });
    const connection: PreparedConnection = {
      environmentId: target.environmentId,
      label: target.label,
      httpBaseUrl: "https://confirmed.example.test",
      socketUrl: "wss://confirmed.example.test/ws",
      httpAuthorization: unauthorized ? null : { _tag: "Bearer", token: "fixture-token" },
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
    const shouldInterrupt = replaced || unauthorized;
    const result = yield* revokeOtherClientsOnTransport({ transport: confirmed }).pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.exit,
    );

    expect(Exit.isSuccess(result) ? result.value : "interrupted").toBe(
      shouldInterrupt ? "interrupted" : 2,
    );
    expect(Exit.isFailure(result) && Exit.hasInterrupts(result)).toBe(shouldInterrupt);
    expect(posts).toEqual(
      shouldInterrupt ? [] : ["POST https://confirmed.example.test/api/auth/clients/revoke-others"],
    );
  }),
);
