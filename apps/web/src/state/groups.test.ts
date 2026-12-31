import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@weave/client-runtime/connection";
import { isLastKnown } from "@weave/client-runtime/goals";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "@weave/client-runtime/state/shell";
import {
  AuthStandardClientScopes,
  type AuthSessionState,
  EnvironmentId,
  type GroupProjection,
} from "@weave/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { sidebarGroupProjectionsAtom } from "./groups";

const environmentId = EnvironmentId.make("local");
const atoms = vi.hoisted(() => ({
  session: null as unknown,
  shell: null as unknown,
  connection: null as unknown,
  refused: null as unknown,
}));
type SessionAtom = Atom.Writable<AsyncResult.AsyncResult<AuthSessionState, unknown>>;

vi.mock(import("./session"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  atoms.session = Atom.make(AsyncResult.initial());
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: () => atoms.session as never,
    },
  };
});
vi.mock(import("./shell"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  atoms.shell = Atom.make(null);
  return {
    ...actual,
    environmentShell: { ...actual.environmentShell, stateValueAtom: () => atoms.shell as never },
  };
});
vi.mock(import("../connection/catalog"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  atoms.connection = Atom.make(AsyncResult.initial());
  const catalog = { isReady: true, entries: new Map([["local", { enabled: true }]]) };
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: Atom.make(catalog) as never,
      stateAtom: () => atoms.connection as never,
    },
  };
});
vi.mock(import("./localSignIns"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  atoms.refused = Atom.make(false);
  return { ...actual, isRefusedAtom: (() => atoms.refused) as never };
});
vi.mock(import("./presentation"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      connectedEnvironmentIdsAtom: Atom.make([]) as never,
    },
  };
});

it("starts with the saved folders, last known once a try fails, and drops them for good once refused", () => {
  const savedGroups = {
    sequence: 1,
    groups: [{ name: "Planning", status: null }],
    memberships: [],
  } as unknown as GroupProjection;
  const registry = AtomRegistry.make();
  const session = atoms.session as SessionAtom;
  const shell = atoms.shell as Atom.Writable<EnvironmentShellState>;
  registry.set(shell, EMPTY_SHELL_STATE);
  registry.mount(sidebarGroupProjectionsAtom);
  const shown = () => registry.get(sidebarGroupProjectionsAtom).get(environmentId);
  expect(shown()).toBeUndefined();

  registry.set(shell, { ...EMPTY_SHELL_STATE, savedGroups });
  const first = shown();
  expect(first?.groups.map(({ name }) => name)).toEqual(["Planning"]);
  expect(first?.groups.some(isLastKnown)).toBe(false);
  // Threads that stream leave the folders the same object.
  // Registered again once its server answers, the computer reads the same copy a second time.
  registry.set(shell, { ...EMPTY_SHELL_STATE, savedGroups: structuredClone(savedGroups) });
  expect(shown()).toBe(first);
  registry.set(shell, { ...EMPTY_SHELL_STATE, savedGroups, status: "synchronizing" });
  expect(shown()).toBe(first);

  const connection = atoms.connection as Atom.Writable<
    AsyncResult.AsyncResult<SupervisorConnectionState>
  >;
  const connecting = { ...AVAILABLE_CONNECTION_STATE, phase: "connecting" as const };
  registry.set(connection, AsyncResult.success(connecting));
  expect(shown()).toBe(first);
  registry.set(connection, AsyncResult.success({ ...connecting, phase: "offline" }));
  expect(shown()?.groups.every(isLastKnown)).toBe(true);
  // The next try says nothing new yet.
  registry.set(connection, AsyncResult.success(connecting));
  expect(shown()?.groups.every(isLastKnown)).toBe(true);

  registry.set(
    session,
    AsyncResult.success({ authenticated: true, scopes: [] } as unknown as AuthSessionState),
  );
  expect(shown()).toBeUndefined();
  registry.set(session, AsyncResult.initial());
  expect(shown()).toBeUndefined();
  registry.set(
    session,
    AsyncResult.success({
      authenticated: true,
      scopes: AuthStandardClientScopes,
    } as unknown as AuthSessionState),
  );
  expect(shown()).toBeUndefined();
  registry.dispose();
});

it("drops the saved folders when a machine of the app has refused this device", () => {
  const registry = AtomRegistry.make();
  registry.set(atoms.shell as Atom.Writable<EnvironmentShellState>, {
    ...EMPTY_SHELL_STATE,
    savedGroups: {
      sequence: 1,
      groups: [{ name: "Planning", status: null }],
      memberships: [],
    } as unknown as GroupProjection,
  });
  registry.mount(sidebarGroupProjectionsAtom);
  const names = () =>
    registry
      .get(sidebarGroupProjectionsAtom)
      .get(environmentId)
      ?.groups.map(({ name }) => name);
  expect(names()).toEqual(["Planning"]);
  registry.set(atoms.refused as Atom.Writable<boolean>, true);
  expect(names()).toBeUndefined();
});
