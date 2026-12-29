import { ThreadId, EnvironmentId, RunId, RuntimeRequestId } from "@weave/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  opened: [] as Array<unknown>,
  onTop: true,
  pending: null as unknown,
  queue: null as unknown,
  navigation: { addListener: () => () => {}, isFocused: () => true },
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => harness.navigation,
}));
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  harness.pending = Atom.make(null).pipe(Atom.keepAlive);
  harness.queue = Atom.make(null).pipe(Atom.keepAlive);
  return {
    environmentThreadDetails: {
      pendingRequestsAtom: () => harness.pending,
      queueWorkflowAtom: () => harness.queue,
    },
  };
});
vi.mock("../../lib/appState", () => ({
  isAppActive: () => true,
  subscribeAppState: () => () => {},
}));
vi.mock("./useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => (target: unknown) => {
    harness.opened.push(target);
    return harness.onTop;
  },
}));

import { appAtomRegistry } from "../../state/atom-registry";
import { useDismissThenOpenThread, useOpenThreadAt } from "./useDismissThenOpenThread";
import {
  clearRequestedThreadAsk,
  leavesOnceAnswered,
  requestedApproval,
  requestThreadAsk,
  useRequestedThreadAsk,
  useRequestReturn,
  type ThreadAskTarget,
} from "./requestedThreadAsk";
import { RegistryContext } from "@effect/atom-react";

const environmentId = EnvironmentId.make("env-1");
const target = { environmentId, threadId: ThreadId.make("asker") };

it("carries the chosen ask past the sheet's dismissal to that thread's screen only", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const ask: ThreadAskTarget = { kind: "approval", id: "second" };
  const seen: Record<string, ThreadAskTarget | null> = {};
  let sheet: ReturnType<typeof useDismissThenOpenThread> | undefined;
  function Screens() {
    sheet = useDismissThenOpenThread(() => {});
    seen.asker = useRequestedThreadAsk("env-1:asker");
    seen.other = useRequestedThreadAsk("env-1:other");
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <RegistryContext value={appAtomRegistry}>
        <Screens />
      </RegistryContext>,
    ),
  );
  try {
    act(() => sheet!.openThread(target, ask));
    // Nothing opens under the sheet while it is still closing.
    expect(harness.opened).toEqual([]);
    expect(seen).toEqual({ asker: null, other: null });
    act(() => sheet!.onSheetClose());
    expect(harness.opened).toEqual([target]);
    expect(seen).toEqual({ asker: ask, other: null });
    act(() => clearRequestedThreadAsk());
    expect(seen.asker).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

it.each([true, false])("returns from questions only to the screen below (%s)", (onTop) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.onTop = onTop;
  let openThreadAt: ReturnType<typeof useOpenThreadAt> | undefined;
  let seen: ThreadAskTarget | null = null;
  function Screen() {
    openThreadAt = useOpenThreadAt();
    seen = useRequestedThreadAsk("env-1:asker");
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <RegistryContext value={appAtomRegistry}>
        <Screen />
      </RegistryContext>,
    ),
  );
  try {
    act(() => openThreadAt!(target, { kind: "questions", returnTo: "screen" }));
    expect(seen).toEqual({ kind: "questions", returnTo: onTop ? "screen" : null });
  } finally {
    act(() => clearRequestedThreadAsk());
    act(() => root.unmount());
  }
});

it("leaves an answered thread beside the list only for the page of waiting threads", () => {
  const over = (...names: string[]) => ({
    index: names.length - 1,
    routes: names.map((name) => ({ name })),
  });
  expect(leavesOnceAnswered(over("Home", "Thread"), "screen", false)).toBe(true);
  expect(leavesOnceAnswered(over("Home", "Thread"), "screen", true)).toBe(false);
  expect(leavesOnceAnswered(over("Home", "WaitingThreads", "Thread"), "screen", true)).toBe(true);
  expect(leavesOnceAnswered(over("Home", "WaitingThreads", "Thread"), null, true)).toBe(false);
});

it("shows the approval that was chosen, waits for it to load, and says when it is gone", () => {
  const approvals = [{ requestId: "first" }, { requestId: "second" }];
  const choose = (over: Partial<Parameters<typeof requestedApproval>[0]>) =>
    requestedApproval({
      approvals,
      requested: { kind: "approval", id: "second" },
      summaryRequestId: null,
      loaded: true,
      ...over,
    });
  expect(choose({})).toEqual({ approval: approvals[1], gone: false });
  // Another approval never stands in while the chosen one can still arrive.
  const only = [approvals[0]!];
  expect(choose({ approvals: only, summaryRequestId: "second" })).toEqual({
    approval: null,
    gone: false,
  });
  expect(choose({ approvals: [], loaded: false })).toEqual({ approval: null, gone: false });
  expect(choose({ approvals: only })).toEqual({ approval: approvals[0], gone: true });
  expect(choose({ requested: null })).toEqual({ approval: approvals[0], gone: false });
  expect(choose({ requested: { kind: "question", id: "q-1" } }).approval).toBe(approvals[0]);
});

it("gives the way back from an answered request once, and forgets it when the thread is left", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let wayBack: ReturnType<typeof useRequestReturn> | undefined;
  function Thread() {
    wayBack = useRequestReturn(target);
    return null;
  }
  const visit = () => {
    const root = createRoot(document.createElement("div"));
    act(() => root.render(<Thread />));
    return () => act(() => root.unmount());
  };
  const answered = RuntimeRequestId.make("answered");
  const waiting = (approvals: ReadonlyArray<string>, userInputs: ReadonlyArray<string>) =>
    appAtomRegistry.set(harness.pending as Atom.Writable<unknown>, {
      approvals: approvals.map((requestId) => ({ requestId })),
      userInputs: userInputs.map((requestId) => ({ requestId })),
    });
  const holding = (...runIds: ReadonlyArray<string>) =>
    appAtomRegistry.set(harness.queue as Atom.Writable<unknown>, {
      queuedRuns: runIds.map((id) => ({
        run: { id, queueHeld: true, heldByRestart: "not-sent" },
        message: { createdBy: "user" },
      })),
    });
  requestThreadAsk(target, { kind: "request", returnTo: "screen" });
  let leave = visit();
  // Another one that arrived with the answer on its way, or a second question, keeps the user here.
  waiting(["answered", "arrived"], []);
  expect(wayBack!(answered)).toBeNull();
  waiting([], ["answered", "second"]);
  expect(wayBack!(answered)).toBeNull();
  waiting(["answered"], []);
  holding("held");
  expect(wayBack!(answered)).toBeNull();
  holding();
  expect(wayBack!(answered)).toBe("screen");
  expect(wayBack!(answered)).toBeNull();
  leave();

  requestThreadAsk(target, { kind: "request", returnTo: "screen" });
  leave = visit();
  leave();
  leave = visit();
  expect(wayBack!(answered)).toBeNull();
  leave();
});

it("goes back once a held message is sent or removed, unless something else still waits", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let wayBack: ReturnType<typeof useRequestReturn> | undefined;
  function Thread() {
    wayBack = useRequestReturn(target);
    return null;
  }
  const held = RunId.make("held");
  const state = (approvals: ReadonlyArray<string>, runIds: ReadonlyArray<string>) => {
    appAtomRegistry.set(harness.pending as Atom.Writable<unknown>, {
      approvals: approvals.map((requestId) => ({ requestId })),
      userInputs: [],
    });
    appAtomRegistry.set(harness.queue as Atom.Writable<unknown>, {
      queuedRuns: runIds.map((id) => ({
        run: { id, queueHeld: true, heldByRestart: "maybe-received" },
        message: { createdBy: "user" },
      })),
    });
  };
  requestThreadAsk(target, { kind: "request", returnTo: "screen" });
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Thread />));
  state(["approval"], ["held"]);
  expect(wayBack!(held)).toBeNull();
  state([], ["held", "second"]);
  expect(wayBack!(held)).toBeNull();
  state([], ["held"]);
  expect(wayBack!(held)).toBe("screen");
  act(() => root.unmount());
});
