import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId, ScopedProjectRef } from "@weave/contracts";

import type { SettleDelegatesTarget } from "./delegateSettlement";

/**
 * Whether a thread can have delegates to settle. Shells omit finished, idle subagents, so this
 * cannot ask whether any delegate is still open; the server settles nothing when none is.
 */
export function canHaveDelegates(thread: Pick<EnvironmentThreadShell, "lineage">): boolean {
  return thread.lineage.relationshipToParent !== "subagent";
}

/**
 * One target per project the caller may settle in, named by any listed thread there, since a
 * project-wide settle needs only the project.
 */
export function projectSettleTargets(
  projects: ReadonlyArray<ScopedProjectRef>,
  shells: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId">>,
  canSettle: (environmentId: EnvironmentId) => boolean,
): ReadonlyArray<SettleDelegatesTarget> {
  return projects.flatMap((project) => {
    if (!canSettle(project.environmentId)) return [];
    const thread = shells.find(
      (shell) =>
        shell.environmentId === project.environmentId && shell.projectId === project.projectId,
    );
    return thread === undefined
      ? []
      : [{ environmentId: project.environmentId, threadId: thread.id }];
  });
}
