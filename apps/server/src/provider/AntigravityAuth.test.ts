import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSetupError, type ProviderAuthState } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as AcpErrors from "effect-acp/errors";
import type * as AcpSchema from "effect-acp/compat";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  makeAntigravityAuth,
  type AntigravityAuth,
  type AntigravityAuthRuntime,
} from "./AntigravityAuth.ts";
import { startAntigravityLogin } from "./antigravityAuthSupport.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";

const instanceId = ProviderInstanceId.make("antigravity-auth-test");
const owner = "t3-auth-session-owner";
const otherOwner = "t3-auth-session-other";
const authorizationUrl =
  "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=test-state";
const pastedCode = "4/0Ab-test-code";

const initialized = {
  protocolVersion: 1,
  authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
  agentCapabilities: { auth: { logout: {} } },
} satisfies AcpSchema.InitializeResponse;
const started: AcpSessionRuntime.AcpSessionRuntimeStartResult = {
  sessionId: "native-session",
  initializeResult: initialized,
  sessionSetupResult: {
    sessionId: "native-session",
    models: {
      currentModelId: "gemini-test",
      availableModels: [{ modelId: "gemini-test", name: "Gemini test" }],
    },
  },
  modelConfigId: "model",
};

const phase = (auth: AntigravityAuth, value: ProviderAuthState["phase"], sessionId = owner) =>
  auth.controller.subscribe(sessionId).pipe(
    Stream.filter((state) => state.phase === value),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const codeResponse = (flowId: string, code = pastedCode) => ({
  instanceId,
  flowId,
  interactionId: flowId,
  response: { type: "credentials" as const, values: { code } },
});

const makeHarness = Effect.fn("makeAuthTestHarness")(function* (
  options: {
    readonly usesBrowser?: boolean;
    readonly canLogout?: boolean;
    readonly showsLink?: boolean;
    readonly supportsLogout?: boolean;
    readonly beforeInitialize?: Effect.Effect<void>;
    readonly submit?: Effect.Effect<void, ProviderSetupError>;
    readonly onInvalidated?: Effect.Effect<void>;
    /** Runs while the CLI sign-in process is being stopped. */
    readonly loginTeardown?: Effect.Effect<void>;
  } = {},
) {
  const loginFinished = yield* Deferred.make<void, ProviderSetupError>();
  const loginClosed = yield* Deferred.make<void>();
  const sessionStarting = yield* Deferred.make<void>();
  const discovered = yield* Deferred.make<void, AcpErrors.AcpError>();
  const closed = yield* Deferred.make<void>();
  const events: string[] = [];
  const codes: string[] = [];
  let catalog = ["previous-account-model"];
  const auth = yield* makeAntigravityAuth({
    instanceId,
    ...(options.usesBrowser === undefined ? {} : { usesBrowser: options.usesBrowser }),
    ...(options.canLogout === undefined ? {} : { canLogout: options.canLogout }),
    ...(options.onInvalidated === undefined ? {} : { onInvalidated: options.onInvalidated }),
    credentialBinding: { owner: "provider", key: "antigravity:/home/dev/.gemini/antigravity-cli" },
    startLogin: Effect.gen(function* () {
      events.push("login-open");
      yield* Effect.addFinalizer(() =>
        (options.loginTeardown ?? Effect.void).pipe(
          Effect.andThen(Effect.sync(() => events.push("login-close"))),
          Effect.andThen(Deferred.succeed(loginClosed, undefined)),
        ),
      );
      return {
        authorizationUrl:
          options.showsLink === false ? Effect.never : Effect.succeed(authorizationUrl),
        submit: (code: string) =>
          (options.submit ?? Effect.void).pipe(
            Effect.tap(() => Effect.sync(() => codes.push(code))),
          ),
        result: Deferred.await(loginFinished),
      };
    }),
    makeRuntime: () =>
      Effect.gen(function* () {
        events.push("process-open");
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            events.push("process-close");
            yield* Deferred.succeed(closed, undefined);
          }),
        );
        // Like AcpSessionRuntime, `start` reuses one memoized initialize handshake.
        const initialize = yield* Effect.cached(
          Effect.gen(function* () {
            events.push("initialize");
            yield* options.beforeInitialize ?? Effect.void;
            return options.supportsLogout === false
              ? { ...initialized, agentCapabilities: {} }
              : initialized;
          }),
        );
        return {
          initialize: () => initialize,
          start: () =>
            Effect.gen(function* () {
              yield* initialize;
              events.push("session-new");
              yield* Deferred.succeed(sessionStarting, undefined);
              yield* Deferred.await(discovered);
              return started;
            }),
          request: (method) =>
            Effect.sync(() => {
              events.push(method);
              return {};
            }),
        } satisfies AntigravityAuthRuntime;
      }),
    onAuthenticated: () =>
      Effect.sync(() => {
        catalog = ["gemini-test"];
        events.push("catalog-published");
      }),
    onSignedOut: Effect.sync(() => {
      catalog = [];
      events.push("catalog-cleared");
    }),
  });
  return {
    auth,
    loginFinished,
    loginClosed,
    sessionStarting,
    discovered,
    closed,
    events,
    codes,
    catalog: () => catalog,
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AntigravityAuth", (it) => {
  it.effect("shows the CLI's link with a code field only to the client that started sign-in", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      assert.isNotNull(state.flowId);
      const waiting = yield* phase(harness.auth, "waiting");
      assert.equal(waiting.authorizationUrl, authorizationUrl);
      assert.deepEqual(waiting.interaction, {
        type: "credentials",
        id: state.flowId!,
        fields: [{ name: "code", label: "Authorization code", secret: true }],
      });

      const other = yield* phase(harness.auth, "waiting", otherOwner);
      assert.isNull(other.authorizationUrl);
      assert.isNull(other.flowId);
      assert.isNull(other.interaction ?? null);
      const stolen = yield* harness.auth.controller.respond!(
        otherOwner,
        codeResponse(state.flowId!),
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(stolen));
      assert.deepEqual(harness.codes, []);
      yield* harness.auth.controller.cancel(owner, state.flowId!);
    }),
  );

  it.effect("sends the pasted code to the CLI, then verifies access and loads models", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");

      const verifying = yield* harness.auth.controller.respond!(
        owner,
        codeResponse(state.flowId!, `  ${pastedCode}  `),
      );
      assert.equal(verifying.phase, "verifying");
      assert.isNull(verifying.authorizationUrl);
      assert.deepEqual(harness.codes, [pastedCode]);
      assert.deepEqual(harness.events, ["login-open"]);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);

      yield* Deferred.succeed(harness.loginFinished, undefined);
      yield* Deferred.await(harness.sessionStarting);
      yield* Deferred.succeed(harness.discovered, undefined);
      const succeeded = yield* phase(harness.auth, "succeeded");
      assert.deepEqual(harness.catalog(), ["gemini-test"]);
      assert.isNull(succeeded.authorizationUrl);
      assert.isNull(succeeded.expiresAt);
      assert.deepEqual(harness.events, [
        "login-open",
        "process-open",
        "initialize",
        "session-new",
        "catalog-published",
        "process-close",
        "login-close",
      ]);
    }),
  );

  it.effect("accepts the landing page URL in the older return-URL field", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const landingUrl = `https://antigravity.google/oauth-callback?code=${pastedCode}&state=test-state`;
      yield* harness.auth.controller.complete(owner, {
        flowId: state.flowId!,
        callbackUrl: landingUrl,
      });
      assert.deepEqual(harness.codes, [landingUrl]);
      const resent = yield* harness.auth.controller.respond!(
        owner,
        codeResponse(state.flowId!),
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(resent));
      assert.deepEqual(harness.codes, [landingUrl]);
      yield* harness.auth.controller.cancel(owner, state.flowId!);
    }),
  );

  it.effect("rejects an empty or multi-line code without sending it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      for (const code of ["", "   ", "first\nsecond", "code with spaces", "x".repeat(16_385)]) {
        const result = yield* harness.auth.controller.respond!(
          owner,
          codeResponse(state.flowId!, code),
        ).pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(result));
      }
      assert.deepEqual(harness.codes, []);
      assert.equal((yield* phase(harness.auth, "waiting")).authorizationUrl, authorizationUrl);
      yield* harness.auth.controller.cancel(owner, state.flowId!);
    }),
  );

  it.effect("waits for the link before accepting a code", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ showsLink: false });
      const state = yield* harness.auth.controller.start(owner);
      const early = yield* harness.auth.controller.respond!(
        owner,
        codeResponse(state.flowId!),
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(early));
      assert.deepEqual(harness.codes, []);
      yield* harness.auth.controller.cancel(owner, state.flowId!);
    }),
  );

  it.effect("shows the CLI's reason when it rejects the code and keeps the old catalog", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      yield* harness.auth.controller.respond!(owner, codeResponse(state.flowId!));
      yield* Deferred.fail(
        harness.loginFinished,
        new ProviderSetupError({
          instanceId,
          operation: "start",
          detail: "Google did not accept that code. Start sign-in again and paste the new code.",
        }),
      );
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(
        failed.message,
        "Google did not accept that code. Start sign-in again and paste the new code.",
      );
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
      assert.notInclude(harness.events, "process-open");
      yield* Deferred.await(harness.loginClosed);
    }),
  );

  it.effect("fails the flow when the code cannot reach the CLI", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        submit: Effect.fail(
          new ProviderSetupError({ instanceId, operation: "start", detail: "stdin closed" }),
        ),
      });
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const sent = yield* harness.auth.controller.respond!(owner, codeResponse(state.flowId!)).pipe(
        Effect.exit,
      );
      assert.isTrue(Exit.isFailure(sent));
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "Could not send the code");
      yield* Deferred.await(harness.loginClosed);
    }),
  );

  it.effect(
    "distinguishes a post-authentication session failure without exposing its payload",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const state = yield* harness.auth.controller.start(owner);
        yield* phase(harness.auth, "waiting");
        yield* harness.auth.controller.respond!(owner, codeResponse(state.flowId!));
        yield* Deferred.succeed(harness.loginFinished, undefined);
        yield* Deferred.fail(
          harness.discovered,
          new AcpErrors.AcpRequestError({
            code: -32603,
            errorMessage: `Internal error ${pastedCode}`,
            method: "session/new",
          }),
        );
        const failed = yield* phase(harness.auth, "failed");
        assert.equal(
          failed.message,
          "Antigravity authenticated, but could not initialize a session or load models.",
        );
        assert.notInclude(failed.message ?? "", pastedCode);
        assert.deepEqual(harness.catalog(), ["previous-account-model"]);
        yield* Deferred.await(harness.closed);
      }),
  );

  it.effect("connects credential methods without starting the CLI sign-in", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ usesBrowser: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.succeed(harness.discovered, undefined);
      const succeeded = yield* phase(harness.auth, "succeeded");
      assert.equal(succeeded.message, "Connected to Antigravity.");
      assert.notInclude(harness.events, "login-open");
      assert.deepEqual(harness.catalog(), ["gemini-test"]);
    }),
  );

  it.effect("tells the user when the agent cannot reach Google", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ usesBrowser: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(harness.sessionStarting);

      yield* TestClock.adjust("30 seconds");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message?.includes("Broken IPv6") === true),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(stalled.phase, "starting");

      yield* TestClock.adjust("270 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "could not reach Google");
    }),
  );

  it.effect("does not blame the network while the runtime is still starting", () =>
    Effect.gen(function* () {
      const initializing = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        usesBrowser: false,
        beforeInitialize: Deferred.succeed(initializing, undefined).pipe(
          Effect.andThen(Deferred.await(ready)),
        ),
      });
      const hasHint = harness.auth.controller.subscribe(owner).pipe(
        Stream.runHead,
        Effect.map((state) => Option.getOrThrow(state).message?.includes("Broken IPv6") === true),
      );
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(initializing);

      // A one-file runtime can take about a minute to unpack before it answers initialize.
      yield* TestClock.adjust("60 seconds");
      assert.isFalse(yield* hasHint);

      yield* Deferred.succeed(ready, undefined);
      yield* Deferred.await(harness.sessionStarting);
      yield* TestClock.adjust("29 seconds");
      assert.isFalse(yield* hasHint);

      yield* TestClock.adjust("1 second");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message?.includes("Broken IPv6") === true),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(stalled.phase, "starting");
    }),
  );

  it.effect("does not blame the network when the runtime never answers initialize", () =>
    Effect.gen(function* () {
      const initializing = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        usesBrowser: false,
        beforeInitialize: Deferred.succeed(initializing, undefined).pipe(
          Effect.andThen(Effect.never),
        ),
      });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(initializing);
      const blamesNetwork = /reach(ed)? Google|network|ipv6/i;

      yield* TestClock.adjust("90 seconds");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message !== "Checking credentials."),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(stalled.phase, "starting");
      assert.notMatch(stalled.message ?? "", blamesNetwork);
      assert.match(stalled.message ?? "", /not started|stuck/i);

      yield* TestClock.adjust("210 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.notMatch(failed.message ?? "", blamesNetwork);
      assert.match(failed.message ?? "", /not respond|may not run/i);
    }),
  );

  it.effect("says the runtime is stuck when the CLI never shows its link", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ showsLink: false });
      yield* harness.auth.controller.start(owner);
      yield* TestClock.adjust("90 seconds");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message !== "Starting Google sign-in."),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.match(stalled.message ?? "", /not started|stuck/i);
    }),
  );

  it.effect("keeps the expired message once the Google link was shown", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");

      yield* TestClock.adjust("300 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.message, "Google sign-in expired. Start sign-in again.");
      yield* Deferred.await(harness.loginClosed);
    }),
  );

  it.effect("cancel stops the CLI sign-in without sending a code", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const wrongOwner = yield* harness.auth.controller
        .cancel(otherOwner, state.flowId!)
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(wrongOwner));
      const cancelled = yield* harness.auth.controller.cancel(owner, state.flowId!);
      assert.equal(cancelled.phase, "cancelled");
      assert.isNull(cancelled.authorizationUrl);
      assert.deepEqual(harness.codes, []);
      yield* Deferred.await(harness.loginClosed);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("survives subscriber disconnect and does not replace a competing client's flow", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const first = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const second = yield* harness.auth.controller.start(owner);
      assert.equal(first.flowId, second.flowId);
      const competing = yield* harness.auth.controller.start(otherOwner).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(competing));
      const resumed = yield* phase(harness.auth, "waiting");
      assert.equal(resumed.flowId, first.flowId);
      assert.deepEqual(harness.events, ["login-open"]);
      yield* harness.auth.controller.cancel(owner, first.flowId!);
    }),
  );

  it.effect("reports its credential store and blocks it while a sign-in is changing it", () =>
    Effect.gen(function* () {
      let invalidated = 0;
      const harness = yield* makeHarness({
        onInvalidated: Effect.sync(() => {
          invalidated += 1;
        }),
      });
      const controller = harness.auth.controller;
      assert.deepEqual(controller.credentialBinding, {
        owner: "provider",
        key: "antigravity:/home/dev/.gemini/antigravity-cli",
      });
      assert.isFalse(yield* controller.isChangingCredentials!);
      const state = yield* controller.start(owner);
      yield* phase(harness.auth, "waiting");
      assert.isTrue(yield* controller.isChangingCredentials!);
      yield* controller.cancel(owner, state.flowId!);
      assert.isFalse(yield* controller.isChangingCredentials!);
      yield* controller.invalidate!;
      assert.equal(invalidated, 1);
    }),
  );

  it.effect("keeps the shared store busy until a cancelled CLI has stopped", () =>
    Effect.gen(function* () {
      const stopping = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        loginTeardown: Deferred.succeed(stopping, undefined).pipe(
          Effect.andThen(Deferred.await(stopped)),
        ),
      });
      const controller = harness.auth.controller;
      const state = yield* controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const cancelling = yield* controller.cancel(owner, state.flowId!).pipe(Effect.forkScoped);
      yield* Deferred.await(stopping);
      // A peer sharing this store checks this before it may start its own sign-in.
      assert.isTrue(yield* controller.isChangingCredentials!);
      const peer = yield* controller.start(otherOwner).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(peer));
      yield* Deferred.succeed(stopped, undefined);
      yield* Fiber.join(cancelling);
      assert.isFalse(yield* controller.isChangingCredentials!);
    }),
  );

  it.effect("refuses sign-out of a shared CLI sign-in before stopping anything", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ canLogout: false });
      let stopped = false;
      const result = yield* harness.auth.controller
        .logout(Effect.sync(() => (stopped = true)))
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(result));
      assert.isFalse(stopped);
      assert.deepEqual(harness.events, []);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("sign-out closes admission and every process before fresh native logout", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const processScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
      const stop = Effect.gen(function* () {
        harness.events.push("chat-close");
        yield* Scope.close(processScope, Exit.void);
      });
      yield* harness.auth.withProcess(stop, Effect.void).pipe(Scope.provide(processScope));
      const stopSessions = Effect.gen(function* () {
        harness.events.push("sessions-stop");
        const denied = yield* harness.auth
          .withProcess(
            Effect.void,
            Effect.sync(() => harness.events.push("late-process")),
          )
          .pipe(Effect.scoped, Effect.exit);
        assert.isTrue(Exit.isFailure(denied));
      });
      const result = yield* harness.auth.controller.logout(stopSessions);
      assert.equal(result.phase, "idle");
      assert.deepEqual(harness.events, [
        "sessions-stop",
        "chat-close",
        "process-open",
        "initialize",
        "logout",
        "catalog-cleared",
        "process-close",
      ]);
      assert.deepEqual(harness.catalog(), []);
      yield* harness.auth.withProcess(Effect.void, Effect.void).pipe(Effect.scoped);
    }),
  );

  it.effect(
    "sign-out interrupts startup without interrupting its caller after startup returns",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const entering = yield* Deferred.make<void>();
        const continueStartup = yield* Deferred.make<void>();
        const processScope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
        const task = Effect.gen(function* () {
          yield* Deferred.succeed(entering, undefined);
          yield* Deferred.await(continueStartup);
          harness.events.push("late-spawn");
        });
        const startup = yield* harness.auth
          .withProcess(Scope.close(processScope, Exit.void), task)
          .pipe(Scope.provide(processScope), Effect.forkScoped);
        yield* Deferred.await(entering);
        yield* harness.auth.controller.logout(Effect.void);
        yield* Deferred.succeed(continueStartup, undefined);
        assert.isTrue(Exit.isFailure(yield* Fiber.await(startup)));
        assert.notInclude(harness.events, "late-spawn");
        assert.include(harness.events, "logout");
      }),
  );

  it.effect("failed session stopping still closes owned processes and skips native logout", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const processScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
      const stop = Effect.gen(function* () {
        harness.events.push("chat-close");
        yield* Scope.close(processScope, Exit.void);
      });
      yield* harness.auth.withProcess(stop, Effect.void).pipe(Scope.provide(processScope));
      const result = yield* harness.auth.controller
        .logout(
          Effect.fail(
            new ProviderSetupError({
              instanceId,
              operation: "stopSessions",
              detail: "Stop failed.",
            }),
          ),
        )
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(result));
      assert.deepEqual(harness.events, ["chat-close"]);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("finishes sign-out when the requesting client disconnects", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const stopping = yield* Deferred.make<void>();
      const continueStop = yield* Deferred.make<void>();
      const request = yield* harness.auth.controller
        .logout(
          Effect.gen(function* () {
            yield* Deferred.succeed(stopping, undefined);
            yield* Deferred.await(continueStop);
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(stopping);
      yield* Fiber.interrupt(request);
      yield* Deferred.succeed(continueStop, undefined);
      const result = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message === "Signed out of Google."),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(result.phase, "idle");
      assert.deepEqual(harness.catalog(), []);
      assert.include(harness.events, "logout");
    }),
  );

  it.effect("does not call logout unless the official process advertises it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ supportsLogout: false });
      const result = yield* harness.auth.controller.logout(Effect.void).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(result));
      assert.deepEqual(harness.events, ["process-open", "initialize", "process-close"]);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );
});

describe("AntigravityAuth with a real CLI process", () => {
  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "cancel kills a CLI sign-in that ignores SIGTERM",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const directory = yield* fs.makeTempDirectoryScoped();
        const pidFile = path.join(directory, "pid");
        const script = `trap '' TERM; echo $$ > '${pidFile}'; printf '%s\\n' '${authorizationUrl}'; while :; do sleep 1; done`;
        const auth = yield* makeAntigravityAuth({
          instanceId,
          startLogin: startAntigravityLogin({
            instanceId,
            spawn: { command: "/bin/sh", args: ["-c", script], env: {}, extendEnv: false },
          }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
          makeRuntime: () => Effect.die("The sign-in never reaches a session."),
          onAuthenticated: () => Effect.void,
          onSignedOut: Effect.void,
        });
        const state = yield* auth.controller.start(owner);
        yield* phase(auth, "waiting");
        const cancelled = yield* auth.controller
          .cancel(owner, state.flowId!)
          .pipe(Effect.timeout("15 seconds"));
        assert.equal(cancelled.phase, "cancelled");
        const pid = (yield* fs.readFileString(pidFile)).trim();
        assert.isFalse(yield* fs.exists(`/proc/${pid}`));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
