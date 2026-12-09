import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";

type DelegateShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "lineage"
  | "forkedFrom"
  | "settledOverride"
  | "pinnedAt"
  | "archivedAt"
>;

/**
 * A delegate the server may still settle. The server also requires a delivered, successful result,
 * which the shell does not carry, so this only decides whether the action is worth offering.
 */
function isOpenDelegate(shell: DelegateShell): boolean {
  return (
    shell.lineage.relationshipToParent === "subagent" &&
    shell.forkedFrom?.type === "node" &&
    shell.settledOverride === null &&
    shell.pinnedAt === null &&
    shell.archivedAt === null
  );
}

/** Whether any delegate below `threadId`, at any depth, is still open. */
export function hasOpenDelegateBelow(
  shells: ReadonlyArray<DelegateShell>,
  target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
): boolean {
  const children = new Map<ThreadId, DelegateShell[]>();
  for (const shell of shells) {
    const parentId = shell.lineage.parentThreadId;
    if (
      shell.environmentId !== target.environmentId ||
      shell.lineage.relationshipToParent !== "subagent" ||
      parentId === null
    )
      continue;
    children.set(parentId, [...(children.get(parentId) ?? []), shell]);
  }
  const visited = new Set<ThreadId>([target.threadId]);
  const parents = [target.threadId];
  for (const parentId of parents) {
    for (const child of children.get(parentId) ?? []) {
      if (isOpenDelegate(child)) return true;
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      parents.push(child.id);
    }
  }
  return false;
}

/**
 * An open delegate in the project, to name the project in a project-wide settle,
 * or null when nothing there is left to settle.
 */
export function openDelegateInProject(
  shells: ReadonlyArray<DelegateShell>,
  project: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
): ThreadId | null {
  return (
    shells.find(
      (shell) =>
        shell.environmentId === project.environmentId &&
        shell.projectId === project.projectId &&
        isOpenDelegate(shell),
    )?.id ?? null
  );
}
