import { EnvironmentId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

const refreshed = vi.hoisted(() => [] as Array<unknown>);
vi.mock("@weave/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: (_runtime: unknown, options: unknown) => options,
  createEnvironmentRpcQueryAtomFamily: () => () => null,
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./read-scoped-query", () => ({ useReadScopedQuery: () => null }));
vi.mock("./thread-questions", () => ({
  refreshThreadQuestions: (_registry: unknown, ref: unknown) => refreshed.push(ref),
}));

import { threadUpdateFlag } from "./thread-flags";

it.effect(
  "refetches the thread's workspace once a flag update settles, so a flag past the shell's rows updates",
  () =>
    Effect.gen(function* () {
      const settle = (
        threadUpdateFlag as unknown as {
          onSettled: (
            target: { environmentId: EnvironmentId; input: { threadId: ThreadId } },
            registry: AtomRegistry.AtomRegistry,
          ) => Effect.Effect<void>;
        }
      ).onSettled;
      const environmentId = EnvironmentId.make("env");
      const threadId = ThreadId.make("chat");
      yield* settle({ environmentId, input: { threadId } }, AtomRegistry.make());
      expect(refreshed).toEqual([{ environmentId, threadId }]);
    }),
);
