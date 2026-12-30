import { isHostPath, isNetworkPath, workspaceRelativeFilePath } from "@weave/shared/path";

import { joinHostPath } from "./filePath";

/** Why a file outside every project is read-only until it is allowed, or stays so. */
export type OutsideProjects = "ask" | "no-project" | "network";

/** Where a file is read and saved, which the server allows only from a workspace it knows. */
export interface FileTarget {
  readonly cwd: string;
  readonly relativePath: string;
  /** Present when no project holds the file, so only the user's own permission can open it to edits. */
  readonly outside?: OutsideProjects;
}

/**
 * Where a file shown in `folder` is read and saved, when `folder` may be no workspace itself.
 * `workspaces` are the environment's project folders and worktrees. A file in none of them goes by
 * its full path from `askFrom`, one of those projects.
 */
export function fileTargetIn(
  folder: string,
  path: string,
  workspaces: ReadonlyArray<string>,
  askFrom: string | null,
): FileTarget {
  const inWorkspace = (candidate: string) =>
    workspaces.some((root) => workspaceRelativeFilePath(candidate, root) !== null);
  if (!isHostPath(path) && inWorkspace(folder)) return { cwd: folder, relativePath: path };
  const fullPath = isHostPath(path) ? path : joinHostPath(folder, path);
  const cwd = workspaces
    .filter((root) => workspaceRelativeFilePath(fullPath, root) !== null)
    .toSorted((left, right) => right.length - left.length)[0];
  const relativePath = cwd === undefined ? null : workspaceRelativeFilePath(fullPath, cwd);
  if (cwd !== undefined && relativePath !== null && relativePath !== ".")
    return { cwd, relativePath };
  // The server reads a network path only from the share it is on.
  if (isNetworkPath(fullPath)) return { cwd: folder, relativePath: fullPath, outside: "network" };
  return askFrom === null
    ? { cwd: folder, relativePath: fullPath, outside: "no-project" }
    : { cwd: askFrom, relativePath: fullPath, outside: "ask" };
}
