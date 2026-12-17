import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as RpcSession from "../rpc/session.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  SshConnectionTarget,
  TailcatConnectionTarget,
  type PreparedConnection,
} from "./model.ts";
import * as ConnectionResolver from "./resolver.ts";

const sshTarget = (connectionId: string) =>
  new SshConnectionTarget({
    environmentId: EnvironmentId.make("environment-1"),
    label: "Test environment",
    connectionId,
  });

const ENTRY: ConnectionCatalogEntry = {
  target: sshTarget("ssh-first"),
  profile: Option.none(),
  enabled: true,
  alternateRoutes: [{ target: sshTarget("ssh-second"), profile: Option.none() }],
};

const makeDriver = (connect: RpcSession.RpcSessionFactory["Service"]["connect"]) =>
  ConnectionDriver.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ConnectionResolver.ConnectionResolver)({
          prepare: (entry) =>
            entry.target._tag === "TailcatConnectionTarget"
              ? Effect.fail(
                  new ConnectionBlockedError({ reason: "unsupported", detail: "Desktop only." }),
                )
              : Effect.succeed({
                  environmentId: entry.target.environmentId,
                  label: entry.target.label,
                  httpBaseUrl: "http://127.0.0.1:1",
                  socketUrl: "ws://127.0.0.1:1/ws",
                  httpAuthorization: null,
                  target: entry.target,
                } satisfies PreparedConnection),
        }),
        Layer.mock(RpcSession.RpcSessionFactory)({ connect }),
        Layer.mock(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization)({}),
        // SSH routes have no HTTP check, so the driver never sends a request.
        FetchHttpClient.layer,
      ),
    ),
  );

describe("ConnectionDriver", () => {
  it.effect("reports preparing before each route it prepares", () =>
    Effect.gen(function* () {
      const stages = yield* Ref.make<ReadonlyArray<string>>([]);
      const driver = yield* makeDriver(() =>
        Effect.fail(
          new ConnectionTransientError({ reason: "transport", detail: "Socket closed." }),
        ),
      );

      yield* driver
        .connect(ENTRY, (progress) => Ref.update(stages, (all) => [...all, progress.stage]))
        .pipe(Effect.scoped, Effect.flip);

      expect(yield* Ref.get(stages)).toEqual([
        "preparing",
        "preparing",
        "opening",
        "preparing",
        "opening",
      ]);
    }),
  );

  it.effect("moves past a tailcat route this client cannot run", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const driver = yield* makeDriver(() =>
        Ref.update(attempts, (count) => count + 1).pipe(
          Effect.andThen(
            Effect.fail(new ConnectionTransientError({ reason: "transport", detail: "Closed." })),
          ),
        ),
      );
      const tailcatFirst: ConnectionCatalogEntry = {
        target: new TailcatConnectionTarget({
          environmentId: EnvironmentId.make("environment-1"),
          label: "Test environment",
          connectionId: "tailcat-1",
        }),
        profile: Option.none(),
        enabled: true,
        alternateRoutes: [{ target: sshTarget("ssh-second"), profile: Option.none() }],
      };

      const failure = yield* driver
        .connect(tailcatFirst, () => Effect.void)
        .pipe(Effect.scoped, Effect.flip);

      expect(yield* Ref.get(attempts)).toBe(1);
      expect(failure).toMatchObject({ reason: "transport" });
    }),
  );

  it.effect("stops at the first route that finds the client out of date", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const driver = yield* makeDriver(() =>
        Ref.update(attempts, (count) => count + 1).pipe(
          Effect.andThen(
            Effect.fail(
              new ConnectionBlockedError({ reason: "client-out-of-date", detail: "Update." }),
            ),
          ),
        ),
      );

      const failure = yield* driver
        .connect(ENTRY, () => Effect.void)
        .pipe(Effect.scoped, Effect.flip);

      expect(failure).toMatchObject({ reason: "client-out-of-date" });
      expect(yield* Ref.get(attempts)).toBe(1);
    }),
  );
});
