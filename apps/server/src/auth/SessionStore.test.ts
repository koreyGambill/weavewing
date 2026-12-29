import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as SessionStore from "./SessionStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "./utils.ts";
import * as PayloadSigner from "./PayloadSigner.ts";

const layerServerConfig = (overrides?: Partial<ServerConfig.ServerConfig["Service"]>) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        ...overrides,
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-auth-session-test-" })),
  );

const layerServerEnvironment = (environmentId: EnvironmentId) =>
  Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(environmentId),
  });

const layerSessionStore = (
  overrides?: Partial<ServerConfig.ServerConfig["Service"]>,
  environmentId = EnvironmentId.make("test-environment"),
) =>
  SessionStore.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(layerServerEnvironment(environmentId)),
    Layer.provide(layerServerConfig(overrides)),
  );

const layerSessionStoreWithSecrets = Layer.mergeAll(
  SessionStore.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(layerServerEnvironment(EnvironmentId.make("test-environment"))),
    Layer.provide(layerServerConfig()),
  ),
  TestClock.layer(),
);

const signWithServerKey = Effect.fn("signWithServerKey")(function* (payload: string) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const signer = yield* PayloadSigner.fromSecret(
    yield* secrets.getOrCreateRandom("server-signing-key", 32),
  );
  return yield* signer.sign(payload);
});

const shortCookie = (sessionId: string) =>
  signWithServerKey(`browser-session:v1:${sessionId}`).pipe(
    Effect.map((signature) => `b1.${sessionId}.${signature}`),
  );

const relaySessionInput = {
  subject: "managed-relay-bootstrap",
  method: "dpop-access-token",
  proofKeyThumbprint: "relay-proof-key",
  ttl: Duration.hours(1),
  client: { label: "Relay desktop", deviceType: "desktop" },
} as const;

const extendingSessionInput = {
  subject: "paired-device",
  method: "bearer-access-token",
  extendsOnUse: true,
} as const;

const storedExpiry = (sessionId: SessionStore.IssuedSession["sessionId"]) =>
  AuthSessions.AuthSessionRepository.pipe(
    Effect.flatMap((repository) => repository.getById({ sessionId })),
    Effect.map((row) => Option.getOrThrow(row).expiresAt.epochMilliseconds),
  );

const makeDiskSessionStoreLayer = Effect.fn("makeDiskSessionStoreLayer")(function* (
  baseDir: string,
  token?: string,
) {
  const devUrl = new URL("http://127.0.0.1:5173");
  const paths = yield* ServerConfig.deriveServerPaths(baseDir, devUrl, {
    baseDirIsExplicit: true,
  });
  yield* ServerConfig.ensureServerDirectories(paths);
  const layerPersistence = SqlitePersistence.layerFromPath(paths.dbPath);
  return SessionStore.layer.pipe(
    Layer.provide(layerPersistence),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(layerServerEnvironment(EnvironmentId.make(baseDir))),
    Layer.provide(
      layerServerConfig({
        ...paths,
        baseDir,
        mode: "web",
        devUrl,
        ...(token === undefined ? {} : { devAuthToken: Redacted.make(token) }),
      }),
    ),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("SessionStore.layer", (it) => {
  it.effect("refuses connections past a session's limit and the server's until one closes", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const connect = (sessionId: SessionStore.IssuedSession["sessionId"]) =>
        sessions.markConnected(sessionId).pipe(
          Effect.as("connected"),
          Effect.catchTags({
            SessionConnectionLimitError: (error) => Effect.succeed(error.limit),
          }),
        );
      const fill = Effect.fn("fill")(function* () {
        const session = yield* sessions.issue({ subject: "browser" });
        for (let i = 0; i < SessionStore.MAX_CONNECTIONS_PER_SESSION; i++) {
          expect(yield* connect(session.sessionId)).toBe("connected");
        }
        return session.sessionId;
      });

      const full = yield* fill();
      expect(yield* connect(full)).toBe("session");
      yield* sessions.markDisconnected(full);
      expect(yield* connect(full)).toBe("connected");

      const sessionsToFill =
        SessionStore.MAX_CONNECTIONS / SessionStore.MAX_CONNECTIONS_PER_SESSION - 1;
      for (let i = 0; i < sessionsToFill; i++) yield* fill();
      const phone = yield* sessions.issue({ subject: "phone" });
      expect(yield* connect(phone.sessionId)).toBe("server");
      yield* sessions.markDisconnected(full);
      expect(yield* connect(phone.sessionId)).toBe("connected");
    }).pipe(Effect.provide(layerSessionStore())),
  );

  it.effect.each(["revoke", "revokeAllExcept", "replace"] as const)(
    "invalidates every connection for a session on %s and leaves other sessions active",
    (operation) =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const owner = yield* sessions.issue({ subject: "owner" });
        const client = yield* sessions.issue(relaySessionInput);
        const ownerInvalidated = yield* Deferred.make<void>();
        yield* sessions
          .awaitInvalidation(owner.sessionId)
          .pipe(
            Effect.andThen(Deferred.succeed(ownerInvalidated, undefined)),
            Effect.forkScoped({ startImmediately: true }),
          );
        const first = yield* sessions
          .awaitInvalidation(client.sessionId, relaySessionInput.proofKeyThumbprint)
          .pipe(Effect.forkScoped({ startImmediately: true }));
        const second = yield* sessions
          .awaitInvalidation(client.sessionId, relaySessionInput.proofKeyThumbprint)
          .pipe(Effect.forkScoped({ startImmediately: true }));
        if (operation === "revoke") yield* sessions.revoke(client.sessionId);
        else if (operation === "revokeAllExcept") yield* sessions.revokeAllExcept(owner.sessionId);
        else yield* sessions.issue({ ...relaySessionInput, replaceSessionId: client.sessionId });
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect(yield* Deferred.isDone(ownerInvalidated)).toBe(false);
        yield* sessions.awaitInvalidation(client.sessionId);
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("ends them too when all other sessions are revoked, and not the caller's", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const repository = yield* AuthSessions.AuthSessionRepository;
      const owner = yield* sessions.issue({ subject: "owner" });
      const client = yield* sessions.issue({ subject: "client" });
      const wait = (sessionId: SessionStore.IssuedSession["sessionId"]) =>
        sessions.awaitInvalidation(sessionId).pipe(Effect.forkScoped({ startImmediately: true }));
      const own = yield* wait(owner.sessionId);
      const open = yield* wait(client.sessionId);
      yield* repository.revoke({ sessionId: client.sessionId, revokedAt: yield* DateTime.now });
      expect(yield* sessions.revokeAllExcept(owner.sessionId)).toBe(0);
      yield* Fiber.join(open);
      expect(own.pollUnsafe()).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(layerSessionStore())),
  );

  it.effect("ends the open connections of a session that another process revoked before", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const repository = yield* AuthSessions.AuthSessionRepository;
      const client = yield* sessions.issue({ subject: "client" });
      const open = yield* sessions
        .awaitInvalidation(client.sessionId)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* repository.revoke({
        sessionId: client.sessionId,
        revokedAt: yield* DateTime.now,
      });
      expect(yield* sessions.revoke(client.sessionId)).toBe(false);
      yield* Fiber.join(open);
    }).pipe(Effect.scoped, Effect.provide(layerSessionStore())),
  );

  it.effect("moves an extending session's expiry out on use, past its issued lifetime", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue(extendingSessionInput);
      const issuedExpiry = issued.expiresAt.epochMilliseconds;

      yield* TestClock.adjust(Duration.days(2));
      const used = yield* sessions.verify(issued.token);
      expect(used.expiresAt?.epochMilliseconds).toBe(issuedExpiry + Duration.toMillis("2 days"));
      expect(yield* storedExpiry(issued.sessionId)).toBe(
        issuedExpiry + Duration.toMillis("2 days"),
      );

      // Past the signed expiry, the session still verifies because it was used.
      yield* TestClock.adjust(Duration.days(29));
      const later = yield* sessions.verify(issued.token);
      expect(later.sessionId).toBe(issued.sessionId);
      expect((yield* sessions.listActive()).map((session) => session.sessionId)).toEqual([
        issued.sessionId,
      ]);
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("changes only a live Post-to-feeds session's feeds, never an expired one", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const feeds = yield* sessions.issue({
        subject: "mcp-client:feeds",
        method: "bearer-access-token",
        scopes: ["channels:post"],
        feedChannels: ["shared-work"],
        ttl: Duration.days(1),
      });
      const other = yield* sessions.issue({
        subject: "mcp-client:auto",
        method: "bearer-access-token",
      });
      expect(yield* sessions.setFeedChannels(feeds.sessionId, ["releases"])).toBe(true);
      expect((yield* sessions.verify(feeds.token)).feedChannels).toEqual(["releases"]);
      expect(yield* sessions.setFeedChannels(other.sessionId, ["releases"])).toBe(false);

      yield* TestClock.adjust(Duration.days(2));
      expect(yield* sessions.setFeedChannels(feeds.sessionId, ["shared-work"])).toBe(false);
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("writes an extension at most once per step of use", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue(extendingSessionInput);
      const issuedExpiry = issued.expiresAt.epochMilliseconds;

      // Within the first day nothing is written.
      yield* TestClock.adjust(Duration.hours(23));
      yield* sessions.verify(issued.token);
      expect(yield* storedExpiry(issued.sessionId)).toBe(issuedExpiry);

      yield* TestClock.adjust(Duration.hours(2));
      yield* sessions.verify(issued.token);
      const extended = issuedExpiry + Duration.toMillis("25 hours");
      expect(yield* storedExpiry(issued.sessionId)).toBe(extended);

      yield* TestClock.adjust(Duration.hours(12));
      expect((yield* sessions.verify(issued.token)).expiresAt?.epochMilliseconds).toBe(extended);
      expect(yield* storedExpiry(issued.sessionId)).toBe(extended);
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("extends only once the expiry would move by more than one step", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue(extendingSessionInput);
      const issuedExpiry = issued.expiresAt.epochMilliseconds;

      yield* TestClock.adjust(Duration.days(1));
      yield* sessions.verify(issued.token);
      expect(yield* storedExpiry(issued.sessionId)).toBe(issuedExpiry);

      yield* TestClock.adjust(Duration.millis(1));
      yield* sessions.verify(issued.token);
      expect(yield* storedExpiry(issued.sessionId)).toBe(
        issuedExpiry + Duration.toMillis("1 day") + 1,
      );
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("expires an extended session after a full lifetime without use", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue(extendingSessionInput);

      yield* TestClock.adjust(Duration.days(2));
      yield* sessions.verify(issued.token);
      yield* TestClock.adjust(Duration.days(30));
      const refused = yield* sessions.verify(issued.token).pipe(Effect.flip);
      expect(refused._tag).toBe("SessionTokenExpiredError");
      expect(yield* storedExpiry(issued.sessionId)).toBe(
        issued.expiresAt.epochMilliseconds + Duration.toMillis("2 days"),
      );
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("publishes one client update for a use that extends and records last use", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue(extendingSessionInput);
      const changes = yield* Queue.unbounded<SessionStore.SessionCredentialChange>();
      yield* sessions.streamChanges.pipe(
        Stream.runForEach((change) => Queue.offer(changes, change)),
        Effect.forkScoped({ startImmediately: true }),
      );

      yield* TestClock.adjust(Duration.days(2));
      const used = yield* sessions.verify(issued.token);
      const upserted = yield* Queue.take(changes);
      expect(upserted.type === "clientUpserted" && upserted.clientSession).toMatchObject({
        expiresAt: used.expiresAt,
        lastConnectedAt: yield* DateTime.now,
      });

      yield* sessions.revoke(issued.sessionId);
      expect((yield* Queue.take(changes)).type).toBe("clientRemoved");
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("expires an idle extending session at its lifetime and never extends it after", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue(extendingSessionInput);

      yield* TestClock.adjust(Duration.days(30));
      const refused = yield* sessions.verify(issued.token).pipe(Effect.flip);
      expect(refused._tag).toBe("SessionTokenExpiredError");
      expect(yield* storedExpiry(issued.sessionId)).toBe(issued.expiresAt.epochMilliseconds);
      expect(yield* sessions.listActive()).toEqual([]);
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("refuses a revoked extending session without extending it", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const repository = yield* AuthSessions.AuthSessionRepository;
      const issued = yield* sessions.issue(extendingSessionInput);
      yield* TestClock.adjust(Duration.days(2));
      yield* sessions.revoke(issued.sessionId);

      const refused = yield* sessions.verify(issued.token).pipe(Effect.flip);
      expect(refused._tag).toBe("SessionTokenRevokedError");
      expect(yield* storedExpiry(issued.sessionId)).toBe(issued.expiresAt.epochMilliseconds);

      // A revoke that lands after verify read the row still wins over its extension.
      const raced = yield* sessions.issue(extendingSessionInput);
      yield* TestClock.adjust(Duration.days(2));
      const now = yield* DateTime.now;
      yield* sessions.revoke(raced.sessionId);
      const extended = yield* repository.extendExpiry({
        sessionId: raced.sessionId,
        expiresAt: DateTime.add(now, { days: 30 }),
        observedAt: now,
        onlyIfExpiresBefore: DateTime.add(now, { days: 29 }),
      });
      expect(extended).toBe(false);
      expect(yield* storedExpiry(raced.sessionId)).toBe(raced.expiresAt.epochMilliseconds);
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("keeps a fixed-lifetime session's expiry however often it is used", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue({ subject: "cli", method: "bearer-access-token" });

      yield* TestClock.adjust(Duration.days(2));
      expect((yield* sessions.verify(issued.token)).expiresAt).toEqual(issued.expiresAt);
      expect(yield* storedExpiry(issued.sessionId)).toBe(issued.expiresAt.epochMilliseconds);
      yield* TestClock.adjust(Duration.days(28));
      const refused = yield* sessions.verify(issued.token).pipe(Effect.flip);
      expect(refused._tag).toBe("SessionTokenExpiredError");
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("keeps a socket open while uses extend its session", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue({ ...extendingSessionInput, ttl: Duration.days(3) });
      yield* sessions.markConnected(issued.sessionId);
      const invalidated = yield* Deferred.make<void>();
      const watcher = yield* sessions
        .awaitInvalidation(issued.sessionId)
        .pipe(
          Effect.andThen(Deferred.succeed(invalidated, undefined)),
          Effect.forkScoped({ startImmediately: true }),
        );

      yield* TestClock.adjust(Duration.days(2));
      yield* sessions.verify(issued.token);
      yield* TestClock.adjust(Duration.days(2));
      expect(yield* Deferred.isDone(invalidated)).toBe(false);
      yield* TestClock.adjust(Duration.days(1));
      yield* Fiber.join(watcher);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("expires a connected session at its credential deadline", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const client = yield* sessions.issue(relaySessionInput);
      yield* sessions.markConnected(client.sessionId);
      const invalidated = yield* Deferred.make<void>();
      const watcher = yield* sessions
        .awaitInvalidation(client.sessionId, relaySessionInput.proofKeyThumbprint)
        .pipe(
          Effect.andThen(Deferred.succeed(invalidated, undefined)),
          Effect.forkScoped({ startImmediately: true }),
        );
      yield* TestClock.adjust(Duration.minutes(59));
      expect(yield* Deferred.isDone(invalidated)).toBe(false);
      yield* TestClock.adjust(Duration.minutes(1));
      yield* Fiber.join(watcher);
      yield* sessions.awaitInvalidation(client.sessionId);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect.each([
    { name: "a renewal for the same key", renewal: {}, closesAtMinute: 119 },
    {
      name: "a renewal for another key",
      renewal: { proofKeyThumbprint: "other-proof-key" },
      closesAtMinute: 60,
    },
    {
      name: "a renewal with fewer scopes",
      renewal: { scopes: ["orchestration:read"] as const },
      closesAtMinute: 60,
    },
    {
      name: "a renewal, until the original is revoked",
      renewal: {},
      closesAtMinute: 90,
      revoke: "original",
    },
    {
      name: "a renewal, until the renewal is revoked",
      renewal: {},
      closesAtMinute: 90,
      revoke: "renewal",
    },
  ] as const)("closes a DPoP socket at minute $closesAtMinute after $name", (testCase) =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const client = yield* sessions.issue(relaySessionInput);
      const invalidated = yield* Deferred.make<void>();
      const watcher = yield* sessions
        .awaitInvalidation(client.sessionId, relaySessionInput.proofKeyThumbprint)
        .pipe(
          Effect.andThen(Deferred.succeed(invalidated, undefined)),
          Effect.forkScoped({ startImmediately: true }),
        );
      yield* TestClock.adjust(Duration.minutes(59));
      const renewal = yield* sessions.issue({ ...relaySessionInput, ...testCase.renewal });
      yield* TestClock.adjust(Duration.millis((testCase.closesAtMinute - 59) * 60_000 - 1));
      expect(yield* Deferred.isDone(invalidated)).toBe(false);
      yield* TestClock.adjust(Duration.millis(1));
      if ("revoke" in testCase) {
        yield* sessions.revoke(
          testCase.revoke === "original" ? client.sessionId : renewal.sessionId,
        );
      }
      yield* Fiber.join(watcher);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("closes a DPoP socket when an earlier renewal in its chain is revoked", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const client = yield* sessions.issue(relaySessionInput);
      const invalidated = yield* Deferred.make<void>();
      const watcher = yield* sessions
        .awaitInvalidation(client.sessionId, relaySessionInput.proofKeyThumbprint)
        .pipe(
          Effect.andThen(Deferred.succeed(invalidated, undefined)),
          Effect.forkScoped({ startImmediately: true }),
        );
      yield* TestClock.adjust(Duration.minutes(59));
      const first = yield* sessions.issue(relaySessionInput);
      yield* TestClock.adjust(Duration.minutes(59));
      yield* sessions.issue(relaySessionInput);
      // Past the first renewal's expiry, so the socket now follows the second.
      yield* TestClock.adjust(Duration.minutes(2));
      expect(yield* Deferred.isDone(invalidated)).toBe(false);
      yield* sessions.revoke(first.sessionId);
      yield* Fiber.join(watcher);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("keeps a renewed DPoP socket when another socket on its expired session closes", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const client = yield* sessions.issue(relaySessionInput);
      yield* sessions.markConnected(client.sessionId);
      const invalidated = yield* Deferred.make<void>();
      const watcher = yield* sessions
        .awaitInvalidation(client.sessionId, relaySessionInput.proofKeyThumbprint)
        .pipe(
          Effect.andThen(Deferred.succeed(invalidated, undefined)),
          Effect.forkScoped({ startImmediately: true }),
        );
      yield* TestClock.adjust(Duration.minutes(59));
      yield* sessions.issue(relaySessionInput);
      yield* TestClock.adjust(Duration.minutes(2));
      // An expired session that loses its last socket is reported as removed, not revoked.
      yield* sessions.markDisconnected(client.sessionId);
      yield* TestClock.adjust(Duration.millis(58 * 60_000 - 1));
      expect(yield* Deferred.isDone(invalidated)).toBe(false);
      yield* TestClock.adjust(Duration.millis(1));
      yield* Fiber.join(watcher);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("keys remote cookies by environment identity instead of state directory", () =>
    Effect.gen(function* () {
      const cookieName = (stateDir: string, environmentId: EnvironmentId) =>
        Effect.gen(function* () {
          const sessions = yield* SessionStore.SessionStore;
          return sessions.cookieName;
        }).pipe(
          Effect.provide(
            layerSessionStore({ mode: "web", host: "192.168.1.50", stateDir }, environmentId),
          ),
        );

      const original = yield* cookieName("/srv/weave-one", EnvironmentId.make("environment-one"));
      const moved = yield* cookieName("/srv/weave-moved", EnvironmentId.make("environment-one"));
      const other = yield* cookieName("/srv/weave-one", EnvironmentId.make("environment-two"));

      expect(moved).toBe(original);
      expect(other).not.toBe(original);
    }),
  );

  it.effect("keeps reusable dev auth local across disk-backed stores and restarts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const token = "reusable-dev-auth-token-that-is-long-enough";
      const baseA = yield* fs.makeTempDirectoryScoped({ prefix: "weave-dev-auth-a-" });
      const baseB = yield* fs.makeTempDirectoryScoped({ prefix: "weave-dev-auth-b-" });
      const layerA = yield* makeDiskSessionStoreLayer(baseA, token);
      const fromA = yield* Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const dev = yield* sessions.verify(token);
        const local = yield* sessions.issue({ subject: "environment-a" });
        const ticket = yield* sessions.issueWebSocketToken(local.sessionId);
        yield* sessions.revoke(dev.sessionId);
        return { dev, local, ticket };
      }).pipe(Effect.provide(layerA), Effect.scoped);

      const layerB = yield* makeDiskSessionStoreLayer(baseB, token);
      yield* Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const dev = yield* sessions.verify(token);
        expect(dev.sessionId).toBe(fromA.dev.sessionId);
        expect((yield* Effect.flip(sessions.verify(fromA.local.token)))._tag).toBe(
          "InvalidSessionTokenSignatureError",
        );
        expect((yield* Effect.flip(sessions.verifyWebSocketToken(fromA.ticket.token)))._tag).toBe(
          "InvalidWebSocketTokenSignatureError",
        );
      }).pipe(Effect.provide(layerB), Effect.scoped);

      const layerReopenedB = yield* makeDiskSessionStoreLayer(baseB, token);
      yield* Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const dev = yield* sessions.verify(token);
        expect(dev.sessionId).toBe(fromA.dev.sessionId);
        const ticket = yield* sessions.issueWebSocketToken(dev.sessionId);
        expect((yield* sessions.verifyWebSocketToken(ticket.token)).sessionId).toBe(dev.sessionId);
      }).pipe(Effect.provide(layerReopenedB), Effect.scoped);

      const layerReopenedA = yield* makeDiskSessionStoreLayer(baseA, token);
      yield* Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        expect((yield* Effect.flip(sessions.verify(token)))._tag).toBe("SessionTokenRevokedError");
      }).pipe(Effect.provide(layerReopenedA), Effect.scoped);
    }),
  );

  it.effect("invalidates old dev credentials and tickets after rotation or removal", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-dev-auth-rotation-" });
      const oldToken = "old-reusable-dev-auth-token-that-is-long-enough";
      const newToken = "new-reusable-dev-auth-token-that-is-long-enough";
      const layerInitial = yield* makeDiskSessionStoreLayer(baseDir, oldToken);
      const old = yield* Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const dev = yield* sessions.verify(oldToken);
        const ticket = yield* sessions.issueWebSocketToken(dev.sessionId);
        return { dev, ticket };
      }).pipe(Effect.provide(layerInitial), Effect.scoped);

      const layerRotated = yield* makeDiskSessionStoreLayer(baseDir, newToken);
      const rotated = yield* Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        expect((yield* Effect.flip(sessions.verify(oldToken)))._tag).toBe(
          "MalformedSessionTokenError",
        );
        expect((yield* Effect.flip(sessions.verifyWebSocketToken(old.ticket.token)))._tag).toBe(
          "UnknownWebSocketSessionError",
        );
        expect(
          (yield* sessions.listActive()).some((row) => row.sessionId === old.dev.sessionId),
        ).toBe(true);
        const dev = yield* sessions.verify(newToken);
        const ticket = yield* sessions.issueWebSocketToken(dev.sessionId);
        return { dev, ticket };
      }).pipe(Effect.provide(layerRotated), Effect.scoped);

      const layerRemoved = yield* makeDiskSessionStoreLayer(baseDir);
      yield* Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        expect((yield* Effect.flip(sessions.verify(newToken)))._tag).toBe(
          "MalformedSessionTokenError",
        );
        expect((yield* Effect.flip(sessions.verifyWebSocketToken(rotated.ticket.token)))._tag).toBe(
          "UnknownWebSocketSessionError",
        );
        expect(
          (yield* sessions.listActive()).some((row) => row.sessionId === rotated.dev.sessionId),
        ).toBe(true);
      }).pipe(Effect.provide(layerRemoved), Effect.scoped);
    }),
  );

  it.effect("carries a runtime-mode ceiling only on sessions issued with one", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const capped = yield* sessions.issue({
        subject: "mcp-client",
        method: "bearer-access-token",
        runtimeModeCeiling: "auto",
      });
      const uncapped = yield* sessions.issue({ method: "bearer-access-token" });

      expect((yield* sessions.verify(capped.token)).runtimeModeCeiling).toBe("auto");
      expect((yield* sessions.verify(uncapped.token)).runtimeModeCeiling).toBeUndefined();
    }).pipe(Effect.provide(layerSessionStore())),
  );
  it.effect("takes scopes from the session record", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const legacyScopes = ["orchestration:read", "terminal:operate", "review:write"] as const;
      const issued = yield* sessions.issue({ subject: "one-time-token", scopes: legacyScopes });
      const [encodedPayload] = issued.token.split(".");
      const currentClaims = base64UrlDecodeUtf8(encodedPayload!);
      expect(currentClaims).toContain('"v":1');
      const signer = yield* PayloadSigner.fromSecret(
        yield* secrets.getOrCreateRandom("server-signing-key", 32),
      );
      const resign = (claims: string) => {
        const payload = base64UrlEncode(claims);
        return signer.sign(payload).pipe(Effect.map((signature) => `${payload}.${signature}`));
      };
      const legacyToken = yield* resign(currentClaims.replace('"v":1', '"v":2'));
      const editedToken = yield* resign(
        currentClaims.replace(/"scopes":\[[^\]]*\]/, '"scopes":["access:write"]'),
      );

      expect((yield* sessions.verify(issued.token)).scopes).toEqual(legacyScopes);
      expect((yield* sessions.verify(legacyToken)).scopes).toEqual(legacyScopes);
      expect((yield* sessions.verify(editedToken)).scopes).toEqual(legacyScopes);
    }).pipe(
      Effect.provide(
        SessionStore.layer.pipe(
          Layer.provideMerge(ServerSecretStore.layer),
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(layerServerEnvironment(EnvironmentId.make("test-environment"))),
          Layer.provide(layerServerConfig()),
        ),
      ),
    ),
  );

  it.effect("reads a short browser cookie as the sign-in it names, until that ends", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue({
        subject: "one-time-token",
        scopes: ["orchestration:read"],
        client: { label: "Sam's laptop", deviceType: "desktop" },
      });
      const token = yield* shortCookie(issued.sessionId);
      expect(token.length).toBeLessThan(120);
      const long = yield* sessions.verify(issued.token);
      expect(yield* sessions.verify(token)).toEqual({ ...long, token });

      yield* TestClock.adjust(Duration.days(29));
      expect((yield* sessions.verify(token)).expiresAt).toEqual(issued.expiresAt);
      yield* TestClock.adjust(Duration.days(1));
      const expired = yield* Effect.flip(sessions.verify(token));
      expect(expired).toEqual(yield* Effect.flip(sessions.verify(issued.token)));
      expect(expired._tag).toBe("SessionTokenExpiredError");
    }).pipe(Effect.provide(layerSessionStoreWithSecrets)),
  );

  it.effect.each(["revoke", "revokeAllExcept", "replace"] as const)(
    "refuses the short cookie of a device removed by %s at once",
    (removal) =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const issued = yield* sessions.issue();
        const other = yield* sessions.issue();
        const token = yield* shortCookie(issued.sessionId);
        expect((yield* sessions.verify(token)).sessionId).toBe(issued.sessionId);

        if (removal === "revoke") yield* sessions.revoke(issued.sessionId);
        else if (removal === "revokeAllExcept") yield* sessions.revokeAllExcept(other.sessionId);
        else yield* sessions.issue({ replaceSessionId: issued.sessionId });

        const refused = yield* Effect.flip(sessions.verify(token));
        expect(refused).toEqual(yield* Effect.flip(sessions.verify(issued.token)));
        expect(refused._tag).toBe("SessionTokenRevokedError");
      }).pipe(Effect.provide(layerSessionStoreWithSecrets)),
  );

  it.effect("refuses a short cookie whose signature or number was changed", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const { sessionId, token: longToken } = yield* sessions.issue();
      const other = yield* sessions.issue();
      const token = yield* shortCookie(sessionId);
      const signature = token.split(".")[2]!;
      const otherLetter = signature.startsWith("A") ? "B" : "A";
      const longSignature = longToken.split(".")[1]!;
      const ticket = (yield* sessions.issueWebSocketToken(sessionId)).token;

      expect((yield* sessions.verify(token)).sessionId).toBe(sessionId);
      for (const refused of [
        `b1.${sessionId}.${otherLetter}${signature.slice(1)}`,
        `b1.${other.sessionId}.${signature}`,
        `b1.${sessionId}`,
        `b1.${sessionId}.`,
        `${sessionId}.${signature}`,
        `${token}.${signature}`,
        // Signatures the server made for something else.
        `b1.${sessionId}.${longSignature}`,
        `b1.${sessionId}.${ticket.split(".")[1]}`,
        `b1.${sessionId}.${yield* signWithServerKey(sessionId)}`,
        `b1.${sessionId}.${yield* signWithServerKey(`b1.${sessionId}`)}`,
        ticket,
      ]) {
        const error = yield* Effect.flip(sessions.verify(refused));
        expect(SessionStore.isSessionCredentialInvalidError(error)).toBe(true);
      }
      expect((yield* Effect.flip(sessions.verifyWebSocketToken(token)))._tag).toBe(
        "InvalidWebSocketTokenSignatureError",
      );
      // The cookie's own signature fits its signed text, so only the form tells the two apart.
      const rewrapped = `browser-session:v1:${sessionId}.${signature}`;
      expect((yield* Effect.flip(sessions.verify(rewrapped)))._tag).toBe(
        "MalformedSessionTokenError",
      );
      expect((yield* Effect.flip(sessions.verifyWebSocketToken(rewrapped)))._tag).toBe(
        "MalformedWebSocketTokenError",
      );
    }).pipe(Effect.provide(layerSessionStoreWithSecrets)),
  );

  it.effect("refuses a short cookie that names anything but a browser sign-in", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const phone = yield* sessions.issue(extendingSessionInput);
      const relay = yield* sessions.issue(relaySessionInput);
      const unknown = "00000000-0000-4000-8000-000000000000";
      for (const sessionId of [phone.sessionId, relay.sessionId, unknown]) {
        const error = yield* Effect.flip(sessions.verify(yield* shortCookie(sessionId)));
        expect(error._tag).toBe("UnknownSessionTokenError");
      }
      expect((yield* sessions.verify(phone.token)).sessionId).toBe(phone.sessionId);
      const browser = yield* sessions.issue();
      const accepted = yield* sessions.verify(yield* shortCookie(browser.sessionId));
      expect(accepted.sessionId).toBe(browser.sessionId);
    }).pipe(Effect.provide(layerSessionStoreWithSecrets)),
  );

  it.effect("atomically replaces active sessions with the same subject and method", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const browser = yield* sessions.issue({
        subject: "desktop-bootstrap",
        method: "browser-session-cookie",
      });
      const [firstBearer, secondBearer] = yield* Effect.all(
        [
          sessions.issue({
            subject: "desktop-bootstrap",
            method: "bearer-access-token",
            replaceActiveForSubjectAndMethod: true,
          }),
          sessions.issue({
            subject: "desktop-bootstrap",
            method: "bearer-access-token",
            replaceActiveForSubjectAndMethod: true,
          }),
        ],
        { concurrency: "unbounded" },
      );

      const active = yield* sessions.listActive();
      const bearerVerification = yield* Effect.all([
        sessions.verify(firstBearer.token).pipe(Effect.option),
        sessions.verify(secondBearer.token).pipe(Effect.option),
      ]);

      expect(active).toHaveLength(2);
      expect(active.find((entry) => entry.sessionId === browser.sessionId)).toBeDefined();
      expect(
        active.filter(
          (entry) =>
            entry.subject === "desktop-bootstrap" && entry.method === "bearer-access-token",
        ),
      ).toHaveLength(1);
      expect(bearerVerification.filter(Option.isSome)).toHaveLength(1);
    }).pipe(Effect.provide(layerSessionStore())),
  );

  it.effect("keeps the previous desktop session valid when replacement fails", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const sql = yield* SqlClient.SqlClient;
      const previous = yield* sessions.issue({
        subject: "desktop-bootstrap",
        method: "bearer-access-token",
      });
      yield* sql`
        CREATE TRIGGER reject_auth_session_insert BEFORE INSERT ON auth_sessions
        BEGIN
          SELECT RAISE(ABORT, 'simulated insert failure');
        END
      `;

      const error = yield* sessions
        .issue({
          subject: "desktop-bootstrap",
          method: "bearer-access-token",
          replaceActiveForSubjectAndMethod: true,
        })
        .pipe(Effect.flip);

      expect(error._tag).toBe("SessionCredentialIssueError");
      expect((yield* sessions.verify(previous.token)).sessionId).toBe(previous.sessionId);
      expect((yield* sessions.listActive()).map((session) => session.sessionId)).toEqual([
        previous.sessionId,
      ]);
    }).pipe(Effect.provide(Layer.mergeAll(layerSessionStore(), SqlitePersistence.layerMemory))),
  );

  it.effect.each(["insert", "revoke"] as const)(
    "keeps existing browser sessions valid when replacement cannot %s",
    (operation) =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const sql = yield* SqlClient.SqlClient;
        const previous = yield* sessions.issue({ subject: "one-time-token" });
        const unrelated = yield* sessions.issue({ subject: "one-time-token" });
        if (operation === "insert") {
          yield* sql`
            CREATE TRIGGER reject_auth_session_insert BEFORE INSERT ON auth_sessions
            BEGIN
              SELECT RAISE(ABORT, 'simulated insert failure');
            END
          `;
        } else {
          yield* sql`
            CREATE TRIGGER reject_auth_session_revocation BEFORE UPDATE OF revoked_at ON auth_sessions
            BEGIN
              SELECT RAISE(ABORT, 'simulated revocation failure');
            END
          `;
        }

        const error = yield* sessions
          .issue({
            subject: "replacement-pairing",
            scopes: ["orchestration:read"],
            replaceSessionId: previous.sessionId,
          })
          .pipe(Effect.flip);

        expect(error._tag).toBe("SessionCredentialIssueError");
        expect((yield* sessions.verify(previous.token)).sessionId).toBe(previous.sessionId);
        expect((yield* sessions.verify(unrelated.token)).sessionId).toBe(unrelated.sessionId);
        expect((yield* sessions.listActive()).map((session) => session.sessionId).sort()).toEqual(
          [previous.sessionId, unrelated.sessionId].sort(),
        );
      }).pipe(Effect.provide(Layer.mergeAll(layerSessionStore(), SqlitePersistence.layerMemory))),
  );

  it.effect("rejects websocket tokens once the parent session has expired", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const issued = yield* sessions.issue({
        method: "bearer-access-token",
        subject: "short-lived",
        ttl: Duration.seconds(1),
      });
      const websocket = yield* sessions.issueWebSocketToken(issued.sessionId);

      yield* TestClock.adjust(Duration.seconds(2));

      const error = yield* Effect.flip(sessions.verifyWebSocketToken(websocket.token));
      expect(error._tag).toBe("WebSocketSessionExpiredError");
      if (error._tag === "WebSocketSessionExpiredError") {
        expect(error.sessionId).toBe(issued.sessionId);
        expect(error.expiresAt.epochMilliseconds).toBe(issued.expiresAt.epochMilliseconds);
        expect(error.observedAt.epochMilliseconds).toBeGreaterThan(
          error.expiresAt.epochMilliseconds,
        );
      }
    }).pipe(Effect.provide(Layer.merge(layerSessionStore(), TestClock.layer()))),
  );

  it.effect("records bearer last use at most once per minute per session", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE session_use_writes (session_id TEXT)`;
      yield* sql`CREATE TRIGGER count_session_use AFTER UPDATE OF last_connected_at ON auth_sessions
        BEGIN INSERT INTO session_use_writes VALUES (NEW.session_id); END`;
      const bearer = yield* sessions.issue({
        method: "bearer-access-token",
        subject: "mcp-client",
      });
      const other = yield* sessions.issue({ method: "bearer-access-token" });
      const browser = yield* sessions.issue();
      yield* sessions.verify(bearer.token);
      const first = (yield* sessions.listActive()).find(
        (session) => session.sessionId === bearer.sessionId,
      )?.lastConnectedAt;
      expect(first).not.toBeNull();
      yield* TestClock.adjust(Duration.seconds(59));
      yield* sessions.verify(bearer.token);
      yield* sessions.verify(browser.token);
      yield* sessions.verify(other.token);
      expect(yield* sql`SELECT session_id FROM session_use_writes`).toHaveLength(2);
      expect(
        (yield* sessions.listActive()).find((session) => session.sessionId === bearer.sessionId)
          ?.lastConnectedAt,
      ).toEqual(first);
      yield* TestClock.adjust(Duration.seconds(1));
      yield* Effect.all([sessions.verify(bearer.token), sessions.verify(bearer.token)], {
        concurrency: "unbounded",
      });
      expect(yield* sql`SELECT session_id FROM session_use_writes`).toHaveLength(3);
      expect(
        (yield* sessions.listActive()).find((session) => session.sessionId === browser.sessionId)
          ?.lastConnectedAt,
      ).toBeNull();
      yield* sessions.revoke(bearer.sessionId);
      yield* sessions.verify(bearer.token).pipe(Effect.flip);
      expect(yield* sql`SELECT session_id FROM session_use_writes`).toHaveLength(3);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(layerSessionStore(), SqlitePersistence.layerMemory, TestClock.layer()),
      ),
    ),
  );

  it.effect("lists active sessions, tracks connectivity, and revokes other sessions", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const administrative = yield* sessions.issue({
        subject: "desktop-bootstrap",
        scopes: ["orchestration:read", "access:write"],
        client: {
          label: "Desktop app",
          deviceType: "desktop",
          os: "macOS",
          browser: "Electron",
        },
      });
      const client = yield* sessions.issue({
        subject: "one-time-token",
        scopes: ["orchestration:read"],
        client: {
          label: "Julius iPhone",
          deviceType: "mobile",
          os: "iOS",
          browser: "Safari",
          ipAddress: "192.168.1.88",
        },
      });
      const clientWebSocket = yield* sessions.issueWebSocketToken(client.sessionId);

      yield* sessions.markConnected(client.sessionId);
      const beforeRevoke = yield* sessions.listActive();
      const revokedCount = yield* sessions.revokeAllExcept(administrative.sessionId);
      const afterRevoke = yield* sessions.listActive();
      const revokedClient = yield* Effect.flip(sessions.verify(client.token));
      const revokedClientWebSocket = yield* Effect.flip(
        sessions.verifyWebSocketToken(clientWebSocket.token),
      );

      expect(beforeRevoke).toHaveLength(2);
      expect(beforeRevoke.find((entry) => entry.sessionId === client.sessionId)?.connected).toBe(
        true,
      );
      expect(beforeRevoke.find((entry) => entry.sessionId === client.sessionId)?.client.label).toBe(
        "Julius iPhone",
      );
      expect(
        beforeRevoke.find((entry) => entry.sessionId === administrative.sessionId)?.client
          .deviceType,
      ).toBe("desktop");
      expect(revokedCount).toBe(1);
      expect(afterRevoke).toHaveLength(1);
      expect(afterRevoke[0]?.sessionId).toBe(administrative.sessionId);
      expect(revokedClient._tag).toBe("SessionTokenRevokedError");
      if (revokedClient._tag === "SessionTokenRevokedError") {
        expect(revokedClient.sessionId).toBe(client.sessionId);
        expect(revokedClient.revokedAt.epochMilliseconds).toBeGreaterThanOrEqual(0);
      }
      expect(revokedClientWebSocket._tag).toBe("WebSocketSessionRevokedError");
      if (revokedClientWebSocket._tag === "WebSocketSessionRevokedError") {
        expect(revokedClientWebSocket.sessionId).toBe(client.sessionId);
        expect(revokedClientWebSocket.revokedAt.epochMilliseconds).toBeGreaterThanOrEqual(0);
      }
    }).pipe(Effect.provide(layerSessionStore())),
  );
});
