import { RegistryContext } from "@effect/atom-react";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import {
  type AuthAccessStreamEvent,
  AuthSessionId,
  EnvironmentAuthorizationError,
  EnvironmentId,
} from "@t3tools/contracts";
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
const mocks = vi.hoisted(() => ({ subscribe: vi.fn() }));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  environmentConnectionAtom: () => connection,
  followStreamInEnvironment: (_environment: unknown, stream: unknown) => stream,
}));
vi.mock("@t3tools/client-runtime/rpc", () => ({ subscribeDynamic: mocks.subscribe }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: Atom.runtime(Layer.empty) }));
vi.mock("../../state/auth", () => ({
  authEnvironment: { accessChanges: () => oldAccess },
}));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => oldAccess },
  useEnvironmentScope: () => true,
  useEnvironmentScopeDenied: () => false,
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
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
          <EnvironmentClientsSection environmentId={EnvironmentId.make("fixture")} connected />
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
