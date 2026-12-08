import { expect, it } from "@effect/vitest";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentSupervisor,
  type PreparedConnection,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "@weave/client-runtime/connection";
import type { RpcSession } from "@weave/client-runtime/rpc";
import { AuthOrchestrationReadScope, EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/http";

import { issuePairingCode } from "./pairing-code-request";

it.effect.each([false, true])("sends only on the confirmed transport (replaced: %s)", (replaced) =>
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
      httpAuthorization: { _tag: "Bearer", token: "fixture-token" },
      target,
    };
    const confirmed = {} as RpcSession;
    const posts: string[] = [];
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        posts.push(`${request.method} ${url.origin}`);
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            id: "fixture-link",
            credential: "fixture-code",
            expiresAt: "2100-01-01T00:00:00.000Z",
          }),
        );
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
        Option.some(
          replaced
            ? { ...connection, httpBaseUrl: "https://replacement.example.test" }
            : connection,
        ),
      ),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"];
    const result = yield* issuePairingCode({
      transport: confirmed,
      scopes: [AuthOrchestrationReadScope],
    }).pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.exit,
    );

    expect(Exit.isSuccess(result)).toBe(!replaced);
    expect(posts).toEqual(replaced ? [] : ["POST https://confirmed.example.test"]);
  }),
);
