import {
  EnvironmentAuthInvalidError,
  EnvironmentTooManyAttemptsError,
  type AuthBrowserSessionResult,
  type AuthCreatePairingCredentialInput,
  type AuthSessionState,
  type DesktopBridge,
} from "@weave/contracts";
import { PAIRING_CODE_REJECTED_MESSAGE } from "@weave/shared/remote";
import { createBrowserHistory } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { installEnvironmentHttpTest } from "../test/environmentHttpTest";
import { __setPrimaryHttpRunnerForTests } from "./lib/runtime";

type TestWindow = {
  location: URL;
  history: {
    state: unknown;
    replaceState: (_data: unknown, _unused: string, url?: string) => void;
  };
  desktopBridge?: DesktopBridge;
};

const LOOPBACK_AUTH = {
  policy: "loopback-browser",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "weave_session",
} as const;

const DESKTOP_AUTH = {
  policy: "desktop-managed-local",
  bootstrapMethods: ["desktop-bootstrap"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "weave_session",
} as const;

const SESSION_EXPIRES_AT = DateTime.makeUnsafe("2026-04-05T00:00:00.000Z");
const unauthenticatedSession = (auth: AuthSessionState["auth"]): AuthSessionState => ({
  authenticated: false,
  auth,
});

const authenticatedSession = (auth: AuthSessionState["auth"]): AuthSessionState => ({
  authenticated: true,
  auth,
  sessionMethod: "browser-session-cookie",
  expiresAt: SESSION_EXPIRES_AT,
});

const browserSession = (scopes: AuthBrowserSessionResult["scopes"]): AuthBrowserSessionResult => ({
  authenticated: true,
  scopes,
  sessionMethod: "browser-session-cookie",
  expiresAt: SESSION_EXPIRES_AT,
});

function installTestBrowser(url: string) {
  const testWindow: TestWindow = {
    location: new URL(url),
    history: {
      state: null,
      replaceState: (data, _unused, nextUrl) => {
        testWindow.history.state = data;
        if (nextUrl !== undefined) {
          testWindow.location = new URL(nextUrl, testWindow.location.href);
        }
      },
    },
  };

  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("document", { title: "Weavewing" });

  return testWindow;
}

function sequence<A>(...values: ReadonlyArray<A>) {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)]!;
}

function createSignal() {
  let resolve = () => {};
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

let disposeHttpTest: (() => Promise<void>) | undefined;

async function installAuthApi(input: {
  readonly session?: () => AuthSessionState;
  readonly browserSession?: (
    credential: string,
  ) => Effect.Effect<AuthBrowserSessionResult, EnvironmentAuthInvalidError>;
  readonly pairingCredential?: (payload: AuthCreatePairingCredentialInput) => Effect.Effect<{
    readonly id: string;
    readonly credential: string;
    readonly label?: string;
    readonly expiresAt: DateTime.Utc;
  }>;
}) {
  const testApi = await installEnvironmentHttpTest({
    ...(input.session ? { session: () => Effect.succeed(input.session!()) } : {}),
    ...(input.browserSession
      ? { browserSession: (payload) => input.browserSession!(payload.credential) }
      : {}),
    ...(input.pairingCredential
      ? { pairingCredential: (payload) => input.pairingCredential!(payload) }
      : {}),
  });
  disposeHttpTest = testApi.dispose;
  return testApi;
}

describe("resolveInitialServerAuthGateState", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    installTestBrowser("http://localhost/");
  });

  afterEach(async () => {
    await disposeHttpTest?.();
    disposeHttpTest = undefined;
    const { __resetServerAuthBootstrapForTests } = await import("./environments/primary");
    __resetServerAuthBootstrapForTests();
    __setPrimaryHttpRunnerForTests();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("reuses an in-flight silent bootstrap attempt", async () => {
    const nextSession = sequence(
      unauthenticatedSession(DESKTOP_AUTH),
      authenticatedSession(DESKTOP_AUTH),
    );
    const testApi = await installAuthApi({
      session: nextSession,
      browserSession: () => Effect.succeed(browserSession(["orchestration:read", "access:write"])),
    });

    const testWindow = installTestBrowser("http://localhost/");
    testWindow.desktopBridge = {
      getLocalEnvironmentBearerToken: async () => "token",
      getLocalEnvironmentBootstraps: () => [
        {
          id: "primary",
          label: "Windows",
          httpBaseUrl: "http://localhost:3773",
          wsBaseUrl: "ws://localhost:3773",
          bootstrapToken: "desktop-bootstrap-token",
        },
      ],
    } as unknown as DesktopBridge;

    const { resolveInitialServerAuthGateState } = await import("./environments/primary");

    await Promise.all([resolveInitialServerAuthGateState(), resolveInitialServerAuthGateState()]);

    expect(testApi.calls.session).toBe(2);
    expect(testApi.calls.browserSession).toEqual([{ credential: "desktop-bootstrap-token" }]);
  });

  it("retries the desktop bootstrap while the backend is still unreachable", async () => {
    const nextSession = sequence(
      unauthenticatedSession(DESKTOP_AUTH),
      authenticatedSession(DESKTOP_AUTH),
    );
    const testApi = await installAuthApi({
      session: nextSession,
      browserSession: () => Effect.succeed(browserSession(["orchestration:read", "access:write"])),
    });
    // What FetchHttpClient yields when nothing listens on the backend port.
    const connectionRefused = new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request: HttpClientRequest.get("http://localhost:3773/api/auth/session"),
        cause: new TypeError("Failed to fetch"),
      }),
    });
    let unreachableAttempts = 1;
    __setPrimaryHttpRunnerForTests((effect) => {
      if (unreachableAttempts > 0) {
        unreachableAttempts -= 1;
        return Promise.reject(connectionRefused);
      }
      return testApi.run(effect);
    });

    const testWindow = installTestBrowser("http://localhost/");
    testWindow.desktopBridge = {
      getLocalEnvironmentBearerToken: async () => "token",
      getLocalEnvironmentBootstraps: () => [
        {
          id: "primary",
          label: "Local",
          httpBaseUrl: "http://localhost:3773",
          wsBaseUrl: "ws://localhost:3773",
          bootstrapToken: "desktop-bootstrap-token",
        },
      ],
    } as unknown as DesktopBridge;

    const { resolveInitialServerAuthGateState } = await import("./environments/primary");

    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    await Promise.all([
      expect(resolveInitialServerAuthGateState()).resolves.toEqual({ status: "authenticated" }),
      vi.advanceTimersByTimeAsync(1_000),
    ]);
    expect(testApi.calls.browserSession).toEqual([{ credential: "desktop-bootstrap-token" }]);
  });

  it.each(["http://localhost/#token=pairing-token", "http://localhost/"])(
    "goes on to pairing from %s, without using its code, when the server holds off the session probe",
    async (url) => {
      const testApi = await installAuthApi({
        session: () => authenticatedSession(LOOPBACK_AUTH),
        browserSession: () => Effect.succeed(browserSession(["orchestration:read"])),
      });
      // A stale cookie past the server's remote ceiling: the probe answers 429, not signed out.
      let heldOffProbes = 1;
      __setPrimaryHttpRunnerForTests((effect) => {
        if (heldOffProbes > 0) {
          heldOffProbes -= 1;
          return Promise.reject(
            new EnvironmentTooManyAttemptsError({
              code: "too_many_attempts",
              retryAfterSeconds: 60,
              traceId: "trace-ceiling",
            }),
          );
        }
        return testApi.run(effect);
      });
      installTestBrowser(url);
      const { resolveInitialServerAuthGateState } = await import("./environments/primary");

      await expect(resolveInitialServerAuthGateState()).resolves.toEqual({
        status: "requires-auth",
        auth: null,
      });
      expect(testApi.calls.browserSession).toEqual([]);
    },
  );

  it.each([
    [401, true],
    [403, true],
    [429, false],
    [500, false],
  ])("tells a refused sign-in from one that failed, for the answer %s", async (status, refused) => {
    const testApi = await installAuthApi({ session: () => unauthenticatedSession(DESKTOP_AUTH) });
    const testWindow = installTestBrowser("http://localhost/");
    testWindow.desktopBridge = {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBearerToken: async () => "token",
      getLocalEnvironmentBootstraps: () => [
        {
          id: "primary",
          label: "This computer",
          httpBaseUrl: "http://localhost",
          wsBaseUrl: "ws://localhost",
          bootstrapToken: "token",
        },
      ],
    } as unknown as DesktopBridge;
    let asked = 0;
    __setPrimaryHttpRunnerForTests((effect) => {
      asked += 1;
      if (asked === 1) return testApi.run(effect);
      const request = HttpClientRequest.post("http://localhost/api/auth/browser-session");
      return Promise.reject(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.StatusCodeError({
            request,
            response: HttpClientResponse.fromWeb(request, new Response(null, { status })),
          }),
        }),
      );
    });
    const { resolveInitialServerAuthGateState } = await import("./environments/primary");
    const gate = await resolveInitialServerAuthGateState();
    expect(gate).toMatchObject({ status: "requires-auth" });
    expect("refused" in gate).toBe(refused);
  });

  it.each([
    ["says that it is still signed out", true],
    ["no longer answers", false],
  ])("after the exchange the server %s", async (_, refused) => {
    const testApi = await installAuthApi({
      session: () => unauthenticatedSession(DESKTOP_AUTH),
      browserSession: () => Effect.succeed(browserSession(["orchestration:read"])),
    });
    const testWindow = installTestBrowser("http://localhost/");
    testWindow.desktopBridge = {
      getLocalEnvironmentBearerToken: async () => "token",
      getLocalEnvironmentBootstraps: () => [{ id: "primary", bootstrapToken: "token" }],
    } as unknown as DesktopBridge;
    let asked = 0;
    __setPrimaryHttpRunnerForTests((effect) => {
      asked += 1;
      if (refused || asked <= 2) return testApi.run(effect);
      const request = HttpClientRequest.get("http://localhost/api/auth/session");
      return Promise.reject(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause: new TypeError("Failed") }),
        }),
      );
    });
    const { resolveInitialServerAuthGateState } = await import("./environments/primary");
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const [gate] = await Promise.all([
      resolveInitialServerAuthGateState(),
      vi.advanceTimersByTimeAsync(20_000),
    ]);
    expect(gate).toMatchObject({ status: "requires-auth" });
    expect("refused" in gate).toBe(refused);
  });

  it("ends a question that nobody answers, and asks anew the next time", async () => {
    let asked = 0;
    let isAborted = false;
    const testApi = await installEnvironmentHttpTest({
      session: () => {
        asked += 1;
        if (asked > 1) return Effect.succeed(authenticatedSession(DESKTOP_AUTH));
        // The server has taken the connection and says nothing.
        return Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => (isAborted = true))));
      },
    });
    disposeHttpTest = testApi.dispose;
    const { resolveInitialServerAuthGateState } = await import("./environments/primary");
    const { isRefusal, SIGN_IN_ANSWER_TIMEOUT_MS } = await import("./environments/primary/auth");
    vi.useFakeTimers();
    const first = resolveInitialServerAuthGateState().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(SIGN_IN_ANSWER_TIMEOUT_MS - 1);
    expect(isAborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const failure = await first;
    expect(failure).toMatchObject({ _tag: "PrimaryEnvironmentRequestError" });
    expect(isRefusal(failure)).toBe(false);
    await expect(resolveInitialServerAuthGateState()).resolves.toEqual({ status: "authenticated" });
  });

  it("waits for the answer to a pairing code however long it takes, as the code works once", async () => {
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const testApi = await installAuthApi({
      session: () => authenticatedSession(LOOPBACK_AUTH),
      browserSession: () =>
        Effect.promise(() => answered).pipe(Effect.as(browserSession(["orchestration:read"]))),
    });
    const { submitServerAuthCredential } = await import("./environments/primary");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const done = submitServerAuthCredential("pairing-code");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    answer();
    await expect(done).resolves.toBeUndefined();
    expect(testApi.calls.browserSession).toEqual([{ credential: "pairing-code" }]);
  });

  it("strips a pairing token from the location hash", async () => {
    const testWindow = installTestBrowser("http://localhost/#token=pairing-token");
    const { stripPairingTokenFromUrl } = await import("./environments/primary");

    stripPairingTokenFromUrl();
    expect(testWindow.location.hash).toBe("");
    expect(testWindow.location.searchParams.get("token")).toBeNull();
  });

  it.each([
    { suffix: "#token=replacement-token", cached: false },
    { suffix: "#token=replacement-token", cached: true },
    { suffix: "?token=replacement-token", cached: true },
    { suffix: "/#token=replacement-token", cached: true },
  ])(
    "re-pairs an authenticated browser with $suffix when cached=$cached",
    async ({ suffix, cached }) => {
      let scopes: AuthBrowserSessionResult["scopes"] = ["orchestration:read"];
      const testApi = await installAuthApi({
        session: () => ({ ...authenticatedSession(LOOPBACK_AUTH), scopes }),
        browserSession: () =>
          Effect.sync(() => {
            scopes = ["orchestration:read", "orchestration:operate"];
            return browserSession(scopes);
          }),
      });
      const testWindow = installTestBrowser("http://localhost/");
      const {
        resolveInitialServerAuthGateState,
        peekPairingTokenFromUrl,
        stripPairingTokenFromUrl,
        submitServerAuthCredential,
      } = await import("./environments/primary");
      const { fetchSessionState } = await import("./environments/primary/auth");

      if (cached) {
        await expect(resolveInitialServerAuthGateState()).resolves.toEqual({
          status: "authenticated",
        });
      }

      testWindow.location = new URL(`http://localhost/pair${suffix}`);
      await expect(resolveInitialServerAuthGateState()).resolves.toEqual({
        status: "requires-auth",
        auth: LOOPBACK_AUTH,
      });
      expect(testApi.calls.browserSession).toEqual([]);

      const token = peekPairingTokenFromUrl();
      stripPairingTokenFromUrl();
      expect(token).toBe("replacement-token");
      await submitServerAuthCredential(token!);

      expect(testApi.calls.browserSession).toEqual([{ credential: "replacement-token" }]);
      await expect(fetchSessionState()).resolves.toMatchObject({
        authenticated: true,
        scopes: ["orchestration:read", "orchestration:operate"],
      });
      await expect(resolveInitialServerAuthGateState()).resolves.toEqual({
        status: "authenticated",
      });
    },
  );

  it.each([false, true])(
    "keeps rejected replacement pairing open when cached=%s",
    async (cached) => {
      const existingSession = {
        ...authenticatedSession(LOOPBACK_AUTH),
        scopes: ["orchestration:read"] as const,
      };
      const exchangeStarted = createSignal();
      const finishExchange = createSignal();
      const testApi = await installAuthApi({
        session: () => existingSession,
        browserSession: () =>
          Effect.gen(function* () {
            exchangeStarted.resolve();
            yield* Effect.promise(() => finishExchange.promise);
            return yield* new EnvironmentAuthInvalidError({
              code: "auth_invalid",
              reason: "invalid_credential",
              traceId: "trace-invalid-replacement",
            });
          }),
      });
      const testWindow = installTestBrowser("http://localhost/");
      const {
        resolveInitialServerAuthGateState,
        peekPairingTokenFromUrl,
        stripPairingTokenFromUrl,
        submitServerAuthCredential,
      } = await import("./environments/primary");
      const { fetchSessionState } = await import("./environments/primary/auth");
      if (cached) {
        await resolveInitialServerAuthGateState();
      }
      testWindow.location = new URL("http://localhost/pair#token=invalid-replacement");
      const history = createBrowserHistory({
        window: {
          get location() {
            return testWindow.location;
          },
          history: testWindow.history,
          addEventListener() {},
          removeEventListener() {},
        },
      });
      const gateLoads: Array<ReturnType<typeof resolveInitialServerAuthGateState>> = [];
      const unsubscribe = history.subscribe(() => {
        gateLoads.push(resolveInitialServerAuthGateState());
      });
      try {
        const requiresAuth = { status: "requires-auth", auth: LOOPBACK_AUTH };
        await expect(resolveInitialServerAuthGateState()).resolves.toEqual(requiresAuth);

        // Token removal synchronously reloads the TanStack auth gate via replaceState.
        const pairingHistoryState = history.location.state;
        const token = peekPairingTokenFromUrl();
        stripPairingTokenFromUrl();
        expect(history.location.state).toEqual(pairingHistoryState);
        expect(gateLoads).toHaveLength(1);
        await expect(gateLoads[0]).resolves.toEqual(requiresAuth);
        const rejected = expect(submitServerAuthCredential(token!)).rejects.toMatchObject({
          _tag: "PrimaryEnvironmentPairingCredentialRejectedError",
          message: PAIRING_CODE_REJECTED_MESSAGE,
        });
        await exchangeStarted.promise;
        await expect(resolveInitialServerAuthGateState()).resolves.toEqual(requiresAuth);
        finishExchange.resolve();
        await rejected;
        await expect(resolveInitialServerAuthGateState()).resolves.toEqual(requiresAuth);
        expect(testApi.calls.browserSession).toEqual([{ credential: "invalid-replacement" }]);
        await expect(fetchSessionState()).resolves.toEqual(existingSession);

        testWindow.history.replaceState({}, "", "/");
        await expect(gateLoads[1]).resolves.toEqual({ status: "authenticated" });
        testWindow.history.replaceState({}, "", "/pair");
        await expect(gateLoads[2]).resolves.toEqual({ status: "authenticated" });
      } finally {
        finishExchange.resolve();
        unsubscribe();
        history.destroy();
      }
    },
  );
});
