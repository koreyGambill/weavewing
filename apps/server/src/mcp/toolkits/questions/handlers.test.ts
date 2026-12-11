import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type ThreadQuestion,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as DesignChoices from "../../../threadWorkspace/DesignChoices.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("question-caller");
const fullAccessThreadId = ThreadId.make("question-caller-full-access");
const scope: Invocation.McpInvocationScope = {
  environmentId: EnvironmentId.make("question-environment"),
  requestNamespace: "question-session",
  issuedAt: 0,
  capabilities: new Set(["orchestration", "questions"]),
  thread: {
    threadId,
    providerSessionId: "question-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "question-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "question-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const question = (id: string, changes: Partial<ThreadQuestion>): ThreadQuestion => ({
  id,
  prompt: `Question ${id}?`,
  options: [
    { id: "a", label: "A", description: "" },
    { id: "b", label: "B", description: "Second" },
  ],
  recommendedOptionIds: ["b"],
  multiSelect: false,
  state: "open",
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  ...changes,
});
const draft = { chosenOptionIds: ["a"], notes: "Unsent draft", submittedAt: null };

const requested: Array<unknown> = [];
const designAsks: Array<unknown> = [];
const call = (args: Record<string, unknown>, invocation = scope, name = "question_list") =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  }).pipe(
    Effect.provide(
      McpHttpServer.layerQuestionToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(
          Layer.mock(ThreadWorkspace)({
            questionList: (input) =>
              Effect.sync(() => {
                requested.push(input);
                return {
                  questions: [
                    question("Q1", { details: "Why it matters", answer: draft }),
                    question("Q2", {
                      state: "deferred",
                      discussedInMessageId: MessageId.make("discuss"),
                      snooze: {
                        wake: { until: "needed" },
                        note: "Before billing.",
                        since: "2026-01-02T00:00:00.000Z",
                      },
                    }),
                    question("Q3", {
                      state: "answered",
                      answeredBy: "user",
                      answer: { ...draft, notes: "Sent", submittedAt: "2026-01-02T00:00:00.000Z" },
                    }),
                    question("Q4", { state: "replaced", replacedBy: "Q5", answer: draft }),
                  ],
                  more: 1,
                };
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(DesignChoices.DesignChoices)({
            ask: (input) =>
              Effect.suspend(() => {
                designAsks.push(input);
                return input.title === "Too big"
                  ? Effect.fail(new HtmlRender.HtmlRenderPageTooLargeError({ sizeBytes: 1 }))
                  : Effect.succeed({
                      groupId: "G1",
                      questionIds: ["Q3", "Q4"],
                      mockAttachmentIds: ["question-caller-mock-html"],
                    });
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(
                McpToolAccessTestkit.liveThreadShell(id, {
                  runtimeMode: id === fullAccessThreadId ? "full-access" : "approval-required",
                }),
              ),
          }),
        ),
      ),
    ),
  );

const design = {
  title: "Settings layout",
  summary: "The settings page groups its sections.",
  css: ".card{padding:8px}",
  choices: [
    {
      prompt: "How should sections sit?",
      options: [
        {
          id: "tabs",
          title: "Tabs",
          what: "One section at a time.",
          recommended: true,
          mock: "<p>Tabs</p>",
        },
        {
          id: "scroll",
          title: "One scroll",
          what: "Every section on one page.",
          marks: ["current"],
        },
      ],
    },
  ],
};

it.effect("asks a design group on the calling thread, with local images only for full access", () =>
  Effect.gen(function* () {
    const result = yield* call(design, scope, "design_ask");
    expect(result.structuredContent).toEqual({
      group: "G1",
      questionIds: ["Q3", "Q4"],
      mocks: ["question-caller-mock-html"],
    });
    expect(designAsks).toEqual([{ ...design, threadId, localImages: false }]);
    const tooBig = yield* call({ ...design, title: "Too big" }, scope, "design_ask");
    expect(tooBig.isError).toBe(true);
    const outside = yield* call(design, { ...scope, thread: undefined }, "design_ask").pipe(
      Effect.flip,
    );
    expect(outside.message).toContain("not found");
    expect(designAsks).toHaveLength(2);
    const fullAccess = {
      ...scope,
      thread: { ...scope.thread!, threadId: fullAccessThreadId },
    };
    yield* call(design, fullAccess, "design_ask");
    expect(designAsks[2]).toEqual({ ...design, threadId: fullAccessThreadId, localImages: true });
  }),
);

it.effect("lists the calling thread's questions without the user's unsent drafts", () =>
  Effect.gen(function* () {
    const result = yield* call({ all: true });
    expect(requested).toEqual([{ threadId, all: true }]);
    const options = [
      { id: "a", label: "A" },
      { id: "b", label: "B", description: "Second" },
    ];
    expect(result.structuredContent).toEqual({
      questions: [
        {
          id: "Q1",
          state: "open",
          prompt: "Question Q1?",
          details: "Why it matters",
          options,
          recommendedOptionIds: ["b"],
          multiSelect: false,
        },
        {
          id: "Q2",
          state: "deferred",
          snoozed:
            'snoozed until you need it; reopen it only when your work cannot go on without the answer; the user\'s note: "Before billing."',
          discussing: true,
          prompt: "Question Q2?",
          options,
          recommendedOptionIds: ["b"],
          multiSelect: false,
        },
        {
          id: "Q3",
          state: "answered",
          prompt: "Question Q3?",
          options,
          recommendedOptionIds: ["b"],
          multiSelect: false,
          answer: { chosenOptionIds: ["a"], notes: "Sent", by: "user" },
        },
        {
          id: "Q4",
          state: "replaced",
          prompt: "Question Q4?",
          options,
          recommendedOptionIds: ["b"],
          multiSelect: false,
          replacedBy: "Q5",
        },
      ],
      more: 1,
    });
    // Only a thread's own agent reads its questions; outside clients are not offered the tool.
    const outside = yield* call({}, { ...scope, thread: undefined }).pipe(Effect.flip);
    expect(outside.message).toContain("not found");
    expect(requested).toHaveLength(1);
  }),
);

it.effect("rejects deferring a question through question_update", () =>
  Effect.gen(function* () {
    const failed = yield* call({ id: "Q1", state: "deferred" }, scope, "question_update").pipe(
      Effect.flip,
    );
    expect(failed).toBeDefined();
  }),
);
