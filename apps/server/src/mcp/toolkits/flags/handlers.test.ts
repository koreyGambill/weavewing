import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  ThreadWorkspaceError,
  type ThreadFlag,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { type FlagWrite, ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("flag-caller");
const scope: Invocation.McpInvocationScope = {
  environmentId: EnvironmentId.make("flag-environment"),
  requestNamespace: "flag-session",
  issuedAt: 0,
  capabilities: new Set(["orchestration", "questions"]),
  thread: {
    threadId,
    providerSessionId: "flag-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "flag-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "flag-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const writes: Array<FlagWrite> = [];
const flag = (id: string): ThreadFlag =>
  ({
    id,
    reason: "Ready to send",
    source: { kind: "passage" },
    createdAt: "2026-01-01T00:00:00.000Z",
    runId: null,
  }) as ThreadFlag;

const call = (args: Record<string, unknown>, invocation = scope) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name: "flag_for_user", arguments: args })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  }).pipe(
    Effect.provide(
      McpHttpServer.layerFlagToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(
          Layer.mock(ThreadWorkspace)({
            flag: (input) =>
              Effect.suspend(() => {
                writes.push(input);
                if (input.reason === "Fails")
                  return Effect.fail(
                    new ThreadWorkspaceError({ code: "invalid", message: "Quote enough." }),
                  );
                return Effect.succeed({ flag: flag("F1"), created: input.reason !== "Again" });
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(McpToolAccessTestkit.liveThreadShell(id, {}) as never),
          }),
        ),
      ),
    ),
  );

it.effect("shows a written passage once and flags it on the calling thread", () =>
  Effect.gen(function* () {
    writes.length = 0;
    const shown = yield* call({ reason: "Ready to send", passage: "Hi Dana" });
    expect(shown.structuredContent).toEqual({
      flagId: "F1",
      sentMessage: "Hi Dana",
      message: "Shown and flagged as F1. Don't repeat it.",
    });
    // A retried call shows nothing new, so the passage never appears twice.
    const again = yield* call({ reason: "Again", passage: "Hi Dana" });
    expect(again.structuredContent).toEqual({
      flagId: "F1",
      message: "Already flagged as F1. Nothing new was shown.",
    });
    const quoted = yield* call({ reason: "Ready to send", quote: "Hi Dana" });
    expect(quoted.structuredContent).toEqual({ flagId: "F1", message: "Flagged as F1." });
    expect(writes).toEqual([
      { threadId, reason: "Ready to send", source: { kind: "passage", text: "Hi Dana" } },
      { threadId, reason: "Again", source: { kind: "passage", text: "Hi Dana" } },
      { threadId, reason: "Ready to send", source: { kind: "message", quote: "Hi Dana" } },
    ]);
  }),
);

it.effect("refuses ambiguous sources, workspace refusals and callers outside a thread", () =>
  Effect.gen(function* () {
    writes.length = 0;
    for (const args of [
      { reason: "Ready", passage: "Hi", quote: "Hi" },
      { reason: "Ready", passage: "Hi", messageId: "m1" },
      { reason: "Ready" },
      { reason: "Ready", passage: "  " },
    ]) {
      const refused = yield* call(args);
      expect(refused.isError).toBe(true);
    }
    expect(writes).toEqual([]);
    const failed = yield* call({ reason: "Fails", quote: "Hi" });
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain("Quote enough.");
    // Only a thread's own agent flags; outside clients are not offered the tool.
    const outside = yield* call(
      { reason: "Ready", passage: "Hi" },
      { ...scope, thread: undefined },
    ).pipe(Effect.flip);
    expect(outside.message).toContain("not found");
    expect(writes).toHaveLength(1);
  }),
);
