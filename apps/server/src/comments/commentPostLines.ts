import * as Schema from "effect/Schema";
import { PositiveInt, TrimmedNonEmptyString } from "@weave/contracts";

/** Selects the Git snapshot used for a line comment. */
export const CommentPostTarget = Schema.Union([
  Schema.Struct({ type: Schema.Literal("pullRequest"), number: PositiveInt }),
  Schema.Struct({ type: Schema.Literal("branch"), name: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("head") }),
  Schema.Struct({ type: Schema.Literal("checkpoint") }),
]);

/** An agent's comment reads at most this much of a file at a Git revision. */
export const COMMENT_FILE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * A repository-relative path an agent may name: no absolute path, no `..` and nothing inside
 * `.git`.
 */
export function commentPathProblem(relative: string): string | null {
  const parts = relative.split("/");
  if (relative === "" || relative.startsWith("/") || /^[A-Za-z]:/.test(relative))
    return "path must be relative to the repository root.";
  if (relative.includes("\0") || parts.some((part) => part === "." || part === ".." || part === ""))
    return "path must stay inside the repository.";
  if (parts.some((part) => part.toLowerCase() === ".git"))
    return "Files inside .git cannot be commented on.";
  return null;
}

/**
 * The lines an agent says it commented on, one per line, or why they cannot be: there must be
 * exactly one for each line from `start` to `end`.
 */
export function agentCommentLines(
  text: string,
  start: number,
  end: number,
): { readonly lines: ReadonlyArray<string> } | { readonly problem: string } {
  if (end < start) return { problem: "end must not come before start." };
  const count = end - start + 1;
  const exact = text.replace(/\r\n/g, "\n").split("\n");
  // A final newline may end the last line rather than start a blank one.
  const lines = exact.length === count + 1 && exact.at(-1) === "" ? exact.slice(0, -1) : exact;
  return lines.length === count
    ? { lines }
    : {
        problem: `lines must hold the ${count} line${count === 1 ? "" : "s"} from ${start} to ${end}, one per line; it holds ${lines.length}.`,
      };
}

/**
 * Whether two renderings of the same lines agree exactly, apart from a carriage return ending a
 * line. Trailing spaces count: inside a string they change what the code does.
 */
export const sameCommentLines = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length &&
  left.every((line, index) => line.replace(/\r$/, "") === right[index]!.replace(/\r$/, ""));

/**
 * Whether a remote URL names `host/repository`, for SSH (`git@host:owner/repo.git`,
 * `ssh://git@host/owner/repo`) and HTTPS URLs. Letter case and a `.git` suffix are ignored.
 */
export function remoteNamesRepository(url: string, host: string, repository: string): boolean {
  const trimmed = url.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(trimmed);
  let remoteHost: string;
  let path: string;
  if (scp !== null && !trimmed.includes("://")) {
    remoteHost = scp[1]!;
    path = scp[2]!;
  } else {
    try {
      const parsed = new URL(trimmed);
      remoteHost = parsed.hostname;
      path = parsed.pathname;
    } catch {
      return false;
    }
  }
  const normalized = path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  return (
    remoteHost.toLowerCase() === host.toLowerCase() &&
    normalized.toLowerCase() === repository.toLowerCase()
  );
}

/** The remotes `git remote -v` lists that fetch from `host/repository`, by name. */
export function remotesNamingRepository(
  remoteListing: string,
  host: string,
  repository: string,
): ReadonlyArray<string> {
  const names = new Set<string>();
  for (const line of remoteListing.split("\n")) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
    if (match !== null && remoteNamesRepository(match[2]!, host, repository)) names.add(match[1]!);
  }
  return [...names];
}
