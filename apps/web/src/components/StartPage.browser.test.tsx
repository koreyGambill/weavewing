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
const laptop = (phase: string) => ({
  environmentId: "laptop",
  label: "Laptop",
  entry: { enabled: true },
  connection: { phase },
});

const testState = vi.hoisted(() => ({
  start: vi.fn(async () => true),
  environments: [] as Array<{
    environmentId: string;
    label: string;
    entry: { enabled: boolean };
    connection: { phase: string };
  }>,
  noPlace: false,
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
    defaultPlace: () =>
      testState.noPlace
        ? { kind: "none" }
        : { kind: "scratch", environmentId: env, unavailable: null },
    defaultPlaceLabel: () => null,
    startDefaultPlace: testState.start,
  })) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useAllEnvironmentShellsBootstrapped: () => true,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: testState.environments, isReady: true })) as never,
}));

import { slowSignInAtom } from "~/environments/primary/earlyStart";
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
  testState.environments = [];
  testState.noPlace = false;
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
    await vi.waitFor(() => expect(testState.start).toHaveBeenCalledWith({ unasked: true }));
    expect(screen.container.textContent).not.toContain("Choose a thread to read");
  });

  it.each([
    ["only says that it still tries", [], "Still trying."],
    [
      "also names the other computers",
      [laptop("offline")],
      "Still trying. Threads on your other computers show in the sidebar once those answer.",
    ],
  ])("%s while this computer's sign-in is slow", async (_, environments, text) => {
    setup([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    testState.environments = environments;
    appAtomRegistry.set(slowSignInAtom, "Windows");
    using _slow = { [Symbol.dispose]: () => appAtomRegistry.set(slowSignInAtom, null) };
    await using screen = await renderStartPage();
    await expect.element(screen.getByText("Windows isn't answering yet")).toBeVisible();
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
  });

  it.each([
    ["Laptop isn't answering", [laptop("offline")]],
    [
      "None of your computers is answering",
      [laptop("offline"), { ...laptop("offline"), environmentId: "desk", label: "Desk" }],
    ],
  ])("says %s instead of asking for a computer", async (title, environments) => {
    setup([]);
    testState.noPlace = true;
    testState.environments = environments;
    await using screen = await renderStartPage();
    await expect.element(screen.getByText(title)).toBeVisible();
    await expect
      .element(screen.getByText("Connect a computer to start a thread."))
      .not.toBeInTheDocument();
  });

  it("offers to connect a computer to somebody who has none", async () => {
    setup([]);
    testState.noPlace = true;
    await using screen = await renderStartPage();
    await expect.element(screen.getByText("Connect a computer to start a thread.")).toBeVisible();
  });
});
