import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const access = vi.hoisted(() => ({ canRead: true, refresh: vi.fn() }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({}),
  createEnvironmentRpcQueryAtomFamily: () => () => Atom.make(AsyncResult.success(null)),
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../features/threads/waiting/artifactAnswerComposer", () => ({
  removeStaleArtifactAnswers: () => {},
}));
vi.mock("./threads", () => ({
  environmentThreadDetails: { workspaceMutationIdAtom: () => mutationId },
}));
vi.mock("./query", () => ({
  useEnvironmentQuery: (target: unknown) => ({
    data: target === null ? undefined : { revision: 1, questions: [] },
    refresh: access.refresh,
    error: null,
  }),
}));
vi.mock("./server", () => {
  const cardsOff = Atom.make({ waitingCardsEnabled: false });
  return { serverEnvironment: { settingsValueAtom: () => cardsOff } };
});
vi.mock("./session", () => ({ useEnvironmentScope: () => access.canRead }));

import {
  useArtifactAnswerWorkspace,
  useSentQuestionsWorkspace,
  useThreadQuestionsWorkspace,
} from "./thread-questions";

const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t1") };
const mutationId = Atom.make<string | null>(null);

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

it("refreshes an open artifact after a thread tool finishes with Waiting cards off", () => {
  access.canRead = true;
  access.refresh.mockClear();
  const registry = AtomRegistry.make();
  const root = createRoot(document.createElement("div"));
  function Artifact() {
    useArtifactAnswerWorkspace(threadRef);
    return null;
  }
  act(() =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <Artifact />
      </RegistryContext.Provider>,
    ),
  );
  act(() => registry.set(mutationId, "finished-tool"));
  expect(access.refresh).toHaveBeenCalledOnce();
  act(() => root.unmount());
  registry.dispose();
});
