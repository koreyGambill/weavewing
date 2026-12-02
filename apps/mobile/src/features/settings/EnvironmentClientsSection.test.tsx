import { RegistryContext } from "@effect/atom-react";
import { recordServerClock } from "@t3tools/client-runtime/clock";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import {
  AuthAccessReadScope,
  type AuthAccessStreamEvent,
  AuthAccessWriteScope,
  type AuthClientSession,
  AuthDiagnosticsReadScope,
  type AuthEnvironmentScope,
  type AuthPairingLink,
  AuthSessionId,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  AuthTerminalReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Connection = readonly [{ readonly phase: "connected" }, Option.Option<RpcSession>];
const connection = Atom.make<AsyncResult.AsyncResult<Connection>>(AsyncResult.initial()).pipe(
  Atom.keepAlive,
);
const oldAccess = Atom.make<AsyncResult.AsyncResult<AuthAccessStreamEvent>>(
  AsyncResult.initial(),
).pipe(Atom.keepAlive);
type SessionGrant = { readonly authenticated: true; readonly permissions: AuthEnvironmentScope[] };
const sessionState = Atom.make<AsyncResult.AsyncResult<SessionGrant>>(AsyncResult.initial()).pipe(
  Atom.keepAlive,
);
type ConfirmRequest = {
  readonly title: string;
  readonly message: string;
  readonly confirmText: string;
  onCancel?(): void;
  onConfirm(): void;
};
const serverConfig = Atom.make<{ readonly managedPolicy?: ManagedPolicySummary } | null>(null).pipe(
  Atom.keepAlive,
);
const mocks = vi.hoisted(() => ({
  createCommand: {},
  subscribe: vi.fn(),
  revoke: vi.fn(),
  create: vi.fn(),
  copy: vi.fn(),
  confirm: vi.fn<(request: ConfirmRequest) => void>(),
  alert: vi.fn(),
  focused: true,
}));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  environmentConnectionAtom: () => connection,
  followStreamInEnvironment: (_environment: unknown, stream: unknown) => stream,
}));
vi.mock("@t3tools/client-runtime/rpc", () => ({ subscribeDynamic: mocks.subscribe }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: Atom.runtime(Layer.empty) }));
vi.mock("../../state/auth", () => ({
  authEnvironment: {
    accessChanges: () => oldAccess,
    revokeClient: {},
    revokeOtherClients: {},
    revokePairingLink: {},
    createPairingCredential: mocks.createCommand,
  },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => serverConfig },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.copy }));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => sessionState },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === mocks.createCommand ? mocks.create : mocks.revoke,
}));
vi.mock("../../components/ui/Dialog", () => ({ confirm: mocks.confirm, alert: mocks.alert }));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled || props.loading}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({ isFocused: () => mocks.focused }),
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: (props: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={props.label}
      disabled={props.disabled || props.loading}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: {
    label: string;
    description?: string;
    selected: boolean;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      role="radio"
      aria-label={props.label}
      aria-checked={props.selected}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label} {props.description}
    </button>
  ),
}));
vi.mock("../../components/StatusPill", () => ({
  StatusPill: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

import { EnvironmentClientsSection } from "./EnvironmentClientsSection";

const clientSnapshot: AuthAccessStreamEvent = {
  version: 1,
  revision: 1,
  type: "snapshot",
  payload: {
    pairingLinks: [],
    clientSessions: [
      {
        sessionId: AuthSessionId.make("fixture-phone"),
        subject: "fixture",
        scopes: ["access:read"],
        method: "bearer-access-token",
        client: { deviceType: "mobile" },
        issuedAt: DateTime.makeUnsafe(0),
        expiresAt: DateTime.makeUnsafe(1),
        lastConnectedAt: null,
        connected: true,
        current: true,
      },
    ],
  },
};

it("waits for the new route's access decision and recovers from its denial on the next route", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const first = {} as RpcSession;
  const limited = {} as RpcSession;
  const restored = {} as RpcSession;
  let current = first;
  const denied = Promise.withResolvers<void>();
  mocks.subscribe.mockImplementation(
    (_method: unknown, makeInput: (session: RpcSession) => Effect.Effect<unknown>) => {
      const transport = current;
      return Stream.unwrap(
        makeInput(transport).pipe(
          Effect.as(
            transport === limited
              ? Stream.fromEffect(Effect.promise(() => denied.promise)).pipe(
                  Stream.flatMap(() =>
                    Stream.fail(
                      new EnvironmentAuthorizationError({
                        requiredScope: "access:read",
                        message: "denied",
                      }),
                    ),
                  ),
                )
              : Stream.succeed(clientSnapshot).pipe(Stream.concat(Stream.never)),
          ),
        ),
      );
    },
  );
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const connect = (transport: RpcSession) => {
    current = transport;
    registry.set(connection, AsyncResult.success([{ phase: "connected" }, Option.some(transport)]));
  };

  try {
    connect(first);
    registry.set(oldAccess, AsyncResult.success(clientSnapshot));
    await act(() =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <EnvironmentClientsSection
            environmentId={EnvironmentId.make("fixture")}
            environmentLabel="Fixture host"
            connected
          />
        </RegistryContext.Provider>,
      ),
    );
    await act(() => container.querySelector("button")?.click());
    await vi.waitFor(() => expect(container.textContent).toContain("This device"));

    await act(() => connect(limited));
    expect(container.textContent).not.toContain("This device");
    expect(container.textContent).toContain("Loading clients");

    await act(() => denied.resolve());
    await vi.waitFor(() => expect(container.textContent).toContain("does not have permission"));

    await act(() => connect(restored));
    await vi.waitFor(() => expect(container.textContent).toContain("This device"));
  } finally {
    await act(() => root.unmount());
    registry.dispose();
  }
});

const phone: AuthClientSession = {
  sessionId: AuthSessionId.make("fixture-phone"),
  subject: "fixture",
  scopes: ["access:read"],
  method: "bearer-access-token",
  client: { deviceType: "mobile" },
  issuedAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(1),
  lastConnectedAt: null,
  connected: true,
  current: true,
};
const desktop: AuthClientSession = {
  ...phone,
  sessionId: AuthSessionId.make("fixture-desktop"),
  client: { deviceType: "desktop", browser: "Safari", os: "macOS", ipAddress: "192.0.2.10" },
  connected: false,
  current: false,
};
const clientsSnapshot = (
  clientSessions: ReadonlyArray<AuthClientSession>,
  pairingLinks: ReadonlyArray<AuthPairingLink> = [],
): AuthAccessStreamEvent => ({
  version: 1,
  revision: 1,
  type: "snapshot",
  payload: { pairingLinks, clientSessions },
});
const LINK_EXPIRES_MS = Date.parse("2100-01-01T00:00:00.000Z");
const fullLink: AuthPairingLink = {
  id: "fixture-link-full",
  scopes: [],
  permissions: [...AuthStandardClientScopes],
  subject: "one-time-token",
  label: "Fixture invite 192.0.2.20",
  createdAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(LINK_EXPIRES_MS),
};
const connectLink: AuthPairingLink = {
  ...fullLink,
  id: "fixture-link-connect",
  connectDeviceRequest: { verificationCode: "ABCD-EFGH" },
};
const expiredLink: AuthPairingLink = {
  ...fullLink,
  id: "fixture-link-expired",
  expiresAt: DateTime.makeUnsafe(1),
};
const grant = (...permissions: AuthEnvironmentScope[]) =>
  AsyncResult.success<SessionGrant>({ authenticated: true, permissions });
const revalidating = (...permissions: AuthEnvironmentScope[]) =>
  AsyncResult.success<SessionGrant>({ authenticated: true, permissions }, { waiting: true });

async function renderClients(pairingLinks: ReadonlyArray<AuthPairingLink> = []) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.revoke.mockReset();
  mocks.create.mockReset();
  mocks.copy.mockReset();
  mocks.confirm.mockReset();
  mocks.alert.mockReset();
  mocks.focused = true;
  mocks.subscribe.mockClear();
  // Each transport replays its own snapshot, then whatever the test pushes.
  const later = new Map<RpcSession, PromiseWithResolvers<AuthAccessStreamEvent>>();
  mocks.subscribe.mockImplementation(
    (_method: unknown, makeInput: (session: RpcSession) => Effect.Effect<unknown>) => {
      const transport = current;
      const next = Promise.withResolvers<AuthAccessStreamEvent>();
      later.set(transport, next);
      return Stream.unwrap(
        makeInput(transport).pipe(
          Effect.as(
            Stream.succeed(clientsSnapshot([phone, desktop], pairingLinks)).pipe(
              Stream.concat(Stream.fromEffect(Effect.promise(() => next.promise))),
              Stream.concat(Stream.never),
            ),
          ),
        ),
      );
    },
  );
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  let current = {} as RpcSession;
  const connect = (transport: RpcSession) => {
    current = transport;
    registry.set(connection, AsyncResult.success([{ phase: "connected" }, Option.some(transport)]));
  };
  connect(current);
  registry.set(serverConfig, {});
  registry.set(sessionState, grant(AuthAccessReadScope, AuthAccessWriteScope));
  await act(() =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <EnvironmentClientsSection
          environmentId={EnvironmentId.make("fixture")}
          environmentLabel="Fixture host"
          connected
        />
      </RegistryContext.Provider>,
    ),
  );
  await act(() => container.querySelector("button")?.click());
  await vi.waitFor(() => expect(container.textContent).toContain("Safari on macOS"));
  const revokeButton = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Revoke Safari on macOS"]');
  const linkRevokeButtons = () =>
    container.querySelectorAll<HTMLButtonElement>('button[aria-label$="pairing link"]');
  const confirmAfter = async (press: () => void): Promise<ConfirmRequest> => {
    await act(press);
    const request = mocks.confirm.mock.lastCall?.[0];
    if (request === undefined) throw new Error("No confirmation was shown.");
    return request;
  };
  const requestRevoke = () => confirmAfter(() => revokeButton()?.click());
  const requestLinkRevoke = () => confirmAfter(() => linkRevokeButtons()[0]?.click());
  const signOutButton = () =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Sign out everyone else…",
    ) ?? null;
  const requestSignOut = () => confirmAfter(() => signOutButton()?.click());
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const press = (label: string) => act(() => button(label)?.click());
  const choices = () =>
    [...container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].map((choice) => ({
      label: choice.getAttribute("aria-label"),
      checked: choice.getAttribute("aria-checked") === "true",
    }));
  return {
    registry,
    container,
    connect,
    transport: () => current,
    currentTransport: () => current,
    signOutButton,
    requestSignOut,
    revokeButton,
    requestRevoke,
    linkRevokeButtons,
    requestLinkRevoke,
    button,
    press,
    choices,
    push: (event: AuthAccessStreamEvent) => later.get(current)?.resolve(event),
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      registry.dispose();
    },
  };
}

it("offers revoke only on another client while this connection may manage access", async () => {
  await using view = await renderClients();
  expect(view.revokeButton()).not.toBeNull();
  expect(view.container.querySelectorAll('button[aria-label^="Revoke"]')).toHaveLength(1);

  await act(() => view.registry.set(sessionState, grant(AuthAccessReadScope)));
  expect(view.revokeButton()).toBeNull();

  await act(() => view.registry.set(sessionState, revalidating(AuthAccessWriteScope)));
  expect(view.revokeButton()).toBeNull();
});

it("names the client and environment and sends one revoke for a repeated confirmation", async () => {
  await using view = await renderClients();
  mocks.revoke.mockResolvedValue(AsyncResult.success({ revoked: true }));
  const request = await view.requestRevoke();
  expect(request.title).toBe("Revoke Safari on macOS?");
  expect(request.message).toContain("Fixture host");
  expect(request.message).toContain("must pair again");
  expect(request.message).not.toContain("fixture-desktop");
  expect(request.message).not.toContain("192.0.2.10");

  await act(() => {
    request.onConfirm();
    request.onConfirm();
  });
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
  expect(mocks.revoke).toHaveBeenCalledWith({
    environmentId: EnvironmentId.make("fixture"),
    input: { sessionId: desktop.sessionId },
  });
  expect(mocks.alert).not.toHaveBeenCalled();
});

it("sends nothing from a confirmation another one replaced", async () => {
  await using view = await renderClients();
  const stale = await view.requestRevoke();
  await view.requestRevoke();
  await act(() => stale.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("retires a canceled confirmation", async () => {
  await using view = await renderClients();
  mocks.revoke.mockResolvedValue(AsyncResult.success({ revoked: true }));
  const request = await view.requestRevoke();
  await act(() => {
    request.onCancel?.();
    request.onConfirm();
  });
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("blocks another revoke while the first is pending across a list remount", async () => {
  await using view = await renderClients();
  const pending = Promise.withResolvers<AsyncResult.AsyncResult<{ revoked: boolean }>>();
  mocks.revoke
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(AsyncResult.success({ revoked: true }));
  const request = await view.requestRevoke();
  await act(() => request.onConfirm());
  expect(mocks.revoke).toHaveBeenCalledTimes(1);

  const toggleList = () => view.container.querySelector("button")?.click();
  await act(toggleList);
  expect(view.revokeButton()).toBeNull();
  await act(toggleList);
  await vi.waitFor(() => expect(view.revokeButton()?.disabled).toBe(true));
  await act(() => view.revokeButton()?.click());
  expect(mocks.confirm).toHaveBeenCalledTimes(1);
  expect(mocks.revoke).toHaveBeenCalledTimes(1);

  await act(() => pending.resolve(AsyncResult.success({ revoked: true })));
  expect(view.revokeButton()?.disabled).toBe(false);
  const next = await view.requestRevoke();
  await act(() => next.onConfirm());
  expect(mocks.revoke).toHaveBeenCalledTimes(2);
});

it("sends nothing once the screen loses focus", async () => {
  await using view = await renderClients();
  const request = await view.requestRevoke();
  mocks.focused = false;
  await act(() => request.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("sends nothing after the connection moves to another route", async () => {
  await using view = await renderClients();
  const request = await view.requestRevoke();
  await act(() => view.connect({} as RpcSession));
  await vi.waitFor(() => expect(view.revokeButton()).not.toBeNull());
  await act(() => request.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("sends nothing once the manage grant is gone or unsettled", async () => {
  await using view = await renderClients();
  const lost = await view.requestRevoke();
  await act(() => view.registry.set(sessionState, grant(AuthAccessReadScope)));
  await act(() => lost.onConfirm());

  await act(() => view.registry.set(sessionState, grant(AuthAccessWriteScope)));
  const unsettled = await view.requestRevoke();
  await act(() => view.registry.set(sessionState, revalidating(AuthAccessWriteScope)));
  await act(() => unsettled.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("sends nothing when the client left the list", async () => {
  await using view = await renderClients();
  const request = await view.requestRevoke();
  await act(() =>
    view.push({
      version: 1,
      revision: 2,
      type: "clientRemoved",
      payload: { sessionId: desktop.sessionId },
    }),
  );
  await vi.waitFor(() => expect(view.container.textContent).not.toContain("Safari on macOS"));
  await act(() => request.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("sends nothing when the chosen client is now this device", async () => {
  await using view = await renderClients();
  const request = await view.requestRevoke();
  await act(() => view.push(clientsSnapshot([{ ...desktop, current: true }])));
  await vi.waitFor(() => expect(view.revokeButton()).toBeNull());
  await act(() => request.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("reports a failed revoke with neutral copy", async () => {
  await using view = await renderClients();
  mocks.revoke.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("private detail"))));
  const request = await view.requestRevoke();
  await act(() => request.onConfirm());
  await vi.waitFor(() =>
    expect(mocks.alert).toHaveBeenCalledWith(
      "Could not revoke access",
      "Check the client list and try again.",
    ),
  );
  expect(view.revokeButton()?.disabled).toBe(false);
});

it("reads clients and unused links through one access subscription, leaving Connect requests to their prompt", async () => {
  await using view = await renderClients([connectLink, expiredLink, fullLink]);
  expect(mocks.subscribe).toHaveBeenCalledTimes(1);
  expect(view.container.textContent).toContain("Full access");
  expect(view.linkRevokeButtons()).toHaveLength(1);
  expect(view.container.textContent).not.toContain("Fixture invite");
  expect(view.container.textContent).not.toContain("fixture-link");

  await act(() => view.registry.set(sessionState, grant(AuthAccessReadScope)));
  expect(view.linkRevokeButtons()).toHaveLength(0);
  expect(view.container.textContent).toContain("Full access");
});

it("revokes the exact unused link once per confirmation without naming its label", async () => {
  await using view = await renderClients([fullLink]);
  mocks.revoke.mockResolvedValue(AsyncResult.success({ revoked: true }));
  const request = await view.requestLinkRevoke();
  expect(request.title).toBe("Revoke this pairing link?");
  expect(request.message).toContain("Fixture host");
  expect(request.message).not.toContain("Fixture invite");
  expect(request.message).not.toContain("192.0.2.20");

  await act(() => {
    request.onConfirm();
    request.onConfirm();
  });
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
  expect(mocks.revoke).toHaveBeenCalledWith({
    environmentId: EnvironmentId.make("fixture"),
    input: { id: fullLink.id },
  });
});

it.each([
  ["a Connect request", connectLink],
  ["a proof-bound Connect credential", { ...fullLink, subject: "cloud-connect" }],
  ["an internal startup credential", { ...fullLink, subject: "administrative-bootstrap" }],
])("sends no link revoke when the selected link is replaced by %s", async (_name, replacement) => {
  await using view = await renderClients([fullLink]);
  const request = await view.requestLinkRevoke();
  await act(() =>
    view.push({
      version: 1,
      revision: 2,
      type: "pairingLinkUpserted",
      payload: { ...replacement, id: fullLink.id },
    }),
  );
  await vi.waitFor(() => expect(view.linkRevokeButtons()).toHaveLength(0));
  await act(() => request.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("sends no link revoke once the link expired or the manage grant is gone", async () => {
  await using view = await renderClients([fullLink]);
  const lost = await view.requestLinkRevoke();
  await act(() => view.registry.set(sessionState, grant(AuthAccessReadScope)));
  await act(() => lost.onConfirm());

  await act(() => view.registry.set(sessionState, grant(AuthAccessWriteScope)));
  const expired = await view.requestLinkRevoke();
  const localNow = LINK_EXPIRES_MS - 60_000;
  using _now = vi.spyOn(Date, "now").mockReturnValue(localNow);
  const environmentId = EnvironmentId.make("fixture");
  recordServerClock(environmentId, {
    serverTimeMs: LINK_EXPIRES_MS,
    requestedAtMs: localNow,
    receivedAtMs: localNow,
  });
  using _clock = {
    [Symbol.dispose]: () =>
      recordServerClock(environmentId, {
        serverTimeMs: undefined,
        requestedAtMs: localNow,
        receivedAtMs: localNow,
      }),
  };
  mocks.revoke.mockResolvedValue(AsyncResult.success({ revoked: true }));
  await act(() => expired.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("offers to sign everyone else out only with a settled manage grant and another client", async () => {
  await using view = await renderClients();
  expect(view.signOutButton()).not.toBeNull();

  await act(() => view.registry.set(sessionState, grant(AuthAccessReadScope)));
  expect(view.signOutButton()).toBeNull();
  await act(() => view.registry.set(sessionState, revalidating(AuthAccessWriteScope)));
  expect(view.signOutButton()).toBeNull();

  await act(() => view.registry.set(sessionState, grant(AuthAccessWriteScope)));
  await act(() => view.push(clientsSnapshot([phone])));
  await vi.waitFor(() => expect(view.container.textContent).not.toContain("Safari on macOS"));
  expect(view.signOutButton()).toBeNull();
});

it("always confirms signing everyone else out, says what it leaves open, and sends once", async () => {
  await using view = await renderClients();
  mocks.revoke.mockResolvedValue(AsyncResult.success(1));
  const canceled = await view.requestSignOut();
  expect(canceled.title).toBe("Sign out everyone else?");
  expect(canceled.confirmText).toBe("Sign out");
  expect(canceled.message).toContain("Fixture host");
  expect(canceled.message).toContain("This device stays signed in");
  expect(canceled.message).toContain("unused pairing links still work");
  expect(canceled.message).toContain("Check Require approval for new devices on the host");
  await act(() => {
    canceled.onCancel?.();
    canceled.onConfirm();
  });
  expect(mocks.revoke).not.toHaveBeenCalled();

  const request = await view.requestSignOut();
  await act(() => {
    request.onConfirm();
    request.onConfirm();
  });
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
  expect(mocks.revoke).toHaveBeenCalledWith({
    environmentId: EnvironmentId.make("fixture"),
    input: { transport: view.transport() },
  });
});

it("holds one sign-out per environment across a list remount and blocks client revokes meanwhile", async () => {
  await using view = await renderClients();
  const pending = Promise.withResolvers<AsyncResult.AsyncResult<number>>();
  mocks.revoke.mockReturnValueOnce(pending.promise);
  const request = await view.requestSignOut();
  await act(() => request.onConfirm());

  const toggleList = () => view.container.querySelector("button")?.click();
  await act(toggleList);
  await act(toggleList);
  await vi.waitFor(() => expect(view.signOutButton()?.disabled).toBe(true));
  expect(view.revokeButton()?.disabled).toBe(true);
  await act(() => view.signOutButton()?.click());
  await act(() => view.revokeButton()?.click());
  expect(mocks.confirm).toHaveBeenCalledTimes(1);
  expect(mocks.revoke).toHaveBeenCalledTimes(1);

  await act(() => pending.resolve(AsyncResult.success(1)));
  expect(view.signOutButton()?.disabled).toBe(false);
});

it("sends no sign-out after the route is replaced, focus is lost, or nobody else is left", async () => {
  await using view = await renderClients();
  const replaced = await view.requestSignOut();
  await act(() => view.connect({} as RpcSession));
  await vi.waitFor(() => expect(view.signOutButton()).not.toBeNull());
  await act(() => replaced.onConfirm());

  const unfocused = await view.requestSignOut();
  mocks.focused = false;
  await act(() => unfocused.onConfirm());
  mocks.focused = true;

  const alone = await view.requestSignOut();
  await act(() => view.push(clientsSnapshot([phone])));
  await vi.waitFor(() => expect(view.signOutButton()).toBeNull());
  await act(() => alone.onConfirm());
  expect(mocks.revoke).not.toHaveBeenCalled();
});

it("reports a failed sign-out with neutral copy", async () => {
  await using view = await renderClients();
  mocks.revoke.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("private detail"))));
  const request = await view.requestSignOut();
  await act(() => request.onConfirm());
  await vi.waitFor(() =>
    expect(mocks.alert).toHaveBeenCalledWith(
      "Could not sign out the other clients",
      "Check the client list and try again.",
    ),
  );
  expect(view.signOutButton()?.disabled).toBe(false);
});

const CODE = "FIXTURE-CODE-7Q2M";
const issuedLink = { ...fullLink, id: "fixture-issued" };
const issuedCode = (id = "fixture-issued", expiresAtMs = LINK_EXPIRES_MS) =>
  AsyncResult.success({
    id,
    credential: CODE,
    expiresAt: DateTime.makeUnsafe(expiresAtMs),
  });

async function issueCode(view: Awaited<ReturnType<typeof renderClients>>) {
  await view.press("Create pairing code");
  await view.press("Create code");
  await vi.waitFor(() => expect(view.button("Copy pairing code")).not.toBeNull());
}

it("offers no pairing code without a settled manage grant, view access or remote clients", async () => {
  await using view = await renderClients();
  expect(view.button("Create pairing code")).toBeNull();

  await act(() =>
    view.registry.set(sessionState, grant(AuthAccessWriteScope, AuthFilesystemReadScope)),
  );
  expect(view.button("Create pairing code")).toBeNull();

  await act(() => view.registry.set(sessionState, grant(AuthOrchestrationReadScope)));
  expect(view.button("Create pairing code")).toBeNull();

  await act(() =>
    view.registry.set(sessionState, revalidating(AuthAccessWriteScope, AuthOrchestrationReadScope)),
  );
  expect(view.button("Create pairing code")).toBeNull();

  await act(() =>
    view.registry.set(sessionState, grant(AuthAccessWriteScope, AuthOrchestrationReadScope)),
  );
  expect(view.button("Create pairing code")).not.toBeNull();

  await act(() => view.registry.set(serverConfig, null));
  expect(view.button("Create pairing code")).toBeNull();

  await act(() =>
    view.registry.set(serverConfig, {
      managedPolicy: {
        organization: "Fixture Org",
        lockedSettings: [],
        limits: { clients: ["desktop"] },
      },
    }),
  );
  expect(view.button("Create pairing code")).toBeNull();
});

it("defaults to View only and sends exactly the view scopes this grant can delegate", async () => {
  await using view = await renderClients();
  await act(() =>
    view.registry.set(
      sessionState,
      grant(AuthAccessWriteScope, AuthOrchestrationReadScope, AuthTerminalReadScope),
    ),
  );
  mocks.create.mockResolvedValue(issuedCode());
  await view.press("Create pairing code");
  expect(view.choices()).toEqual([{ label: "View only", checked: true }]);
  expect(view.container.textContent).toContain("Read threads and terminal output");
  expect(view.container.textContent).not.toContain("files");

  await view.press("Create code");
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    environmentId: EnvironmentId.make("fixture"),
    input: {
      transport: view.currentTransport(),
      scopes: [AuthOrchestrationReadScope, AuthTerminalReadScope],
    },
  });
});

it("offers Full access only when every standard scope can be delegated, and sends them all", async () => {
  await using view = await renderClients();
  const missingOne = AuthStandardClientScopes.filter((scope) => scope !== AuthTerminalReadScope);
  await act(() => view.registry.set(sessionState, grant(...missingOne)));
  await view.press("Create pairing code");
  expect(view.choices().map((choice) => choice.label)).toEqual(["View only"]);

  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  expect(view.choices()).toEqual([
    { label: "View only", checked: true },
    { label: "Full access", checked: false },
  ]);
  mocks.create.mockResolvedValue(issuedCode());
  await view.press("Full access");
  await view.press("Create code");
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    environmentId: EnvironmentId.make("fixture"),
    input: { transport: view.currentTransport(), scopes: [...AuthStandardClientScopes] },
  });
});

it("sends View only as the full view set when the grant holds it", async () => {
  await using view = await renderClients();
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  mocks.create.mockResolvedValue(issuedCode());
  await issueCode(view);
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    environmentId: EnvironmentId.make("fixture"),
    input: {
      transport: view.currentTransport(),
      scopes: [
        AuthOrchestrationReadScope,
        AuthFilesystemReadScope,
        AuthDiagnosticsReadScope,
        AuthTerminalReadScope,
      ],
    },
  });
});

it("sends nothing once the screen loses focus before Create code", async () => {
  await using view = await renderClients();
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  await view.press("Create pairing code");
  mocks.focused = false;
  await view.press("Create code");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("sends one request at a time, even across a remount of the section", async () => {
  await using view = await renderClients();
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  const pending = Promise.withResolvers<ReturnType<typeof issuedCode>>();
  mocks.create.mockReturnValueOnce(pending.promise).mockResolvedValue(issuedCode());
  await view.press("Create pairing code");
  await act(() => {
    view.button("Create code")?.click();
    view.button("Create code")?.click();
  });
  expect(mocks.create).toHaveBeenCalledTimes(1);

  const toggleList = () => view.container.querySelector("button")?.click();
  await act(toggleList);
  await act(toggleList);
  await vi.waitFor(() => expect(view.button("Create pairing code")).not.toBeNull());
  await view.press("Create pairing code");
  expect(view.button("Create code")?.disabled).toBe(true);
  await view.press("Create code");
  expect(mocks.create).toHaveBeenCalledTimes(1);

  // The first reply belongs to the unmounted view, so it shows nothing here.
  await act(() => pending.resolve(issuedCode()));
  expect(view.container.textContent).not.toContain("pairing code ready");
  expect(view.button("Create code")?.disabled).toBe(false);
});

it("ignores a reply that arrives after Cancel or after the route changed", async () => {
  await using view = await renderClients();
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  const canceled = Promise.withResolvers<ReturnType<typeof issuedCode>>();
  mocks.create.mockReturnValueOnce(canceled.promise);
  await view.press("Create pairing code");
  await view.press("Create code");
  await view.press("Cancel");
  await act(() => canceled.resolve(issuedCode()));
  expect(view.container.textContent).not.toContain("pairing code ready");

  const moved = Promise.withResolvers<ReturnType<typeof issuedCode>>();
  mocks.create.mockReturnValueOnce(moved.promise);
  await view.press("Create pairing code");
  await view.press("Create code");
  await act(() => view.connect({} as RpcSession));
  await act(() => moved.resolve(issuedCode()));
  await vi.waitFor(() => expect(view.button("Create pairing code")).not.toBeNull());
  expect(view.container.textContent).not.toContain("pairing code ready");
});

it("reports a failed issue with neutral copy", async () => {
  await using view = await renderClients();
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  mocks.create.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("private detail"))));
  await view.press("Create pairing code");
  await view.press("Create code");
  await vi.waitFor(() =>
    expect(mocks.alert).toHaveBeenCalledWith(
      "Could not create a pairing code",
      "Check the list and try again.",
    ),
  );
});

it("never shows the code, copies it on request and drops it on Done", async () => {
  await using view = await renderClients([issuedLink]);
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  mocks.create.mockResolvedValue(issuedCode());
  await issueCode(view);
  expect(view.container.textContent).toContain("View only pairing code ready");
  expect(view.container.textContent).toContain("open Add environment");
  expect(view.container.textContent).toContain("Fixture host");
  expect(view.container.innerHTML).not.toContain(CODE);

  mocks.copy.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error(CODE));
  await view.press("Copy pairing code");
  expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(CODE, {
    android: { isSensitive: true },
    ios: { expiresAt: new Date(LINK_EXPIRES_MS) },
  });
  await vi.waitFor(() => expect(view.container.textContent).toContain("Copied"));
  await view.press("Copy pairing code");
  await vi.waitFor(() => expect(view.container.textContent).toContain("Could not copy the code"));
  expect(view.container.innerHTML).not.toContain(CODE);

  await view.press("Done");
  expect(view.container.textContent).not.toContain("pairing code ready");
  expect(view.button("Create pairing code")).not.toBeNull();
});

it("drops the code when the grant changes", async () => {
  await using view = await renderClients([issuedLink]);
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  mocks.create.mockResolvedValue(issuedCode());
  await issueCode(view);
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  expect(view.container.textContent).not.toContain("pairing code ready");
});

it("drops the code once its listed link is removed", async () => {
  await using view = await renderClients([fullLink]);
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  mocks.create.mockResolvedValue(issuedCode(fullLink.id));
  await issueCode(view);
  await act(() =>
    view.push({
      version: 1,
      revision: 2,
      type: "pairingLinkRemoved",
      payload: { id: fullLink.id },
    }),
  );
  await vi.waitFor(() => expect(view.container.textContent).not.toContain("pairing code ready"));
});

it("does not copy an issued code before the access stream confirms its link", async () => {
  await using view = await renderClients();
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  mocks.create.mockResolvedValue(issuedCode());
  await view.press("Create pairing code");
  await view.press("Create code");
  await view.press("Copy pairing code");
  expect(mocks.copy).not.toHaveBeenCalled();

  await act(() =>
    view.push({
      version: 1,
      revision: 2,
      type: "pairingLinkUpserted",
      payload: issuedLink,
    }),
  );
  await vi.waitFor(() => expect(view.button("Copy pairing code")?.disabled).toBe(false));
});

it("refuses to copy after expiry even before the next render", async () => {
  await using view = await renderClients([issuedLink]);
  await act(() => view.registry.set(sessionState, grant(...AuthStandardClientScopes)));
  mocks.create.mockResolvedValue(issuedCode());
  mocks.copy.mockResolvedValue(true);
  await issueCode(view);
  using _now = vi.spyOn(Date, "now").mockReturnValue(LINK_EXPIRES_MS);
  await view.press("Copy pairing code");
  expect(mocks.copy).not.toHaveBeenCalled();
  expect(view.container.textContent).not.toContain("pairing code ready");
});
