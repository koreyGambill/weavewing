import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const access = vi.hoisted(() => ({ canRead: true }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({}),
  createEnvironmentRpcQueryAtomFamily: () => (target: unknown) => target,
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./query", () => ({
  useEnvironmentQuery: (target: unknown) => ({
    data: target === null ? undefined : { revision: 1, questions: [] },
    refresh: () => {},
    error: null,
  }),
}));
vi.mock("./server", () => {
  const cardsOff = Atom.make({ waitingCardsEnabled: false });
  return { serverEnvironment: { settingsValueAtom: () => cardsOff } };
});
vi.mock("./session", () => ({ useEnvironmentScope: () => access.canRead }));

import { useSentQuestionsWorkspace, useThreadQuestionsWorkspace } from "./thread-questions";

const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t1") };

function Probe() {
  return JSON.stringify({
    cards: useThreadQuestionsWorkspace(threadRef).workspace,
    sent: useSentQuestionsWorkspace(threadRef).workspace,
  });
}

function readWorkspaces() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<Probe />));
  const read: unknown = JSON.parse(container.textContent ?? "null");
  act(() => root.unmount());
  return read;
}

it("reads a sent reference's questions while waiting cards are off, only with read access", () => {
  access.canRead = true;
  expect(readWorkspaces()).toEqual({ cards: null, sent: { revision: 1, questions: [] } });
  access.canRead = false;
  expect(readWorkspaces()).toEqual({ cards: null, sent: null });
});
