import {
  AuthOrchestrationOperateScope,
  type DeviceSession,
  DROPDOWN_TERMINAL_THREAD_ID,
  EnvironmentId,
  ThreadId,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { closeWithDropdownTile, startDropdownCloses, useDropdownCloses } from "./dropdownCloses";
import { useRightPanelStore } from "./rightPanelStore";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { deviceEnvironment } from "./state/device";
import { environmentSession } from "./state/session";
import { environmentShell } from "./state/shell";

const phone = { hostId: "local", deviceId: "phone", platform: "ios" as const, name: "Phone" };

/** A computer that is away, whose server still holds the drop-down's session on a phone. */
function awayComputer(name: string) {
  using stack = new DisposableStack();
  const environmentId = EnvironmentId.make(name);
  const ref = { environmentId, threadId: ThreadId.make(DROPDOWN_TERMINAL_THREAD_ID) };
  const session = (openedAt: string): DeviceSession => ({
    threadId: ref.threadId,
    hostId: phone.hostId,
    deviceId: phone.deviceId,
    platform: phone.platform,
    openedAt,
  });
  const server = { sessions: [session("first")], refuses: false };
  const closed: unknown[] = [];
  const shell = Atom.make({ status: "cached" }).pipe(Atom.keepAlive);
  const auth = Atom.make(
    AsyncResult.success({ authenticated: true, scopes: [AuthOrchestrationOperateScope] }),
  ).pipe(Atom.keepAlive);
  const known = Atom.make(AsyncResult.success({ sessions: server.sessions })).pipe(Atom.keepAlive);
  stack.use(vi.spyOn(environmentShell, "stateValueAtom").mockReturnValue(shell as never));
  stack.use(vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(auth as never));
  stack.use(vi.spyOn(deviceEnvironment, "state").mockReturnValue(known as never));
  stack.use(
    vi
      .spyOn(deviceEnvironment.list, "run")
      .mockImplementation((async () =>
        AsyncResult.success({ sessions: server.sessions })) as never),
  );
  stack.use(
    vi.spyOn(deviceEnvironment.close, "run").mockImplementation((async (
      _registry: unknown,
      request: unknown,
    ) => {
      closed.push(request);
      if (server.refuses) return AsyncResult.fail("reconnecting");
      server.sessions = [];
      return AsyncResult.success(undefined);
    }) as never),
  );
  stack.defer(startDropdownCloses());
  stack.defer(() => useDropdownCloses.setState({ pages: [], devices: [] }));
  stack.defer(() => useRightPanelStore.setState({ byThreadKey: {} }));
  const owned = stack.move();
  return {
    ref,
    server,
    session,
    closed,
    connect: (connected: boolean) =>
      appAtomRegistry.set(shell, { status: connected ? "live" : "cached" }),
    closeTile: () => closeWithDropdownTile(ref, { id: "device", kind: "device", target: phone }),
    [Symbol.dispose]: () => owned.dispose(),
  };
}

const waiting = () => useDropdownCloses.getState().devices.map(({ openedAt }) => openedAt);

it("ends a device's session once its computer is back, and leaves the device running", async () => {
  using computer = awayComputer("device-away");
  computer.closeTile();
  expect(waiting()).toEqual(["first"]);
  expect(computer.closed).toEqual([]);
  // It outlives the app.
  expect(localStorage.getItem("weave:dropdown-page-closes:v1")).toContain('"phone"');

  computer.server.refuses = true;
  computer.connect(true);
  // No shutdown is asked for.
  const request = {
    environmentId: computer.ref.environmentId,
    input: { threadId: computer.ref.threadId, hostId: "local", deviceId: "phone" },
  };
  await vi.waitFor(() => expect(computer.closed).toEqual([request]));
  expect(waiting()).toEqual(["first"]);

  computer.server.refuses = false;
  computer.connect(false);
  computer.connect(true);
  await vi.waitFor(() => expect(waiting()).toEqual([]));
  expect(computer.closed).toEqual([request, request]);
});

it("leaves a later session on the same device alone", async () => {
  using computer = awayComputer("device-reopened");
  computer.closeTile();
  computer.server.sessions = [computer.session("second")];
  computer.connect(true);
  await vi.waitFor(() => expect(waiting()).toEqual([]));
  expect(computer.closed).toEqual([]);
});

it("leaves a device alone that a tile shows again", async () => {
  using computer = awayComputer("device-shown");
  computer.closeTile();
  useRightPanelStore.getState().openDevice(computer.ref, phone);
  computer.connect(true);
  await vi.waitFor(() => expect(waiting()).toEqual([]));
  expect(computer.closed).toEqual([]);
});
