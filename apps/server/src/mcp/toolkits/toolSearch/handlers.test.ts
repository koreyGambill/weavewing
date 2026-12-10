import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Guide from "../../../guide/Guide.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import * as ToolSearchHandlers from "./handlers.ts";
import { ToolSearchToolkit } from "./tools.ts";

const searchHides = (disabledGuideTopics: Array<string>) => {
  const hiddenSets: Array<ReadonlySet<string>> = [];
  return Effect.gen(function* () {
    const toolkit = yield* ToolSearchToolkit;
    yield* toolkit.handle("tool_search", { query: "guide" }).pipe(Stream.unwrap, Stream.runCollect);
    return hiddenSets[0] ?? new Set<string>();
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ToolSearchHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Guide.layer.pipe(Layer.provide(ServerSettings.layerTest({ disabledGuideTopics }))),
            liveThreadsLayer,
            Layer.succeed(McpToolExposure.McpToolExposure, {
              search: (_session, _query, hidden) => {
                hiddenSets.push(hidden ?? new Set());
                return Effect.succeed([]);
              },
              isListed: () => true,
            }),
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:search"),
              requestNamespace: "provider:search",
              thread: {
                threadId: ThreadId.make("thread:search"),
                providerSessionId: "provider:search",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
          ),
        ),
      ),
    ),
  );
};

it.effect("leaves guide out of tool search only when every guide topic is off", () =>
  Effect.gen(function* () {
    expect((yield* searchHides([])).has("guide")).toBe(false);
    expect((yield* searchHides(["pages"])).has("guide")).toBe(false);
    expect((yield* searchHides(["pages", "design-choices"])).has("guide")).toBe(true);
  }),
);
