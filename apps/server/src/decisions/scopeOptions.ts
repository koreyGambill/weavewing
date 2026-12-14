import {
  decisionScopeWidens,
  type DecisionScope,
  type DecisionScopeOption,
  type DecisionWidening,
  type ProjectId,
  type ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** The thread a scope is chosen for: its project, and the project's name when it has one. */
export type ScopeThread = { readonly project_id: ProjectId; readonly title: string | null };

/** A live thread's project and project name; undefined for a missing or deleted thread. */
export const readScopeThread = Effect.fn("readScopeThread")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const [thread] = yield* sql<ScopeThread>`
    SELECT thread.project_id, project.title FROM orchestration_v2_projection_threads AS thread
    LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
    WHERE thread.thread_id = ${threadId} AND thread.deleted_at IS NULL
  `;
  return thread;
});

export const scopeTarget = (scope: DecisionScope) =>
  scope.kind === "project" ? scope.projectId : null;

export const sameScope = (a: DecisionScope, b: DecisionScope) =>
  a.kind === b.kind && scopeTarget(a) === scopeTarget(b);

/** The scopes a thread can give what it records, with how many live threads each reaches. */
export const scopeOptionsQuery = Effect.fn("scopeOptionsQuery")(function* (
  sql: SqlClient.SqlClient,
  thread: ScopeThread,
) {
  const [counts] = yield* sql<{ project: number; everywhere: number }>`
    SELECT
      count(*) FILTER (WHERE project_id = ${thread.project_id}) AS project,
      count(*) AS everywhere
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND archived_at IS NULL
  `;
  const options: Array<DecisionScopeOption> = [
    { scope: { kind: "thread" }, threadCount: 1 },
    {
      scope: {
        kind: "project",
        projectId: thread.project_id,
        label: thread.title ?? "this project",
      },
      threadCount: counts?.project ?? 0,
    },
    { scope: { kind: "everywhere" }, threadCount: counts?.everywhere ?? 0 },
  ];
  return options;
});

/**
 * The option matching `scope`, with the server's current label. A scope reaching further than
 * `from` must carry the reach the user accepted, which still has to match.
 */
export function chooseScope(
  options: ReadonlyArray<DecisionScopeOption>,
  from: DecisionScope,
  scope: DecisionScope,
  widening: DecisionWidening | undefined,
): DecisionScope | "scope" | "widen" {
  const option = options.find((entry) => sameScope(entry.scope, scope));
  if (option === undefined) return "scope";
  if (decisionScopeWidens(from, scope) && widening?.threadCount !== option.threadCount)
    return "widen";
  return option.scope;
}
