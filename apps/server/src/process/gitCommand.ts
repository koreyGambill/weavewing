import type { SpawnRequest } from "./SpawnWorker.ts";

/** Commands that change nothing, so running one again after a lost answer is safe. */
const READS = new Set([
  "cat-file",
  "for-each-ref",
  "ls-files",
  "ls-tree",
  "merge-base",
  "rev-list",
  "rev-parse",
  "show-ref",
  "status",
]);

const isGit = (command: string | undefined) => command?.split("/").at(-1) === "git";

/** Git's arguments, or undefined for any other program, a shell, or streams that are not pipes. */
export function gitArguments({ command, args, options }: SpawnRequest) {
  const { shell, stdio } = options;
  if (shell || !Array.isArray(stdio) || stdio.length > 3) return undefined;
  if (stdio.some((stream) => stream !== "pipe" && stream !== "ignore")) return undefined;
  if (isGit(command)) return args;
  // `NonBlockingSpawner` starts it as `env [-C <folder>] -- git <arguments>`.
  const dashes = args[0] === "-C" ? 2 : 0;
  return command === "/usr/bin/env" && args[dashes] === "--" && isGit(args[dashes + 1])
    ? args.slice(dashes + 2)
    : undefined;
}

export function onlyReads(args: ReadonlyArray<string>): boolean {
  let index = 0;
  while (args[index]?.startsWith("-"))
    index += args[index] === "-c" || args[index] === "-C" ? 2 : 1;
  return READS.has(args[index] ?? "");
}
