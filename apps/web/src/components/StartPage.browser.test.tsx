import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  EnvironmentId,
} from "@weave/contracts";
import { AsyncResult, type Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const env = EnvironmentId.make("reader");

const testState = vi.hoisted(() => ({
  start: vi.fn(async () => true),
  sessions: null as unknown as (
    environmentId: EnvironmentId,
  ) => Atom.Writable<AsyncResult.AsyncResult<AuthSessionState, unknown>>,
}));

// Both the web session atoms and the command permissions read this family.
vi.mock(import("@weave/client-runtime/state/session"), async (original) => {
  const actual = await original();
  const { Atom: AtomModule, AsyncResult: Result } = await import("effect/reactivity");
  const sessions = AtomModule.family((_id: EnvironmentId) =>
    AtomModule.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(Result.initial()),
  );
  testState.sessions = sessions;
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: sessions,
    })) as never,
  };
});
vi.mock(import("~/hooks/useScratchProject"), async (original) => ({
  ...(await original()),
  useScratchProject: (() => ({
    defaultPlace: () => ({ kind: "scratch", environmentId: env, unavailable: null }),
    startDefaultPlace: testState.start,
  })) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useAllEnvironmentShellsBootstrapped: () => true,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [], isReady: true })) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { StartPage } from "./StartPage";

const renderStartPage = () =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <StartPage />
    </RegistryContext.Provider>,
  );

function setup(scopes: NonNullable<AuthSessionState["permissions"]>) {
  testState.start.mockClear();
  appAtomRegistry.set(
    testState.sessions(env),
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes,
      permissions: scopes,
    }),
  );
}

describe("StartPage", () => {
  it("tells a read-only connection to pick a thread and never starts a draft", async () => {
    setup([AuthOrchestrationReadScope]);
    await using screen = await renderStartPage();
    await expect.element(screen.getByText("Choose a thread to read")).toBeVisible();
    await act(() => undefined);
    expect(testState.start).not.toHaveBeenCalled();
  });

  it("starts a draft where the connection may create threads", async () => {
    setup([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    await using screen = await renderStartPage();
    await vi.waitFor(() => expect(testState.start).toHaveBeenCalledWith({ replace: true }));
    expect(screen.container.textContent).not.toContain("Choose a thread to read");
  });
});
