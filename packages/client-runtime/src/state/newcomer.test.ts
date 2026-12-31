import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type AuthSessionState,
  AuthStandardClientScopes,
  EnvironmentId,
  type ServerConfig,
  ThreadId,
} from "@weave/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { answerFullAccess, createNewcomerConfigsAtom } from "./newcomer.ts";

const [desk, laptop] = [EnvironmentId.make("desk"), EnvironmentId.make("laptop")];
const configs = [desk, laptop].map(
  (environmentId) =>
    ({ environment: { environmentId, label: environmentId } }) as unknown as ServerConfig,
);
const thread = (id: string, environmentId = desk, overrides = {}) => ({
  id: ThreadId.make(id),
  environmentId,
  itemCount: 0,
  latestRun: null,
  runtimeMode: "full-access" as const,
  ...overrides,
});
const setup = () => ({
  configs,
  asksFirst: true,
  readThreads: () => [thread("a"), thread("b", laptop)],
  isListLive: (_id: EnvironmentId) => true,
  save: vi.fn(async () => true),
  supervise: vi.fn(async () => true),
});
const explained = { fullAccessExplained: true };

it("changes the default and every untouched thread on each computer, then remembers it", async () => {
  const input = setup();
  expect(await answerFullAccess(input)).toEqual([]);
  expect(input.supervise.mock.calls).toEqual([
    [desk, "a"],
    [laptop, "b"],
  ]);
  const asks = { defaultRuntimeMode: "approval-required" };
  expect(input.save.mock.calls).toEqual([
    [desk, asks],
    [laptop, asks],
    [desk, explained],
    [laptop, explained],
  ]);
});

it.each(["save", "supervise"] as const)(
  "names only the computer where a %s failed, and remembers nothing",
  async (step) => {
    const input = setup();
    input[step].mockImplementation((async (id: EnvironmentId) => id !== laptop) as never);
    expect(await answerFullAccess(input)).toEqual(["laptop"]);
    expect(input.save).not.toHaveBeenCalledWith(desk, explained);
    // Whatever could be made safer was.
    expect(input.supervise).toHaveBeenCalledTimes(2);
  },
);

it("counts a computer whose thread list is not live as failed", async () => {
  const input = { ...setup(), isListLive: (id: EnvironmentId) => id !== laptop };
  expect(await answerFullAccess(input)).toEqual(["laptop"]);
  expect(input.save).not.toHaveBeenCalledWith(desk, explained);
});

it("leaves alone a thread that has started, and one with another permission", async () => {
  const input = setup();
  const readThreads = () => [
    thread("running", desk, { itemCount: 1 }),
    thread("auto", desk, { runtimeMode: "auto" }),
  ];
  expect(await answerFullAccess({ ...input, readThreads })).toEqual([]);
  expect(input.supervise).not.toHaveBeenCalled();
});

it("changes no permission when the user keeps full access", async () => {
  const input = setup();
  await answerFullAccess({ ...input, asksFirst: false });
  expect(input.supervise).not.toHaveBeenCalled();
  expect(input.save.mock.calls).toEqual([
    [desk, explained],
    [laptop, explained],
  ]);
});

/** Somebody with the two computers, neither of which holds a message. */
function newcomer() {
  const registry = AtomRegistry.make();
  const phase = Atom.make("connected");
  const threads = Atom.make<ReadonlyArray<ReturnType<typeof thread>>>([thread("empty")]);
  const awaits = Atom.make(true);
  const list = Atom.make("live");
  const scopes = Atom.make<ReadonlyArray<AuthEnvironmentScope>>(AuthStandardClientScopes);
  const atom = createNewcomerConfigsAtom({
    catalog: Atom.make({ isReady: true, entries: { size: 2 } }),
    presentations: Atom.make(
      (get) =>
        new Map([
          [desk, { connection: { phase: "connected" } }],
          [laptop, { connection: { phase: get(phase) } }],
        ]),
    ),
    config: (id) =>
      Atom.make((get) => {
        const config = configs.find(({ environment }) => environment.environmentId === id)!;
        return id === desk || get(awaits) ? { ...config, awaitsFirstMessage: true } : config;
      }),
    session: () =>
      Atom.make((get) => {
        const permissions = get(scopes);
        const session = { authenticated: true, scopes: permissions, permissions };
        return AsyncResult.success(session as unknown as AuthSessionState);
      }),
    listStatus: (id) => (id === laptop ? list : Atom.make("live")),
    threads,
  });
  registry.mount(atom);
  return {
    registry,
    phase,
    list,
    threads,
    awaits,
    scopes,
    isNew: () => registry.get(atom) !== null,
  };
}

it("knows a newcomer, and nobody whose computers leave a doubt", () => {
  const { awaits, isNew, list, phase, registry } = newcomer();
  expect(isNew()).toBe(true);
  registry.set(list, "synchronizing");
  expect(isNew()).toBe(false);
  registry.set(list, "live");
  registry.set(phase, "offline");
  expect(isNew()).toBe(false);
  registry.set(phase, "connected");
  registry.set(awaits, false);
  expect(isNew()).toBe(false);
});

it.each([AuthSettingsWriteScope, AuthOrchestrationOperateScope])(
  "leaves out a connection without %s, which could not save an answer",
  (missing) => {
    const { isNew, registry, scopes } = newcomer();
    registry.set(
      scopes,
      AuthStandardClientScopes.filter((scope) => scope !== missing),
    );
    expect(isNew()).toBe(false);
  },
);

it("stays over once a message was sent, even when its thread is gone", () => {
  const { isNew, registry, threads } = newcomer();
  registry.set(threads, [thread("first", desk, { itemCount: 1 })]);
  expect(isNew()).toBe(false);
  registry.set(threads, []);
  expect(isNew()).toBe(false);
});
