import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  GroupError,
  ProviderInstanceId,
  ThreadId,
  ThreadWorkspaceError,
  type ThreadWorkspaceGetInput,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ListCaller } from "../../../threadWorkspace/ThreadWorkspace.ts";
import { McpSchema, McpServer } from "effect/ai";
import { ThreadWorkspace, emptyWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import { GroupService } from "../../../orchestration-v2/groups/GroupService.ts";
import { sourceGroupFixture } from "../../../threadWorkspace/sourceGroups.testkit.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import type { BriefContextMap } from "../../../threadWorkspace/briefContextMap.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
const threadId = ThreadId.make("list-caller");
const targetId = ThreadId.make("list-target");
const question = (id: string, prompt: string, state: "open" | "deferred") => ({
  id,
  prompt,
  options: [],
  recommendedOptionIds: [],
  multiSelect: false,
  state,
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
});
const workspace = {
  ...emptyWorkspace(threadId),
  revision: 3,
  items: Array.from({ length: 40 }, (_, index) => ({
    id: `item-${index}`,
    text: `Task ${index}`,
    state: "open" as const,
    owner: "agent" as const,
    links: [],
    doneAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    parentId: null,
    details: "Private migration details ".repeat(100),
  })),
  artifacts: [
    {
      id: "design",
      title: "Design",
      format: "markdown" as const,
      versions: [
        {
          version: 1,
          title: "Design",
          format: "markdown" as const,
          content: "Saved",
          questions: [],
          answers: {
            draft: { chosenOptionIds: [], notes: "Private", submittedAt: null },
            submitted: {
              chosenOptionIds: [],
              notes: "Public",
              submittedAt: "2026-01-01T00:00:00.000Z",
            },
          },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
  ],
  questions: [
    question("Q1", "Ship the migration Friday?", "open"),
    question("Q2", "Snoozed rollout question", "deferred"),
  ],
};
const mutationWorkspace = (
  changes: ReadonlyArray<{
    readonly id?: string | undefined;
    readonly text?: string | undefined;
    readonly owner?: "agent" | "you" | undefined;
  }>,
) => ({
  ...workspace,
  revision: 4,
  items: [
    ...changes
      .filter((item) => item.id === undefined)
      .map((item, index) => ({
        ...workspace.items[0]!,
        id: `created-${index}`,
        text: item.text ?? "",
        ...(item.owner === "you" ? { owner: "you" as const, ref: "T7" } : {}),
      })),
    ...workspace.items,
  ],
});
const scope: Invocation.McpInvocationScope = {
  environmentId: EnvironmentId.make("review-environment"),
  requestNamespace: "review-session",
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
  thread: {
    threadId,
    providerSessionId: "review-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
};
const groups = sourceGroupFixture({ environmentId: scope.environmentId, threadId });
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "review-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "review-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const callers: ListCaller[] = [];
const workspaceReads: ThreadWorkspaceGetInput[] = [];
// What the service reports a write changed and filed, as the locked mutation does.
const listWrite = (changes: Parameters<typeof mutationWorkspace>[0], threadId?: ThreadId) => {
  const written = { ...mutationWorkspace(changes), ...(threadId ? { threadId } : {}) };
  const requested = new Set(changes.flatMap((change) => (change.id ? [change.id] : [])));
  const changed = written.items.filter(
    (item) => requested.has(item.id) || item.id.startsWith("created-"),
  );
  return {
    workspace: written,
    changedIds: changed.map((item) => item.id),
    filedTasks: changed.flatMap((item) => ("ref" in item && item.ref ? [item.ref] : [])),
  };
};
const call = (
  name: string,
  args: Record<string, unknown>,
  invocation = scope,
  missingOwner = false,
  groupLookup: "success" | "failure" | "absent" = "absent",
) =>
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
      McpHttpServer.layerReviewToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(
          groupLookup === "absent"
            ? Layer.empty
            : Layer.mock(GroupService)({
                list: (filter) => {
                  expect(filter).toBeUndefined();
                  return groupLookup === "success"
                    ? Effect.succeed(groups.snapshot)
                    : Effect.fail(
                        new GroupError({ reason: "storage", cause: "private storage error" }),
                      );
                },
              }),
        ),
        Layer.provide(
          Layer.mock(ThreadWorkspace)({
            get: (input) => {
              workspaceReads.push(input);
              return Effect.succeed({
                ...workspace,
                questions: [
                  ...workspace.questions,
                  { ...question("Q3", "Paused child?", "open"), targetGroupId: groups.child.id },
                  { ...question("Q4", "Missing goal?", "open"), targetGroupId: groups.missing },
                  {
                    ...question("Q5", "Initiative decision?", "open"),
                    targetGroupId: groups.initiative.id,
                  },
                ],
              });
            },
            updateBrief: ({ expectedRevision, text }, caller) =>
              expectedRevision === 0
                ? Effect.succeed({
                    text,
                    revision: 1,
                    author: caller.by,
                    updatedAt: "2026-01-01T00:00:00.000Z",
                    sourceThreadId: threadId,
                    sourceRunId: null,
                    sourceRunAt: null,
                  })
                : Effect.fail(
                    new ThreadWorkspaceError({ code: "conflict", message: "Read again." }),
                  ),
            listRead: ({ allThreads }) =>
              Effect.succeed([
                {
                  threadId: allThreads ? targetId : threadId,
                  threadTitle: "List",
                  revision: 3,
                  items: [],
                  summaryNotes: "",
                  childPreamble: "",
                },
              ]),
            update: ({ threadId, expectedRevision, changes }, caller) =>
              (callers.push(caller), expectedRevision === 3)
                ? Effect.succeed(listWrite(changes, threadId))
                : Effect.fail(
                    new ThreadWorkspaceError({ code: "conflict", message: "Read again." }),
                  ),
            artifactWrite: () => Effect.succeed({ ...workspace, revision: 4 }),
            artifactList: () =>
              Effect.succeed([
                {
                  id: "design",
                  title: "Design",
                  format: "markdown",
                  version: 2,
                  unansweredQuestions: 0,
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ]),
            artifactRead: ({ version }) =>
              Effect.succeed({
                questions: [],
                answers: {},
                version: version ?? 2,
                title: "Design",
                format: "markdown",
                content: "Saved",
                createdAt: "2026-01-01T00:00:00.000Z",
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(
                missingOwner && id === targetId
                  ? null
                  : liveThreadShell(
                      id,
                      id === threadId
                        ? { runtimeMode: "approval-required", interactionMode: "plan" }
                        : {},
                    ),
              ),
            getProjectThreadRecords: ({ threadId: id }) =>
              Effect.succeed(idleThreadProjection(liveThreadShell(id))),
          }),
        ),
      ),
    ),
  );

const failureCode = (result: McpSchema.CallToolResult) => {
  const block = result.content[0];
  return result.isError && block?.type === "text" ? JSON.parse(block.text).code : undefined;
};

it.effect("reads and updates the calling thread and reports revision conflicts", () =>
  Effect.gen(function* () {
    const read = yield* call("list_read", {});
    expect(read.structuredContent).toMatchObject([{ threadId, revision: 3 }]);
    const update = yield* call("list_update", { expectedRevision: 3, changes: [{ text: "Ship" }] });
    expect(update.structuredContent).toMatchObject({ revision: 4 });
    expect(failureCode(yield* call("list_update", { expectedRevision: 2, changes: [] }))).toBe(
      "invalid_request",
    );
  }),
);
it.effect("reads and writes a brief and rejects stale, cross-thread, and read-only writes", () =>
  Effect.gen(function* () {
    const input = { expectedRevision: 0, text: "Historical decision." };
    const reader: Invocation.McpInvocationScope = {
      ...scope,
      thread: undefined,
      client: { sessionId: "reader", label: "Reader", access: "read-only" },
    };
    expect(
      (yield* call("thread_brief_read", { threadId }, reader)).structuredContent,
    ).toMatchObject({
      brief: null,
      hasNewerRun: false,
      contextMap: {
        openWork: expect.any(Array),
        artifacts: [expect.objectContaining({ id: "design" })],
        openQuestions: [],
      },
    });
    expect(workspaceReads.at(-1)).toEqual({ threadId, briefOnly: true });
    expect((yield* call("thread_brief_write", input)).structuredContent).toMatchObject({
      brief: { text: input.text, revision: 1, author: "agent" },
    });
    expect(failureCode(yield* call("thread_brief_write", { ...input, expectedRevision: 2 }))).toBe(
      "invalid_request",
    );
    expect(failureCode(yield* call("thread_brief_write", { ...input, threadId: targetId }))).toBe(
      "runtime_mode_escalation_denied",
    );
    expect(failureCode(yield* call("thread_brief_write", { ...input, threadId }, reader))).toBe(
      "capability_denied",
    );
  }),
);
it.effect("returns a bounded context map without item details or artifact answers", () =>
  Effect.gen(function* () {
    const read = (yield* call("thread_brief_read", {})).structuredContent as {
      readonly contextMap: {
        readonly openWork: ReadonlyArray<unknown>;
        readonly artifacts: ReadonlyArray<unknown>;
        readonly omitted?: { readonly openWork: number };
      };
    };
    expect(read.contextMap.openWork).toHaveLength(30);
    expect(read.contextMap.omitted?.openWork).toBe(10);
    expect(read.contextMap.artifacts).toEqual([
      expect.objectContaining({ id: "design", version: 1, unansweredQuestions: 0 }),
    ]);
    expect(JSON.stringify(read)).not.toContain("Private");
  }),
);
it.effect(
  "includes open questions only for a caller with question access reading its own brief",
  () =>
    Effect.gen(function* () {
      const questionsOf = (result: McpSchema.CallToolResult) =>
        (result.structuredContent as { readonly contextMap: BriefContextMap }).contextMap
          .openQuestions;
      const withQuestions: Invocation.McpInvocationScope = {
        ...scope,
        capabilities: new Set(["orchestration", "questions"]),
      };
      const restricted = yield* call("thread_brief_read", {});
      expect(questionsOf(restricted)).toEqual([]);
      expect(JSON.stringify(restricted.structuredContent)).not.toContain("Ship the migration");
      expect(questionsOf(yield* call("thread_brief_read", {}, withQuestions))).toEqual([
        { id: "Q1", prompt: "Ship the migration Friday?" },
      ]);
      const other = yield* call("thread_brief_read", { threadId: targetId }, withQuestions);
      expect(questionsOf(other)).toEqual([]);
      expect(JSON.stringify(other.structuredContent)).not.toContain("Ship the migration");
    }),
);
it.effect("checks every thread in an all-threads read", () =>
  Effect.gen(function* () {
    const read = yield* call("list_read", { allThreads: true }, scope, true);
    expect(failureCode(read)).toBe("thread_not_found");
    expect(read.structuredContent).toBeUndefined();
  }),
);
it.effect("checks cross-thread write mode limits and read-only access", () =>
  Effect.gen(function* () {
    expect(
      failureCode(
        yield* call("list_update", { threadId: targetId, expectedRevision: 3, changes: [] }),
      ),
    ).toBe("runtime_mode_escalation_denied");
    const invocation: Invocation.McpInvocationScope = {
      ...scope,
      thread: undefined,
      client: { sessionId: "reader", label: "Reader", access: "read-only" },
    };
    expect(
      failureCode(
        yield* call(
          "artifact_write",
          { threadId, expectedRevision: 3, title: "Design", format: "markdown", content: "Saved" },
          invocation,
        ),
      ),
    ).toBe("capability_denied");
    expect(
      (yield* call("artifact_read", { threadId, id: "design", version: 1 }, invocation))
        .structuredContent,
    ).toMatchObject({ version: 1, content: "Saved" });
  }),
);
it.effect("exposes the list, brief and artifact schemas", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const tools = server.tools
      .map(({ tool }) => tool)
      .filter((tool) =>
        /^(list_|artifact_|thread_brief_|thread_workspace_|review_)/.test(tool.name),
      );
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "artifact_list",
      "artifact_read",
      "artifact_write",
      "list_read",
      "list_update",
      "thread_brief_read",
      "thread_brief_write",
    ]);
    expect(
      tools.find((tool) => tool.name === "artifact_write")?.inputSchema.properties,
    ).toHaveProperty("format");
    expect(
      tools.find((tool) => tool.name === "list_update")?.inputSchema.properties,
    ).not.toHaveProperty("brief");
    expect(tools.find((tool) => tool.name === "thread_brief_read")?.annotations?.readOnlyHint).toBe(
      true,
    );
    expect(
      tools.find((tool) => tool.name === "thread_brief_write")?.annotations?.readOnlyHint,
    ).toBe(false);
  }).pipe(
    Effect.provide(
      McpHttpServer.layerReviewToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(Layer.mock(ThreadWorkspace)({})),
        Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
      ),
    ),
  ),
);

it.effect.each(["list_update", "artifact_write"])(
  "%s omits artifact contents and answer history",
  (name) =>
    Effect.gen(function* () {
      const result = yield* call(name, {
        expectedRevision: 3,
        ...(name === "list_update"
          ? { changes: [] }
          : { title: "Design", format: "markdown", content: "Saved" }),
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).not.toHaveProperty("artifacts");
      expect(result.structuredContent).not.toHaveProperty("answers");
      expect(result.structuredContent).not.toHaveProperty("content");
      if (name === "artifact_write")
        expect(result.structuredContent).toEqual({
          threadId,
          revision: 4,
          id: "design",
          title: "Design",
          format: "markdown",
          version: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
          unansweredQuestions: 0,
        });
      else expect(result.structuredContent).toEqual({ revision: 4, items: [] });
      expect(JSON.stringify(result.structuredContent)).not.toContain("Private");
    }),
);

it.effect("list_update returns compact changed items in a 40-item list", () =>
  Effect.gen(function* () {
    const changes = [{ id: "item-39", text: "Task 39" }];
    const result = yield* call("list_update", {
      expectedRevision: 3,
      changes,
    });
    expect(result.structuredContent).toEqual({
      revision: 4,
      items: [
        {
          id: "item-39",
          text: "Task 39",
          state: "open",
          owner: "agent",
          links: [],
          doneAt: null,
        },
      ],
    });
    expect(JSON.stringify(result.structuredContent).length).toBe(114);
    const batch = Array.from({ length: 11 }, (_, index) => ({
      id: `item-${index + 29}`,
      text: `Task ${index + 29}`,
    }));
    const updated = yield* call("list_update", {
      expectedRevision: 3,
      changes: batch,
    });
    expect(JSON.stringify(updated.structuredContent).length).toBe(1014);
    const additions = [{ text: "New item" }];
    const created = yield* call("list_update", {
      expectedRevision: 3,
      changes: additions,
    });
    expect(created.structuredContent).toMatchObject({
      revision: 4,
      items: [{ id: "created-0", text: "New item" }],
    });
    expect(JSON.stringify(created.structuredContent)).not.toContain("details");
  }),
);

it.effect("passes the calling thread to the service, which reads that turn's user message", () =>
  Effect.gen(function* () {
    callers.length = 0;
    yield* call("list_update", {
      expectedRevision: 3,
      changes: [{ id: "item-1", state: "done", settledFromUser: true }],
    });
    expect(callers).toEqual([{ by: "agent", threadId }]);
  }),
);

it.effect("names the user tasks a call filed so their cards go at the call", () =>
  Effect.gen(function* () {
    const result = yield* call("list_update", {
      expectedRevision: 3,
      changes: [{ text: "Rotate the staging webhook secret", owner: "you" }],
    });
    expect(result.structuredContent).toMatchObject({ filedTasks: ["T7"] });
    const edit = yield* call("list_update", {
      expectedRevision: 3,
      changes: [{ id: "item-1", text: "Ship" }],
    });
    expect(edit.structuredContent).not.toHaveProperty("filedTasks");
  }),
);

it.effect.each(["success", "failure", "absent"] as const)(
  "scopes initiative references and keeps the brief readable when group lookup is %s",
  (lookup) =>
    Effect.gen(function* () {
      const result = yield* call(
        "thread_brief_read",
        {},
        {
          ...scope,
          capabilities: new Set(["orchestration", "questions"]),
        },
        false,
        lookup,
      );
      expect(result.isError).toBeFalsy();
      const { contextMap } = result.structuredContent as { contextMap: BriefContextMap };
      expect(contextMap.openQuestions.map(({ id }) => id)).toEqual(
        lookup === "success" ? ["Q5", "Q1"] : ["Q1"],
      );
      if (lookup === "success") {
        expect(contextMap.goals).toEqual([
          expect.objectContaining({ kind: "initiative", lead: true }),
          expect.objectContaining({ name: "Watched child", relation: "watches", lead: false }),
          expect.objectContaining({ name: "Closed goal", relation: "member", lead: false }),
        ]);
      } else {
        expect(contextMap.basis).toContain("could not be read");
        expect(contextMap.goals).toBeUndefined();
      }
      expect(JSON.stringify(result)).not.toContain("Private foreign");
      expect(JSON.stringify(result)).not.toContain("Private paused ancestor");
    }),
);
