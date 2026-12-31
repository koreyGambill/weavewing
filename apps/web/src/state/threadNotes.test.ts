import {
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
  EnvironmentId,
} from "@weave/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  capabilities: {} as Record<string, boolean>,
  scopes: [] as ReadonlyArray<AuthEnvironmentScope>,
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock(import("@weave/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  createEnvironmentRpcCommand: (() => ({})) as never,
  createEnvironmentRpcQueryAtomFamily: (() => ({})) as never,
}));
vi.mock("./presentation", () => ({
  environmentPresentations: {
    serverConfigsAtom: Atom.make(
      () => new Map([["computer", { environment: { capabilities: state.capabilities } }]]),
    ),
  },
}));
vi.mock("./session", () => ({
  environmentSession: {
    sessionStateAtom: () =>
      Atom.make(() => AsyncResult.success({ authenticated: true, scopes: state.scopes })),
  },
  sessionHasScope: (
    result: AsyncResult.Success<{ readonly scopes: ReadonlyArray<string> }>,
    scope: string,
  ) => result.value.scopes.includes(scope),
}));
import { environmentNotesOfferedAtom } from "./threadNotes";

it.each([
  { name: "both", capabilities: { environmentNotes: true }, read: true, offered: true },
  { name: "an older server", capabilities: {}, read: true, offered: false },
  { name: "no read grant", capabilities: { environmentNotes: true }, read: false, offered: false },
])("offers the computer's page with a server that has it and the read grant: $name", (given) => {
  state.capabilities = given.capabilities;
  state.scopes = given.read ? [AuthOrchestrationReadScope] : [];
  const registry = AtomRegistry.make();
  const offered = (id: EnvironmentId | null) => registry.get(environmentNotesOfferedAtom(id));
  expect(offered(EnvironmentId.make("computer"))).toBe(given.offered);
  expect(offered(null)).toBe(false);
});
