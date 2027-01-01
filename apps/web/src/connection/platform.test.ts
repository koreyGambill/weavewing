import {
  AuthStandardClientScopes,
  EnvironmentId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopBridge,
  type DesktopSshEnvironmentBootstrap,
  type DesktopSshEnvironmentTarget,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { afterEach, vi } from "vite-plus/test";
import { ClientCapabilities, PlatformConnectionSource } from "@weave/client-runtime/platform";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type PlatformConnectionRegistration,
} from "@weave/client-runtime/connection";

import {
  canRetainCachedPlatformRegistrationAfterRefreshFailure,
  canReuseCachedPlatformRegistration,
  layer,
  isRejectedBootstrapCredentialError,
  isRejectedSecondaryBootstrap,
  nextRejectedSecondaryBootstrap,
  primaryRegistrationToRetainAfterTopologyRead,
  prepareDesktopSshEnvironment,
  provisionDesktopSshEnvironment,
  secondaryRegistrationsToRetainAfterTopologyRead,
} from "./platform.ts";
import { APP_VERSION } from "../branding.ts";
import { __resetDesktopPrimaryAuthForTests } from "../environments/primary/desktopAuth.ts";
import * as Runtime from "../lib/runtime.ts";

const TARGET: DesktopSshEnvironmentTarget = {
  alias: "devbox",
  hostname: "devbox.example.test",
  username: "developer",
  port: 22,
};

const SSH_BOOTSTRAP = {
  target: TARGET,
  httpBaseUrl: "http://127.0.0.1:3201/",
  wsBaseUrl: "ws://127.0.0.1:3201/",
  pairingToken: "abandoned-token",
};

function pendingSetup() {
  let resolve!: (bootstrap: DesktopSshEnvironmentBootstrap) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<DesktopSshEnvironmentBootstrap>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeBridge(
  calls: string[],
  options?: {
    readonly failDescriptor?: boolean;
    readonly savedTokenRejected?: boolean;
    readonly savedTokenPermissions?: ReadonlyArray<string>;
  },
): DesktopBridge {
  return {
    getClientPlatform: () => "linux",
    getLocalEnvironmentEnabled: () => true,
    ensureSshEnvironment: async (
      target: DesktopSshEnvironmentTarget,
      ensureOptions?: { issuePairingToken?: boolean },
    ) => {
      calls.push("ensure");
      return {
        target,
        httpBaseUrl: "http://127.0.0.1:3201/",
        wsBaseUrl: "ws://127.0.0.1:3201/",
        pairingToken: ensureOptions?.issuePairingToken === true ? "pairing-token" : null,
      };
    },
    disconnectSshEnvironment: async () => {
      calls.push("disconnect");
    },
    fetchSshSessionState: async () => {
      calls.push("session");
      return {
        authenticated: options?.savedTokenRejected !== true,
        permissions: options?.savedTokenPermissions ?? AuthStandardClientScopes,
      };
    },
    fetchSshEnvironmentDescriptor: async () => {
      calls.push("descriptor");
      if (options?.failDescriptor === true) {
        throw new Error("descriptor unavailable");
      }
      return {
        environmentId: EnvironmentId.make("environment-ssh"),
        label: "SSH environment",
        platform: {
          os: "linux",
          arch: "x64",
        },
        serverVersion: "0.0.0-test",
        capabilities: {
          repositoryIdentity: true,
        },
      };
    },
    bootstrapSshBearerSession: async () => {
      calls.push("token");
      return {
        access_token: "bearer-token",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
        expires_in: 3_600,
        scope: AuthStandardClientScopes.join(" "),
      };
    },
  } as unknown as DesktopBridge;
}

describe("desktop SSH pairing", () => {
  it.effect("does not consume the credential when adding a route to a different machine", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const error = yield* provisionDesktopSshEnvironment(
        makeBridge(calls),
        TARGET,
        EnvironmentId.make("some-other-machine"),
      ).pipe(Effect.flip);

      expect(error).toMatchObject({ reason: "configuration" });
      expect(calls).toEqual(["ensure", "descriptor"]);
    }),
  );

  it.effect("exchanges one setup credential after repeated interrupted provisions", () =>
    Effect.gen(function* () {
      const bridge = makeBridge([]);
      const setup = pendingSetup();
      const ensure = vi.spyOn(bridge, "ensureSshEnvironment").mockReturnValue(setup.promise);
      const exchange = vi.spyOn(bridge, "bootstrapSshBearerSession");
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const interrupted = yield* Effect.forkChild(
          provisionDesktopSshEnvironment(bridge, TARGET),
          { startImmediately: true },
        );
        yield* Fiber.interrupt(interrupted);
      }

      const retry = yield* Effect.forkChild(provisionDesktopSshEnvironment(bridge, TARGET), {
        startImmediately: true,
      });
      setup.resolve(SSH_BOOTSTRAP);
      const provisioned = yield* Fiber.join(retry);

      expect(provisioned.bearerToken).toBe("bearer-token");
      expect(ensure).toHaveBeenCalledExactlyOnceWith(TARGET, { issuePairingToken: true });
      expect(exchange).toHaveBeenCalledExactlyOnceWith(
        SSH_BOOTSTRAP.httpBaseUrl,
        "abandoned-token",
      );
    }),
  );

  it.effect("starts fresh after an abandoned setup settles in success or failure", () =>
    Effect.gen(function* () {
      for (const outcome of ["success", "failure"]) {
        const bridge = makeBridge([]);
        const setup = pendingSetup();
        const ensure = vi.spyOn(bridge, "ensureSshEnvironment").mockReturnValueOnce(setup.promise);
        const exchange = vi.spyOn(bridge, "bootstrapSshBearerSession");
        const interrupted = yield* Effect.forkChild(
          provisionDesktopSshEnvironment(bridge, TARGET),
          { startImmediately: true },
        );
        yield* Fiber.interrupt(interrupted);
        if (outcome === "success") setup.resolve(SSH_BOOTSTRAP);
        else setup.reject(new Error("remote launch failed"));
        yield* Effect.promise(() =>
          setup.promise.then(
            () => undefined,
            () => undefined,
          ),
        );

        const provisioned = yield* provisionDesktopSshEnvironment(bridge, TARGET);

        expect(provisioned.bearerToken).toBe("bearer-token");
        expect(ensure).toHaveBeenCalledTimes(2);
        expect(exchange).toHaveBeenCalledExactlyOnceWith(
          SSH_BOOTSTRAP.httpBaseUrl,
          "pairing-token",
        );
      }
    }),
  );

  it.effect("disconnect invalidates unfinished setup even before provision is interrupted", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const bridge = makeBridge(calls);
      const setup = pendingSetup();
      const ensure = vi.spyOn(bridge, "ensureSshEnvironment").mockReturnValueOnce(setup.promise);
      const exchange = vi.spyOn(bridge, "bootstrapSshBearerSession");
      vi.stubGlobal("window", { desktopBridge: bridge });
      const ssh = yield* ClientCapabilities.SshEnvironmentGateway.pipe(Effect.provide(layer));
      const interrupted = yield* Effect.forkChild(ssh.provision(TARGET), {
        startImmediately: true,
      });
      yield* ssh.disconnect(TARGET);
      yield* Fiber.interrupt(interrupted);

      const retry = yield* Effect.forkChild(ssh.provision(TARGET), { startImmediately: true });
      setup.resolve(SSH_BOOTSTRAP);
      const provisioned = yield* Fiber.join(retry);

      expect(provisioned.bearerToken).toBe("bearer-token");
      expect(ensure).toHaveBeenCalledTimes(2);
      expect(calls).toEqual(["disconnect", "ensure", "descriptor", "token"]);
      expect(exchange).toHaveBeenCalledExactlyOnceWith(SSH_BOOTSTRAP.httpBaseUrl, "pairing-token");
    }),
  );

  const failPairing = (serverVersion: string, message: string) => {
    const bridge = makeBridge([]);
    const fetchDescriptor = bridge.fetchSshEnvironmentDescriptor;
    vi.spyOn(bridge, "fetchSshEnvironmentDescriptor").mockImplementation(async (url) => ({
      ...(await fetchDescriptor(url)),
      serverVersion,
    }));
    vi.spyOn(bridge, "bootstrapSshBearerSession").mockRejectedValue(new Error(message));
    return provisionDesktopSshEnvironment(bridge, TARGET).pipe(Effect.flip);
  };
  const PAIRING_500 =
    "[ssh_http:500] SSH remote API request failed during bootstrap-bearer-session.";

  it.effect("blocks with both versions when a server on another build rejects pairing", () =>
    Effect.gen(function* () {
      const error = yield* failPairing("0.0.46-nightly.20261004.2652", PAIRING_500);

      expect(error).toBeInstanceOf(ConnectionBlockedError);
      expect(error.detail).toContain("0.0.46-nightly.20261004.2652");
      expect(error.detail).toContain(APP_VERSION);
    }),
  );

  it.effect("keeps retrying pairing failures that are not a version mismatch", () =>
    Effect.gen(function* () {
      expect(yield* failPairing(APP_VERSION, PAIRING_500)).toBeInstanceOf(ConnectionTransientError);
      expect(
        yield* failPairing(
          "0.0.46-nightly.20261004.2652",
          "SSH remote API request failed during bootstrap-bearer-session.",
        ),
      ).toBeInstanceOf(ConnectionTransientError);
    }),
  );

  const failSetup = (fetchError: string, diagnostic = "") => {
    const bridge = makeBridge([]);
    vi.spyOn(bridge, "ensureSshEnvironment").mockRejectedValue(
      new Error(
        `Error invoking remote method 'desktop:ensure-ssh-environment': SshCommandError: ${fetchError}\nCould not download weave 0.1.9 from https://github.com/koreyGambill/weavewing/releases/download/weavewing-v0.1.9/SHA256SUMS. If this host cannot reach it, install weave 0.1.9 from https://github.com/koreyGambill/weavewing/releases.\nNo running Weavewing desktop app was found in /home/me/.weave to connect to instead. Open the app on this host and retry.${diagnostic}`,
      ),
    );
    return provisionDesktopSshEnvironment(bridge, TARGET).pipe(Effect.flip);
  };

  it.effect(
    "retries on the long backoff, explaining the build is unpublished, when the launcher finds no release",
    () =>
      Effect.gen(function* () {
        const error = yield* failSetup(
          "curl: (22) The requested URL returned error: 404",
          "\nweave-ssh: release-not-found 0.1.9",
        );

        expect(error).toBeInstanceOf(ConnectionTransientError);
        expect(error.reason).toBe("release-unpublished");
        expect(error.detail).toBe(
          "This build of Weavewing (0.1.9) has no published server to install over SSH, and no running Weavewing was found on that computer. Open Weavewing there and retry, or connect with a link and code.",
        );
      }),
  );

  it.effect.each([
    ["the host could not reach", "curl: (6) Could not resolve host: github.com"],
    [
      "failed with 404 text but no 404 status",
      "curl: (6) Could not resolve host: error: 404.example",
    ],
    ["failed with a server error", "curl: (22) The requested URL returned error: 503"],
  ] as const)("keeps retrying a server download the host %s", ([, fetchError]) =>
    Effect.gen(function* () {
      const error = yield* failSetup(fetchError);
      expect(error).toBeInstanceOf(ConnectionTransientError);
      expect(error.reason).toBe("remote-unavailable");
    }),
  );

  it.effect("reconnects with the saved token while it holds every standard scope", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const bridge = makeBridge(calls);
      const ensure = vi.spyOn(bridge, "ensureSshEnvironment");
      const prepared = yield* prepareDesktopSshEnvironment(bridge, {
        target: TARGET,
        expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
        bearerToken: "saved-token",
        onReached: (httpBaseUrl) =>
          Effect.sync(() => {
            calls.push(`reached ${httpBaseUrl}`);
            return Option.none();
          }),
      });

      expect(prepared.bearerToken).toBe("saved-token");
      expect(ensure).toHaveBeenCalledExactlyOnceWith(TARGET, { issuePairingToken: false });
      expect(calls).toEqual([
        "ensure",
        "descriptor",
        `reached ${SSH_BOOTSTRAP.httpBaseUrl}`,
        "session",
      ]);
    }),
  );

  it.effect("does not send the saved token to a host that proved itself", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const bridge = makeBridge(calls);
      const session = yield* Effect.promise(() => bridge.fetchSshSessionState("", ""));
      calls.length = 0;

      const prepared = yield* prepareDesktopSshEnvironment(bridge, {
        target: TARGET,
        expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
        bearerToken: "saved-token",
        onReached: () => Effect.succeedSome(session),
      });

      expect(prepared.bearerToken).toBe("saved-token");
      expect(calls).toEqual(["ensure", "descriptor"]);
    }),
  );

  it.effect("pairs again when the host no longer accepts the saved token", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const prepared = yield* prepareDesktopSshEnvironment(
        makeBridge(calls, { savedTokenRejected: true }),
        {
          target: TARGET,
          expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
          bearerToken: "saved-token",
        },
      );

      expect(prepared.bearerToken).toBe("bearer-token");
      expect(calls).toEqual(["ensure", "descriptor", "session", "ensure", "descriptor", "token"]);
    }),
  );

  it.effect("pairs again when the saved token predates a standard scope", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const prepared = yield* prepareDesktopSshEnvironment(
        makeBridge(calls, {
          savedTokenPermissions: ["orchestration:read", "orchestration:operate"],
        }),
        {
          target: TARGET,
          expectedEnvironmentId: EnvironmentId.make("environment-ssh"),
          bearerToken: "saved-token",
        },
      );

      expect(prepared.bearerToken).toBe("bearer-token");
      expect(calls).toEqual(["ensure", "descriptor", "session", "ensure", "descriptor", "token"]);
    }),
  );

  it.effect("stops before sending the saved token or pairing on a different machine", () =>
    Effect.gen(function* () {
      const calls: string[] = [];

      const error = yield* prepareDesktopSshEnvironment(makeBridge(calls), {
        target: TARGET,
        expectedEnvironmentId: EnvironmentId.make("some-other-machine"),
        bearerToken: "saved-token",
      }).pipe(Effect.flip);

      expect(error).toMatchObject({ reason: "configuration" });
      expect(calls).toEqual(["ensure", "descriptor"]);
    }),
  );
});

describe("desktop-local bearer cache", () => {
  const registration = {} as never;

  it("retains only unexpired secondaries after a topology read failure", () => {
    const valid = {
      expiresAtEpochMs: 20_000,
      signature: "valid-secondary",
      registration,
      refreshAtEpochMs: 15_000,
    };
    const previous = new Map([
      ["valid-secondary", valid],
      [
        "expired-secondary",
        {
          expiresAtEpochMs: 10_000,
          signature: "expired-secondary",
          registration,
          refreshAtEpochMs: 5_000,
        },
      ],
    ]);

    expect(
      secondaryRegistrationsToRetainAfterTopologyRead(
        previous,
        { _tag: "Failure", cause: new Error("IPC unavailable") },
        10_000,
      ),
    ).toEqual(new Map([["valid-secondary", valid]]));
  });

  it("treats a successful empty topology as authoritative removal", () => {
    const previous = new Map([
      [
        "secondary",
        {
          expiresAtEpochMs: 20_000,
          signature: "secondary",
          registration,
          refreshAtEpochMs: 15_000,
        },
      ],
    ]);

    expect(
      secondaryRegistrationsToRetainAfterTopologyRead(
        previous,
        { _tag: "Success", bootstraps: [] },
        10_000,
      ),
    ).toEqual(new Map());
  });
});

describe("rejected desktop-local bootstrap tokens", () => {
  it("retries at once when the token or endpoint changes", () => {
    const rejected = nextRejectedSecondaryBootstrap(undefined, "http://a|ws://a|old-token", 0);

    expect(isRejectedSecondaryBootstrap(rejected, "http://a|ws://a|new-token", 1)).toBe(false);
    expect(isRejectedSecondaryBootstrap(rejected, "http://b|ws://b|old-token", 1)).toBe(false);
    expect(isRejectedSecondaryBootstrap(undefined, "http://a|ws://a|old-token", 1)).toBe(false);
    expect(nextRejectedSecondaryBootstrap(rejected, "http://a|ws://a|new-token", 1).delayMs).toBe(
      60_000,
    );
  });

  // regression: #16273 a rejected desktop-local credential was retried every poll
  it("treats only credential rejections as a dead credential", () => {
    for (const reason of ["authentication", "session-expired"] as const) {
      expect(
        isRejectedBootstrapCredentialError(
          new ConnectionBlockedError({ reason, detail: "invalid" }),
        ),
      ).toBe(true);
    }
    expect(
      isRejectedBootstrapCredentialError(
        new ConnectionTransientError({ reason: "endpoint-unavailable", detail: "booting" }),
      ),
    ).toBe(false);
  });
});

describe("desktop-local bearer cache across token changes", () => {
  it("keeps a live bearer when only the bootstrap token rotates", () => {
    const cached = {
      signature: "http://a|ws://a",
      registration: {} as never,
      expiresAtEpochMs: 20_000,
      refreshAtEpochMs: 15_000,
    };

    expect(canReuseCachedPlatformRegistration(cached, "http://a|ws://a", 10_000)).toBe(true);
    expect(
      canRetainCachedPlatformRegistrationAfterRefreshFailure(cached, "http://a|ws://a", 16_000),
    ).toBe(true);
    expect(canReuseCachedPlatformRegistration(cached, "http://b|ws://b", 10_000)).toBe(false);
  });
});

describe("primary topology cache", () => {
  const registration = {} as never;
  const cached = {
    signature: "primary|http://127.0.0.1:3773/|ws://127.0.0.1:3773/",
    registration,
  };
  const previous = new Map([[PRIMARY_LOCAL_ENVIRONMENT_ID, cached]]);

  it("retains the cached primary after a transient topology read failure", () => {
    expect(
      primaryRegistrationToRetainAfterTopologyRead(previous, {
        _tag: "Failure",
        cause: new Error("IPC unavailable"),
      }),
    ).toBe(cached);
  });
});

let own: () => Promise<Response>;
let wsl: () => Promise<Response>;
/** One for all tests, as the HTTP client keeps the first it finds. */
async function fetchLocal(input: Request | URL | string) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.pathname === "/oauth/token")
    return Response.json({
      access_token: "bearer-token",
      issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
      token_type: "Bearer",
      expires_in: 3600,
      scope: AuthStandardClientScopes.join(" "),
    });
  return url.port === "3201" ? own() : wsl();
}

/** The desktop app with this computer and WSL. `own` answers for this computer. */
function setUpLocalComputers(options: {
  readonly token?: () => Promise<string | null>;
  readonly own?: () => Promise<Response>;
  readonly wsl?: () => Promise<Response>;
}) {
  const machine = (id: string, port: number) => ({
    id,
    label: id,
    httpBaseUrl: `http://127.0.0.1:${port}/`,
    wsBaseUrl: `ws://127.0.0.1:${port}/`,
    bootstrapToken: "token",
  });
  __resetDesktopPrimaryAuthForTests();
  let listener: (() => void) | null = null;
  vi.stubGlobal("window", {
    location: new URL("http://localhost/"),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    desktopBridge: {
      getClientPlatform: () => "win32",
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [
        machine(PRIMARY_LOCAL_ENVIRONMENT_ID, 3201),
        machine("wsl:Ubuntu", 3202),
      ],
      getLocalEnvironmentBearerToken: options.token ?? (async () => "token"),
      onLocalEnvironmentReady: (next: () => void) => {
        listener = next;
        return () => {};
      },
    },
  });
  own = options.own ?? (async () => describes("3201"));
  wsl = options.wsl ?? (async () => describes("3202"));
  vi.stubGlobal("fetch", fetchLocal);
  return {
    reportReady: () =>
      vi.waitFor(() => {
        expect(listener).not.toBeNull();
        listener?.();
      }),
  };
}

const describes = (name: string) =>
  Response.json({
    environmentId: `environment-${name}`,
    label: name,
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    capabilities: { repositoryIdentity: true },
  });

const localComputers = PlatformConnectionSource.PlatformConnectionSource.pipe(
  Effect.map(({ registrations }) => registrations),
  Effect.provide(layer.pipe(Layer.provide(Runtime.layer))),
);
const idsOf = (all: ReadonlyArray<{ readonly target: { readonly environmentId: string } }>) =>
  all.map(({ target }) => target.environmentId);

it.live.each([
  ["has not come yet", () => new Promise<string>(() => {})],
  ["could not be had", () => Promise.reject(new Error("The backend stopped."))],
])("finds this computer and WSL while the token of this computer %s", ([, token]) =>
  Effect.gen(function* () {
    setUpLocalComputers({ token: token as () => Promise<string | null> });
    const found = yield* (yield* localComputers).pipe(
      Stream.map(idsOf),
      Stream.filter((ids) => ids.length === 2),
      Stream.runHead,
    );
    expect(Option.getOrNull(found)).toEqual(["environment-3201", "environment-3202"]);
  }),
);

it.live("asks this computer again when its server is ready, and leaves WSL alone", () =>
  Effect.gen(function* () {
    // Another server is on the address first; then nobody; then this computer's own.
    const answers = [
      async () => describes("other"),
      async () => new Response(null, { status: 503 }),
      async () => describes("own"),
    ];
    let asked = 0;
    const { reportReady } = setUpLocalComputers({
      own: () => answers[Math.min(asked++, answers.length - 1)]!(),
    });
    const lists = yield* Queue.unbounded<ReadonlyArray<PlatformConnectionRegistration>>();
    yield* (yield* localComputers).pipe(
      Stream.runForEach((all) => Queue.offer(lists, all)),
      Effect.forkScoped,
    );
    const first = yield* Queue.take(lists);
    expect(idsOf(first)).toEqual(["environment-other", "environment-3202"]);

    // Lists that say the same again leave every connection alone.
    const nextDifferent = (from: typeof first) =>
      Queue.take(lists).pipe(Effect.repeat({ until: (all) => !Equal.equals(all, from) }));
    yield* Effect.promise(reportReady);
    yield* Effect.promise(() => vi.waitFor(() => expect(asked).toBe(2)));
    yield* Effect.promise(reportReady);
    const last = yield* nextDifferent(first);
    expect(idsOf(last)).toEqual(["environment-own", "environment-3202"]);
    expect(last[1]).toBe(first[1]);

    const asks = asked;
    yield* Effect.promise(reportReady);
    yield* Effect.promise(() => vi.waitFor(() => expect(asked).toBeGreaterThan(asks)));
    yield* Effect.promise(reportReady);
    yield* Effect.promise(() => vi.waitFor(() => expect(asked).toBeGreaterThan(asks + 1)));
    expect((yield* Queue.takeAll(lists)).every((all) => Equal.equals(all, last))).toBe(true);
  }),
);

it.live("finds WSL while this computer takes the question who it is and never answers", () =>
  Effect.gen(function* () {
    let ownAsked = 0;
    let wslAsked = 0;
    const { reportReady } = setUpLocalComputers({
      own: async () => (ownAsked++ === 0 ? describes("3201") : new Promise(() => {})),
      wsl: async () => (wslAsked++ === 0 ? new Response(null, { status: 503 }) : describes("3202")),
    });
    const lists = yield* Queue.unbounded<ReadonlyArray<PlatformConnectionRegistration>>();
    yield* (yield* localComputers).pipe(
      Stream.runForEach((all) => Queue.offer(lists, all)),
      Effect.forkScoped,
    );
    expect(idsOf(yield* Queue.take(lists))).toEqual(["environment-3201"]);
    yield* Effect.promise(reportReady);
    expect(idsOf(yield* Queue.take(lists))).toEqual(["environment-3201", "environment-3202"]);
    // The question that nobody answers has begun, and WSL is there already.
    yield* Effect.promise(() => vi.waitFor(() => expect(ownAsked).toBe(2)));
  }),
);

it.live("finds WSL as soon as it is ready, also after its description has failed", () =>
  Effect.gen(function* () {
    let asked = 0;
    const { reportReady } = setUpLocalComputers({
      wsl: async () => (asked++ === 0 ? new Response(null, { status: 503 }) : describes("3202")),
    });
    const lists = yield* Queue.unbounded<ReadonlyArray<PlatformConnectionRegistration>>();
    yield* (yield* localComputers).pipe(
      Stream.runForEach((all) => Queue.offer(lists, all)),
      Effect.forkScoped,
    );
    const first = yield* Queue.take(lists);
    expect(idsOf(first)).toEqual(["environment-3201"]);
    yield* Effect.promise(reportReady);
    const next = yield* Queue.take(lists);
    expect(idsOf(next)).toEqual(["environment-3201", "environment-3202"]);
    expect(next[0]).toBe(first[0]);
  }),
);

it.live.each([
  ["was rejected", async () => null, "ConnectionBlockedError"],
  [
    "could not be had",
    () => Promise.reject(new Error("The backend stopped.")),
    "ConnectionTransientError",
  ],
])("reports a token of this computer that %s", ([, token, tag]) =>
  Effect.gen(function* () {
    setUpLocalComputers({ token: token as () => Promise<string | null> });
    const auth = yield* ClientCapabilities.PrimaryEnvironmentAuth.pipe(
      Effect.provide(layer.pipe(Layer.provide(Runtime.layer))),
    );
    // A blocked connection waits for the user or for new credentials; the other is tried again.
    const failure = yield* Effect.flip(auth.bearerToken);
    expect(failure._tag).toBe(tag);
    // Pairing cannot help here, only the desktop app itself.
    if (tag === "ConnectionBlockedError") expect(failure.hop).toBe("device");
    // The desktop app may have a good one the next time.
    window.desktopBridge!.getLocalEnvironmentBearerToken = async () => "token";
    expect(Option.getOrNull(yield* auth.bearerToken)).toBe("token");
  }),
);
