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
const linkedThreadId = ThreadId.make("question-caller-linked");
const goal = "00000000-0000-4000-8000-000000000001";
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
const workspaceWrites: Array<unknown> = [];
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
            questionAsk: (input) =>
              Effect.sync(() => {
                workspaceWrites.push(input);
                return {
                  questions: input.questions.map((_, index) => question(`Q${index + 1}`, {})),
                } as never;
              }),
            questionUpdate: (input) =>
              Effect.sync(() => {
                workspaceWrites.push(input);
                return {
                  questions: [question(input.id, {})],
                  ...(input.correctionText === undefined
                    ? {}
                    : { correction: { id: "Q3", replaced: "Q2", sourceHasAttachments: true } }),
                } as never;
              }),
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
                return input.css === "Too big"
                  ? Effect.fail(new HtmlRender.HtmlRenderPageTooLargeError({ sizeBytes: 1 }))
                  : Effect.succeed({
                      questionIds: ["Q3", "Q4"],
                      mockAttachmentIds: ["question-caller-mock-html"],
                    });
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed({
                ...McpToolAccessTestkit.liveThreadShell(id, {
                  runtimeMode: id === fullAccessThreadId ? "full-access" : "approval-required",
                }),
                ...(id === linkedThreadId
                  ? {
                      linkOrigin: { sessionId: "peer-session", label: "Laptop", access: "auto" },
                    }
                  : {}),
              } as never),
          }),
        ),
      ),
    ),
  );

const design = {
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

it.effect(
  "asks visual questions on the calling thread, with local images only for full access",
  () =>
    Effect.gen(function* () {
      const result = yield* call(design, scope, "design_ask");
      expect(result.structuredContent).toEqual({
        questionIds: ["Q3", "Q4"],
        mocks: ["question-caller-mock-html"],
      });
      expect(designAsks).toEqual([{ ...design, threadId, localImages: false }]);
      const tooBig = yield* call({ ...design, css: "Too big" }, scope, "design_ask");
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

it.effect("reports the correction successor and immediate predecessor", () =>
  Effect.gen(function* () {
    const correction = {
      id: "Q1",
      answer: { notes: "Include auditors." },
      correctionText: "Sorry, I meant to include auditors for Q1.",
    };
    const args = { ...correction, state: "answered" };
    const outside = yield* call(args, { ...scope, thread: undefined }, "question_update").pipe(
      Effect.flip,
    );
    expect(outside.message).toContain("not found");
    for (const invalid of [
      { ...correction, targetGroupId: null },
      { ...args, state: "open" },
      { ...args, targetGroupId: null },
    ]) {
      const writeCount = workspaceWrites.length;
      expect(yield* call(invalid, scope, "question_update")).toMatchObject({ isError: true });
      expect(workspaceWrites).toHaveLength(writeCount);
    }
    const result = yield* call(args, scope, "question_update");
    expect(result.structuredContent).toMatchObject({
      id: "Q3",
      state: "answered",
      replaced: "Q2",
      note: expect.stringContaining(
        "The source message also includes attachments or chat context.",
      ),
    });
    expect(workspaceWrites.at(-1)).toEqual({ ...args, threadId });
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

it.effect("tags and retags questions, and refuses a retag mixed with a state change", () =>
  Effect.gen(function* () {
    workspaceWrites.length = 0;
    yield* call(
      { questions: [{ prompt: "Ship it?", targetGroupId: goal }] },
      scope,
      "question_ask",
    );
    const retagged = yield* call({ id: "Q1", targetGroupId: null }, scope, "question_update");
    expect(retagged.structuredContent).toEqual({ id: "Q1", state: "open", targetGroupId: null });
    expect(workspaceWrites).toEqual([
      { threadId, questions: [{ prompt: "Ship it?", targetGroupId: goal }] },
      { threadId, id: "Q1", targetGroupId: null },
    ]);
    for (const args of [
      { id: "Q1" },
      { id: "Q1", state: "withdrawn", targetGroupId: goal },
      { id: "Q1", targetGroupId: goal, answer: { notes: "Yes" } },
    ]) {
      const refused = yield* call(args, scope, "question_update");
      expect(refused.isError).toBe(true);
    }
    expect(workspaceWrites).toHaveLength(2);
  }),
);

it.effect("refuses a fenced link's work tagging questions with this environment's goals", () =>
  Effect.gen(function* () {
    workspaceWrites.length = 0;
    const linked = { ...scope, thread: { ...scope.thread!, threadId: linkedThreadId } };
    const asked = yield* call(
      { questions: [{ prompt: "Ship it?", targetGroupId: goal }] },
      linked,
      "question_ask",
    );
    expect(asked.isError).toBe(true);
    const retagged = yield* call({ id: "Q1", targetGroupId: goal }, linked, "question_update");
    expect(retagged.isError).toBe(true);
    expect(workspaceWrites).toEqual([]);
    // Its own untagged questions and clearing a tag stay open to it.
    yield* call({ questions: [{ prompt: "Ship it?" }] }, linked, "question_ask");
    yield* call({ id: "Q1", targetGroupId: null }, linked, "question_update");
    expect(workspaceWrites).toHaveLength(2);
  }),
);
