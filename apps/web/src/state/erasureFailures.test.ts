import { EnvironmentId } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { erasureFailuresAtom, erasureFailureText } from "./erasureFailures";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

const PC = EnvironmentId.make("computer-pc");
const WSL = EnvironmentId.make("computer-wsl");

const computer = (label: string, phase = "connected", threadErasure = true) => ({
  entry: { enabled: true, target: { label } },
  connection: { phase },
  serverConfig: { environment: { capabilities: { threadErasure } } },
});

function setUp(computers: ReadonlyArray<readonly [EnvironmentId, ReturnType<typeof computer>]>) {
  const known = Atom.make(new Map(computers));
  vi.spyOn(environmentPresentations, "presentationsAtom", "get").mockReturnValue(known as never);
  const failed = Atom.family((_: string) => Atom.make(0));
  vi.spyOn(serverEnvironment, "threadErasure").mockImplementation((({
    environmentId,
  }: {
    environmentId: string;
  }) =>
    Atom.map(failed(environmentId), (count) => AsyncResult.success({ failed: count }))) as never);
  const stop = appAtomRegistry.mount(erasureFailuresAtom);
  appAtomRegistry.refresh(erasureFailuresAtom);
  return {
    failures: () => appAtomRegistry.get(erasureFailuresAtom),
    fail: (id: EnvironmentId, count: number) => appAtomRegistry.set(failed(id), count),
    set: (next: typeof computers) => appAtomRegistry.set(known, new Map(next)),
    [Symbol.dispose]: stop,
  };
}

afterEach(() => vi.restoreAllMocks());

it("tells which computer gave up, and goes once its threads are erased", () => {
  using app = setUp([
    [PC, computer("Windows")],
    [WSL, computer("WSL (Ubuntu)")],
  ]);
  expect(app.failures()).toEqual([]);
  app.fail(WSL, 2);
  expect(app.failures()).toEqual([{ environmentId: WSL, failed: 2, computer: "WSL (Ubuntu)" }]);
  expect(erasureFailureText(app.failures()[0]!)).toEqual({
    title: "2 deleted threads couldn't be erased",
    description: "Their messages are still in the database on WSL (Ubuntu).",
  });

  // Away, it says nothing new.
  app.set([
    [PC, computer("Windows")],
    [WSL, computer("WSL (Ubuntu)", "reconnecting")],
  ]);
  expect(app.failures()).toHaveLength(1);
  app.set([
    [PC, computer("Windows")],
    [WSL, computer("WSL (Ubuntu)")],
  ]);
  app.fail(WSL, 0);
  expect(app.failures()).toEqual([]);
});

it("names no computer while there is one, and asks none that can't erase", () => {
  {
    using app = setUp([[PC, computer("Windows")]]);
    app.fail(PC, 1);
    expect(erasureFailureText(app.failures()[0]!).description).toBe(
      "Its messages are still in the database.",
    );
  }
  using app = setUp([[PC, computer("Windows", "connected", false)]]);
  app.fail(PC, 1);
  expect(app.failures()).toEqual([]);
});
