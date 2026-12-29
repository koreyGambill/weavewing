// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off - a program of its own without an Effect runtime.
import type { FromWorker, SpawnRequest, ToWorker } from "./SpawnWorker.ts";
import { hostSpawns } from "./spawnWorkerSource.ts";

const isGit = (command: string | undefined) => command?.split("/").at(-1) === "git";

/** Whether it runs Git itself, without a shell and with no streams but pipes. */
export function startsGit({ command, args, options }: SpawnRequest): boolean {
  const { shell, stdio } = options;
  if (shell || !Array.isArray(stdio) || stdio.length > 3) return false;
  if (stdio.some((stream) => stream !== "pipe" && stream !== "ignore")) return false;
  // `NonBlockingSpawner` starts it as `env [-C <folder>] -- git <arguments>`.
  const dashes = args[0] === "-C" ? 2 : 0;
  return (
    isGit(command) ||
    (command === "/usr/bin/env" && args[dashes] === "--" && isGit(args[dashes + 1]))
  );
}

/** Runs the Git commands it is asked for. `send` returns whether the channel has room for more. */
export function serveGit(send: (message: FromWorker, sent?: () => void) => boolean) {
  /** Open output streams, and whether the server wants no more of them for now. */
  const outputs = new Map<string, { paused: boolean }>();
  const run = hostSpawns((message) => {
    if (message.type === "data") {
      const { id, fd } = message;
      const key = `${id}:${fd}`;
      if (!outputs.has(key)) outputs.set(key, { paused: false });
      const flow = (paused: boolean) => run({ type: "flow", id, fd, paused });
      // The channel buffers without limit, so Git waits while the server cannot keep up.
      const room = send(message, () => {
        if (outputs.get(key)?.paused === false) flow(false);
      });
      if (!room) flow(true);
      return;
    }
    if (message.type === "eof") outputs.delete(`${message.id}:${message.fd}`);
    if (message.type === "close") for (const fd of [1, 2]) outputs.delete(`${message.id}:${fd}`);
    send(message);
  });
  const handle = (request: ToWorker) => {
    if (request.type === "spawn" && !startsGit(request)) {
      const error = { message: "The Git starter starts only Git." };
      send({ type: "error", id: request.id, error });
      return;
    }
    if (request.type === "flow") {
      const output = outputs.get(`${request.id}:${request.fd}`);
      if (output !== undefined) output.paused = request.paused;
    }
    run(request);
  };
  return { handle, outputs };
}

/**
 * The helper of `GitStarter`. It hears only the server, over the channel it was started with, and
 * leaves when that closes, also after a crash. Git commands still running then finish by themselves.
 */
export function runGitStarter(): void {
  const send = process.send?.bind(process);
  if (send === undefined) throw new Error("The Git starter needs a channel to its server.");
  process.once("disconnect", () => process.exit(0));
  // A service stop signals the whole group, and the server may need Git until it has ended.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {});
  process.on("message", serveGit((message, sent) => send(message, undefined, {}, sent)).handle);
  send({ type: "ready" });
}
