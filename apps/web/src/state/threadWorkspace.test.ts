import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

const fetches = vi.hoisted(() => ({ count: 0 }));
const thread = vi.hoisted(() => ({ environmentId: "env", threadId: "thread" }) as ScopedThreadRef);

vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
// Each evaluation of a query atom stands for one fetch.
vi.mock("@weave/client-runtime/state/runtime", () => ({
  createEnvironmentRpcQueryAtomFamily: (options: { readonly label: string }) => {
    const family = Atom.family((_key: string) => Atom.make(() => ++fetches.count));
    return (target: object) => family(`${options.label} ${JSON.stringify(target)}`);
  },
  createEnvironmentRpcCommand: (_runtime: unknown, options: unknown) => options,
  queryUpdatedAt: () => 0,
}));
vi.mock("./session", () => ({ useEnvironmentScope: () => true }));
vi.mock("./channels", () => ({ channelAlertSignalAtom: null }));
vi.mock("../components/threadToolsHost", () => ({ useSelectedThreadRef: () => thread }));

import { SelectedToolSignalsHost } from "../components/ThreadToolsAttention";
import {
  refreshTodos,
  threadListRead,
  threadListUpdate,
  threadWorkspaceGet,
  useLinkStates,
} from "./threadWorkspace";

it("opening a thread reads its workspace once for the sidebar and the chat's cards", () => {
  fetches.count = 0;
  const registry = AtomRegistry.make();
  const { environmentId, threadId } = thread;
  const unmount = registry.mount(threadWorkspaceGet({ environmentId, input: { threadId } }));
  renderToStaticMarkup(
    createElement(
      RegistryContext.Provider,
      { value: registry },
      createElement(SelectedToolSignalsHost, null, null),
    ),
  );
  expect(fetches.count).toBe(1);
  unmount();
  registry.dispose();
});

it.effect("a list update refetches the workspace query, so the attention dot follows", () =>
  Effect.gen(function* () {
    fetches.count = 0;
    const environmentId = EnvironmentId.make("env");
    const input = { threadId: ThreadId.make("thread") };
    const registry = AtomRegistry.make();
    const unmount = registry.mount(threadWorkspaceGet({ environmentId, input }));
    expect(fetches.count).toBe(1);

    const { onSuccess } = threadListUpdate as unknown as {
      onSuccess?: (...args: unknown[]) => Effect.Effect<void>;
    };
    yield* onSuccess?.({ environmentId, input }, registry) ?? Effect.void;
    expect(fetches.count).toBe(2);
    unmount();
    registry.dispose();
  }),
);

it.effect(
  "a list write refetches the open Todos list and the workspace the badge and cards share",
  () =>
    Effect.sync(() => {
      fetches.count = 0;
      const environmentId = EnvironmentId.make("env");
      const threadId = ThreadId.make("thread");
      const registry = AtomRegistry.make();
      const unmount = [
        registry.mount(threadListRead({ environmentId, input: { threadId, all: true } })),
        registry.mount(threadWorkspaceGet({ environmentId, input: { threadId } })),
      ];
      expect(fetches.count).toBe(2);
      // The chat's cards read the workspace, so none acts on a stale revision after a write.
      refreshTodos(registry, { environmentId, input: { threadId } });
      expect(fetches.count).toBe(4);
      for (const stop of unmount) stop();
      registry.dispose();
    }),
);

it("cards and Library share the open Checklist's live read", () => {
  fetches.count = 0;
  const registry = AtomRegistry.make();
  const { environmentId, threadId } = thread;
  const unmount = registry.mount(threadListRead({ environmentId, input: { threadId, all: true } }));
  const Card = () => {
    useLinkStates(thread, [{ links: [{ type: "ticket", target: "BW-1" }] }]);
    return null;
  };
  renderToStaticMarkup(
    createElement(RegistryContext.Provider, { value: registry }, createElement(Card)),
  );
  expect(fetches.count).toBe(1);
  unmount();
  registry.dispose();
});
