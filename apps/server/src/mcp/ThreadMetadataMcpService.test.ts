import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";

const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:labels"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "labels",
  thread: undefined,
  client: undefined,
};

it.effect("gives one spelling to a label two agents make at the same moment", () => {
  const tags = new Map<string, ReadonlyArray<string>>([
    ["thread:one", []],
    ["thread:two", []],
  ]);
  const shellOf = (threadId: string) =>
    ({
      id: ThreadId.make(threadId),
      title: threadId,
      deletedAt: null,
      updatedAt: DateTime.makeUnsafe(0),
      tags: tags.get(threadId),
    }) as unknown as OrchestrationV2ThreadShell;
  // Every read and write gives the other agent a turn, so only a lock keeps their steps apart.
  const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) => Effect.yieldNow.pipe(Effect.map(() => shellOf(threadId))),
    getShellSnapshot: () =>
      Effect.sync(
        () =>
          ({
            threads: [...tags.keys()].map(shellOf),
          }) as unknown as OrchestrationV2ThreadShellSnapshot,
      ).pipe(Effect.tap(Effect.yieldNow)),
    listThreadLabels: Effect.sync(() => [...tags.values()].flat()).pipe(
      Effect.tap(Effect.yieldNow),
    ),
    dispatch: (command) =>
      Effect.yieldNow.pipe(
        Effect.map(() => {
          if (command.type === "thread.tag.set") tags.set(command.threadId, [command.tag]);
          return { sequence: 1, storedEvents: [] };
        }),
      ),
  });
  return Effect.gen(function* () {
    const service = yield* ThreadMetadataMcpService.ThreadMetadataMcpService;
    const add = (threadId: string, label: string) =>
      service.update(scope, {
        threadId: ThreadId.make(threadId),
        action: "add_label",
        label,
        newLabel: true,
      });
    yield* Effect.all([add("thread:one", "Needs Review"), add("thread:two", "needs-review")], {
      concurrency: "unbounded",
    });
    assert.deepEqual([...tags.values()], [["Needs Review"], ["Needs Review"]]);
  }).pipe(
    Effect.provide(
      ThreadMetadataMcpService.layer.pipe(
        Layer.provide(layerThreads),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
  );
});
