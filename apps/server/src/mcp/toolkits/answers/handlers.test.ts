import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  ThreadWorkspaceError,
  type TrackedAnswer,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as AnswerHandlers from "./handlers.ts";
import { AnswerToolkit, TRACKED_ANSWER_SAVED_NEXT } from "./tools.ts";

const threadId = ThreadId.make("answer-caller");
const scope: Invocation.McpInvocationScope = {
  environmentId: EnvironmentId.make("answer-environment"),
  requestNamespace: "answer-session",
  issuedAt: 0,
  capabilities: new Set(["orchestration", "questions"]),
  thread: {
    threadId,
    providerSessionId: "answer-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "answer-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "answer-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const saved: Array<{ readonly id: string; readonly text: string }> = [];

const call = (args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name: "answer_give", arguments: args })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  }).pipe(
    Effect.provide(
      McpHttpServer.toolkitRegistration(AnswerToolkit, AnswerHandlers.layer).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(
          Layer.mock(ThreadWorkspace)({
            answerAsk: (input) =>
              Effect.suspend(() => {
                if (input.id === "A9")
                  return Effect.fail(
                    new ThreadWorkspaceError({ code: "not_found", message: "No question A9." }),
                  );
                if (input.id === "A8")
                  return Effect.fail(
                    new ThreadWorkspaceError({ code: "storage", message: "Database locked." }),
                  );
                saved.push({ id: input.id, text: input.text });
                const answer: TrackedAnswer = {
                  n: 2,
                  text: input.text,
                  answeredAt: "2026-01-01T00:00:00.000Z",
                  runId: null,
                };
                return Effect.succeed(answer);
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

it.effect("tells the agent to copy an answer into its reply once it is saved", () =>
  Effect.gen(function* () {
    saved.length = 0;
    const result = yield* call({ id: "A3", answer: "The retry cap resets on reconnect." });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      id: "A3",
      answer: 2,
      state: "answered",
      next: TRACKED_ANSWER_SAVED_NEXT,
    });
    expect(saved).toEqual([{ id: "A3", text: "The retry cap resets on reconnect." }]);
  }),
);

it.effect("asks for no copy when the answer was not saved", () =>
  Effect.gen(function* () {
    saved.length = 0;
    for (const id of ["A9", "A8"]) {
      const refused = yield* call({ id, answer: "Still running." });
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toBeUndefined();
      expect(JSON.stringify(refused.content)).not.toContain(TRACKED_ANSWER_SAVED_NEXT);
    }
    expect(saved).toEqual([]);
  }),
);
