import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as RpcSession from "../rpc/session.ts";
import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  ConnectionBlockedError,
  BearerConnectionTarget,
  ConnectionTransientError,
  PrimaryConnectionTarget,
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

const makeDriver = (
  connect: RpcSession.RpcSessionFactory["Service"]["connect"],
  tailcatFailure: ConnectionBlockedError | ConnectionTransientError = new ConnectionBlockedError({
    reason: "unsupported",
    detail: "Desktop only.",
  }),
) =>
  ConnectionDriver.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ConnectionResolver.ConnectionResolver)({
          prepare: (entry) =>
            entry.target._tag === "TailcatConnectionTarget"
              ? Effect.fail(tailcatFailure)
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
        Layer.mock(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization)({
          checkServer: () => Effect.die("unused"),
          rememberCheckedDescriptor: () => Effect.void,
        }),
        // Checks reach only a closed local port, so every one comes back silent.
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

  const refused = (reason: ConnectionBlockedError["reason"]) =>
    new ConnectionBlockedError({ reason, detail: reason, hop: "server" });
  const unreachable = new ConnectionTransientError({
    reason: "endpoint-unavailable",
    detail: "No answer.",
  });
  it.effect.each([
    [
      "every route gave it",
      [refused("access-removed"), refused("access-removed")],
      "access-removed",
    ],
    [
      "the other route reached a different server",
      [refused("access-removed"), refused("configuration")],
      "configuration",
    ],
    [
      "the newer session is unknown there",
      [refused("access-removed"), refused("authentication")],
      "authentication",
    ],
    [
      "the newer session expired",
      [refused("access-removed"), refused("session-expired")],
      "session-expired",
    ],
    [
      "the other route is unreachable",
      [refused("access-removed"), unreachable],
      "endpoint-unavailable",
    ],
  ] as const)("reads as removed only when every route says so: %s", ([_, failures, expected]) =>
    Effect.gen(function* () {
      // Either order: which address is saved first says nothing about which token is current.
      for (const [first, second] of [failures, failures.toReversed()]) {
        const failure = yield* ConnectionDriver.connectOverRoutes(
          ENTRY,
          () => Effect.succeed<ConnectionDriver.RouteCheck>("answered"),
          (route) => Effect.fail(route.target === ENTRY.target ? first! : second!),
        ).pipe(Effect.scoped, Effect.flip);
        expect(failure.reason).toBe(expected);
      }
    }),
  );

  it.effect("still reads as removed beside a tailcat route this client cannot run", () =>
    Effect.gen(function* () {
      const tailcat = {
        target: new TailcatConnectionTarget({
          environmentId: EnvironmentId.make("environment-1"),
          label: "Test environment",
          connectionId: "tailcat-1",
        }),
        profile: Option.none(),
      };
      const ssh = { target: sshTarget("ssh-first"), profile: Option.none() };
      for (const [first, second] of [
        [tailcat, ssh],
        [ssh, tailcat],
      ] as const) {
        const failure = yield* ConnectionDriver.connectOverRoutes(
          { ...first, enabled: true, alternateRoutes: [second] },
          () => Effect.succeed<ConnectionDriver.RouteCheck>("answered"),
          (route) =>
            Effect.fail(
              refused(
                route.target._tag === "TailcatConnectionTarget" ? "unsupported" : "access-removed",
              ),
            ),
        ).pipe(Effect.scoped, Effect.flip);
        expect(failure.reason).toBe("access-removed");
      }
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

  it.live("tries a silent direct route after the tailcat relay fails", () =>
    Effect.gen(function* () {
      const opened = yield* Ref.make<ReadonlyArray<string>>([]);
      const driver = yield* makeDriver(
        (prepared) =>
          Ref.update(opened, (all) => [...all, prepared.target._tag]).pipe(
            Effect.as({ ready: Effect.void } as unknown as RpcSession.RpcSession),
          ),
        new ConnectionTransientError({ reason: "transport", detail: "Relay closed." }),
      );
      const directFirst: ConnectionCatalogEntry = {
        target: new PrimaryConnectionTarget({
          environmentId: EnvironmentId.make("environment-1"),
          label: "Test environment",
          httpBaseUrl: "http://127.0.0.1:1",
          wsBaseUrl: "ws://127.0.0.1:1",
        }),
        profile: Option.none(),
        enabled: true,
        alternateRoutes: [
          {
            target: new TailcatConnectionTarget({
              environmentId: EnvironmentId.make("environment-1"),
              label: "Test environment",
              connectionId: "tailcat-1",
            }),
            profile: Option.none(),
          },
        ],
      };

      const lease = yield* driver.connect(directFirst, () => Effect.void).pipe(Effect.scoped);

      expect(lease.prepared.target._tag).toBe("PrimaryConnectionTarget");
      expect(yield* Ref.get(opened)).toEqual(["PrimaryConnectionTarget"]);
    }),
  );

  it.live("tries every silent direct route after the tailcat relay fails", () =>
    Effect.gen(function* () {
      const opened = yield* Ref.make<ReadonlyArray<string>>([]);
      const driver = yield* makeDriver(
        (prepared) =>
          Ref.update(opened, (all) => [...all, prepared.target._tag]).pipe(
            Effect.andThen(
              prepared.target._tag === "PrimaryConnectionTarget"
                ? Effect.fail(
                    new ConnectionTransientError({ reason: "transport", detail: "Refused." }),
                  )
                : Effect.succeed({ ready: Effect.void } as unknown as RpcSession.RpcSession),
            ),
          ),
        new ConnectionTransientError({ reason: "transport", detail: "Relay closed." }),
      );
      const environmentId = EnvironmentId.make("environment-1");
      const entry: ConnectionCatalogEntry = {
        target: new PrimaryConnectionTarget({
          environmentId,
          label: "Test environment",
          httpBaseUrl: "http://127.0.0.1:1",
          wsBaseUrl: "ws://127.0.0.1:1",
        }),
        profile: Option.none(),
        enabled: true,
        alternateRoutes: [
          {
            target: new TailcatConnectionTarget({
              environmentId,
              label: "Test environment",
              connectionId: "tailcat-1",
            }),
            profile: Option.none(),
          },
          {
            target: new BearerConnectionTarget({
              environmentId,
              label: "Test environment",
              connectionId: "bearer-1",
            }),
            profile: Option.some(
              new BearerConnectionProfile({
                connectionId: "bearer-1",
                environmentId,
                label: "Test environment",
                httpBaseUrl: "http://127.0.0.1:2",
                wsBaseUrl: "ws://127.0.0.1:2",
              }),
            ),
          },
        ],
      };

      const lease = yield* driver.connect(entry, () => Effect.void).pipe(Effect.scoped);

      expect(lease.prepared.target._tag).toBe("BearerConnectionTarget");
      expect(yield* Ref.get(opened)).toEqual(["PrimaryConnectionTarget", "BearerConnectionTarget"]);
    }),
  );
});
