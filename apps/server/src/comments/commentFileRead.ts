// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { isCredentialPath } from "../threadInsights/InstructionFileAllowlist.ts";

/** An agent's comment reads at most this much of a file. */
export const COMMENT_FILE_MAX_BYTES = 2 * 1024 * 1024;

export type CommentFileRead =
  | { readonly kind: "read"; readonly contents: string }
  | { readonly kind: "refused"; readonly reason: string };

const refused = (reason: string): CommentFileRead => ({ kind: "refused", reason });

/**
 * A workspace-relative path an agent may name: no absolute path, no `..` and nothing inside
 * `.git`, whose config can hold credentials.
 */
export function commentPathProblem(relative: string): string | null {
  const parts = relative.split("/");
  if (relative === "" || NodePath.isAbsolute(relative) || /^[A-Za-z]:/.test(relative))
    return "path must be relative to the workspace root.";
  if (parts.includes("..")) return "path must stay inside the workspace.";
  if (parts.includes(".git")) return "Files inside .git cannot be commented on.";
  return null;
}

/**
 * Reads a regular file inside the workspace for an agent's comment. The real path must stay
 * inside the workspace's real path, so a symlink cannot lead out of it, and the file must be a
 * regular file of at most `COMMENT_FILE_MAX_BYTES` that is not a credential.
 */
export async function readWorkspaceFileForComment(input: {
  readonly root: string;
  readonly relative: string;
  readonly home: string;
}): Promise<CommentFileRead> {
  const problem = commentPathProblem(input.relative);
  if (problem !== null) return refused(problem);
  const realRoot = await NodeFSP.realpath(input.root).catch(() => null);
  if (realRoot === null) return refused("This thread's workspace cannot be read.");
  const named = NodePath.join(realRoot, input.relative);
  const realTarget = await NodeFSP.realpath(named).catch(() => null);
  if (realTarget === null) return refused(`${input.relative} is not in this thread's workspace.`);
  const inside = NodePath.relative(realRoot, realTarget);
  if (inside === "" || inside.startsWith("..") || NodePath.isAbsolute(inside))
    return refused(`${input.relative} leads outside this thread's workspace.`);
  if (
    inside.split(NodePath.sep).includes(".git") ||
    isCredentialPath(realTarget, input.home) ||
    isCredentialPath(named, input.home)
  )
    return refused(`${input.relative} may hold credentials, so it cannot be commented on.`);
  // Opened without following links and checked on the open handle, so a swap after the checks
  // above cannot turn the read into a device, a pipe or another file.
  const handle = await NodeFSP.open(
    realTarget,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  ).catch(() => null);
  if (handle === null) return refused(`${input.relative} cannot be opened.`);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return refused(`${input.relative} is not a regular file.`);
    if (stat.size > COMMENT_FILE_MAX_BYTES)
      return refused(`${input.relative} is larger than 2 MB, too large to comment on.`);
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
    return { kind: "read", contents: buffer.subarray(0, bytesRead).toString("utf8") };
  } finally {
    await handle.close();
  }
}
