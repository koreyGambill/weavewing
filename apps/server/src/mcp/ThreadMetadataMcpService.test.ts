import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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

/** Two threads without a label. `imported` is what a change to a thread waits for first. */
function fixture(imported: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void) {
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
    getThreadRecords: (threadId) =>
      imported(threadId).pipe(Effect.as({} as unknown as OrchestrationV2ThreadProjection)),
    dispatch: (command) =>
      Effect.gen(function* () {
        if (command.type !== "thread.tag.set") return yield* Effect.die("Only labels change here");
        yield* imported(command.threadId);
        yield* Effect.yieldNow;
        tags.set(command.threadId, [command.tag]);
        return { sequence: 1, storedEvents: [] };
      }),
  });
  const add = (threadId: string, label: string) =>
    ThreadMetadataMcpService.ThreadMetadataMcpService.pipe(
      Effect.flatMap((service) =>
        service.update(scope, {
          threadId: ThreadId.make(threadId),
          action: "add_label",
          label,
          newLabel: true,
        }),
      ),
    );
  const layer = ThreadMetadataMcpService.layer.pipe(
    Layer.provide(layerThreads),
    Layer.provide(NodeCrypto.layer),
  );
  return { tags, add, layer };
}

it.effect("gives one spelling to a label two agents make at the same moment", () => {
  const { tags, add, layer } = fixture();
  return Effect.gen(function* () {
    yield* Effect.all([add("thread:one", "Needs Review"), add("thread:two", "needs-review")], {
      concurrency: "unbounded",
    });
    assert.deepEqual([...tags.values()], [["Needs Review"], ["Needs Review"]]);
  }).pipe(Effect.provide(layer));
});

it.effect("labels a thread while another one is still being imported", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finished = yield* Deferred.make<void>();
    const { tags, add, layer } = fixture((threadId) =>
      threadId === "thread:one"
        ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(finished)))
        : Effect.void,
    );
    yield* Effect.gen(function* () {
      const slow = yield* Effect.forkChild(add("thread:one", "bug"));
      yield* Deferred.await(started);
      yield* add("thread:two", "idea");
      assert.deepEqual([...tags.values()], [[], ["idea"]]);
      yield* Deferred.succeed(finished, undefined);
      yield* Fiber.join(slow);
      assert.deepEqual([...tags.values()], [["bug"], ["idea"]]);
    }).pipe(Effect.provide(layer));
  }),
);
