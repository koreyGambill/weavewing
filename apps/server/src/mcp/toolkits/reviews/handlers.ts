import { OrchestratorMcpFailure, type ThreadWorkspaceError } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { GroupService } from "../../../orchestration-v2/groups/GroupService.ts";
import { ThreadWorkspace, type ListWrite } from "../../../threadWorkspace/ThreadWorkspace.ts";
import { briefContextMap, sourceGroupContext } from "../../../threadWorkspace/briefContextMap.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, readThread } from "../../threadAccess.ts";
import { ReviewToolkit } from "./tools.ts";

const failure = (error: ThreadWorkspaceError) =>
  new OrchestratorMcpFailure({
    code: error.code === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

// The agent's own thread, whose turn's user message is the only one it may settle a task from.
const agentCaller = Effect.map(
  McpInvocationContext.McpInvocationContext,
  (scope) => ({ by: "agent", threadId: scope.thread?.threadId }) as const,
);

/** The items a write touched, compactly, and the user tasks it filed for their cards. */
const listResult = (write: ListWrite) => {
  const changed = new Set(write.changedIds);
  return {
    ...(write.filedTasks.length === 0 ? {} : { filedTasks: [...write.filedTasks] }),
    revision: write.workspace.revision,
    items: write.workspace.items
      .filter((item) => changed.has(item.id))
      .map(({ id, text, state, owner, links, doneAt, ref }) => ({
        id,
        text,
        state,
        owner,
        links,
        doneAt,
        ...(ref === undefined ? {} : { ref }),
      })),
  };
};

/** A read may save repairs to what it loads, which a looks-only thread may not cause. */
const withoutRepairs = Effect.map(McpInvocationContext.McpInvocationContext, (scope) =>
  scope.thread?.looksOnly === true ? { readOnly: true as const } : undefined,
);

export const layer = McpToolAccess.toLayer(ReviewToolkit, {
  thread_brief_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection, scope } = yield* readThread(input.threadId);
      const workspace = yield* ThreadWorkspace;
      const saved = yield* workspace
        .get({ threadId: projection.thread.id, briefOnly: true })
        .pipe(Effect.mapError(failure));
      const groups = yield* Effect.serviceOption(GroupService);
      const groupContext = Option.isSome(groups)
        ? yield* groups.value.list().pipe(
            Effect.map((snapshot) =>
              sourceGroupContext(snapshot, {
                threadId: projection.thread.id,
                environmentId: scope.environmentId,
              }),
            ),
            Effect.orElseSucceed(() => null),
          )
        : null;
      return {
        brief: saved.brief ?? null,
        hasNewerRun: saved.briefHasNewerRun ?? false,
        contextMap: briefContextMap(saved, {
          groups: groupContext,
          includeQuestions:
            scope.capabilities.has("questions") && scope.thread?.threadId === projection.thread.id,
        }),
      };
    }),
  ),
  thread_brief_write: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId);
        const workspace = yield* ThreadWorkspace;
        const brief = yield* workspace
          .updateBrief({ ...input, threadId: projection.thread.id }, yield* agentCaller)
          .pipe(Effect.mapError(failure));
        // The agent has just written the text, so sending it back would only fill its context.
        return { revision: brief.revision, updatedAt: brief.updatedAt };
      }),
  ),
  list_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const workspace = yield* ThreadWorkspace;
      if (input.allThreads) {
        yield* readCaller();
        const entries = yield* workspace.listRead(input).pipe(Effect.mapError(failure));
        yield* Effect.forEach(entries, (entry) => readThread(entry.threadId));
        return entries;
      }
      const { projection } = yield* readThread(input.threadId);
      return yield* workspace
        .listRead({ ...input, threadId: projection.thread.id })
        .pipe(Effect.mapError(failure));
    }),
  ),
  list_update: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId);
        const workspace = yield* ThreadWorkspace;
        return yield* workspace
          .update({ ...input, threadId: projection.thread.id }, yield* agentCaller)
          .pipe(Effect.map(listResult), Effect.mapError(failure));
      }),
  ),
  artifact_write: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId);
        const workspace = yield* ThreadWorkspace;
        const result = yield* workspace
          .artifactWrite({ ...input, threadId: projection.thread.id })
          .pipe(Effect.mapError(failure));
        const artifact = result.artifacts.at(-1)!;
        const version = artifact.versions.at(-1)!;
        return {
          threadId: result.threadId,
          revision: result.revision,
          id: artifact.id,
          title: version.title,
          format: version.format,
          version: version.version,
          createdAt: version.createdAt,
          unansweredQuestions: version.questions.filter(
            (question) => !version.answers[question.id]?.submittedAt,
          ).length,
        };
      }),
  ),
  artifact_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      const workspace = yield* ThreadWorkspace;
      return yield* workspace
        .artifactRead({ ...input, threadId: projection.thread.id }, yield* withoutRepairs)
        .pipe(Effect.mapError(failure));
    }),
  ),
  artifact_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      const workspace = yield* ThreadWorkspace;
      return yield* workspace
        .artifactList({ threadId: projection.thread.id }, yield* withoutRepairs)
        .pipe(Effect.mapError(failure));
    }),
  ),
});
