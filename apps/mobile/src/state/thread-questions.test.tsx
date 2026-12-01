import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const access = vi.hoisted(() => ({ canRead: true, refresh: vi.fn() }));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  executeAtomQuery: (await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>())
    .executeAtomQuery,
  createEnvironmentRpcCommand: () => ({}),
  createEnvironmentRpcQueryAtomFamily: () => () => workspaceQueryAtom,
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./atom-registry", () => ({ appAtomRegistry: AtomRegistry.make() }));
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
import { appAtomRegistry } from "./atom-registry";

const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t1") };
const mutationId = Atom.make<string | null>(null);
const idleWorkspaceQuery = Atom.make(AsyncResult.success({ revision: 1 }));
let workspaceQueryAtom: Atom.Atom<AsyncResult.AsyncResult<{ revision: number }, never>> =
  idleWorkspaceQuery;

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

it("staging reads the changed workspace despite an older poll still running", async () => {
  access.canRead = true;
  const poll = Promise.withResolvers<{ revision: number }>();
  const afterTap = Promise.withResolvers<{ revision: number }>();
  const fetch = vi
    .fn(() => Effect.promise(() => afterTap.promise))
    .mockImplementationOnce(() => Effect.promise(() => poll.promise));
  const atom = Atom.make(Effect.suspend(fetch));
  workspaceQueryAtom = atom;
  const unmount = appAtomRegistry.mount(atom);
  const container = document.createElement("div");
  const root = createRoot(container);
  const requested = Promise.withResolvers<number | undefined>();
  function Artifact() {
    const { refreshForStage } = useArtifactAnswerWorkspace(threadRef);
    return (
      <button
        type="button"
        onClick={() =>
          void refreshForStage().then((value) => {
            requested.resolve(value?.revision);
          })
        }
      >
        Add to composer
      </button>
    );
  }
  try {
    expect(appAtomRegistry.get(atom).waiting).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <Artifact />
        </RegistryContext.Provider>,
      ),
    );
    await act(async () => {
      container.querySelector("button")!.click();
      poll.resolve({ revision: 5 });
      afterTap.resolve({ revision: 6 });
    });
    expect(await requested.promise).toBe(6);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    unmount();
    workspaceQueryAtom = idleWorkspaceQuery;
  }
});
