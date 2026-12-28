// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off - a program of its own without an Effect runtime.
import { gitArguments } from "./gitCommand.ts";
import type { FromWorker, ToWorker } from "./SpawnWorker.ts";
import { hostSpawns } from "./spawnWorkerSource.ts";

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

  const pausedByServer = new Set<string>();
  const handle = hostSpawns((message) => {
    if (message.type !== "data") return void send(message);
    const { id, fd } = message;
    const flow = (paused: boolean) => handle({ type: "flow", id, fd, paused });
    // The channel buffers without limit, so Git waits while the server cannot keep up.
    const room = send(message, undefined, {}, () => {
      if (!pausedByServer.has(`${id}:${fd}`)) flow(false);
    });
    if (!room) flow(true);
  });
  process.on("message", (request: ToWorker) => {
    if (request.type === "spawn" && gitArguments(request) === undefined) {
      const error = { message: "The Git starter starts only Git." };
      send({ type: "error", id: request.id, error } satisfies FromWorker);
      return;
    }
    if (request.type === "flow") {
      const stream = `${request.id}:${request.fd}`;
      if (request.paused) pausedByServer.add(stream);
      else pausedByServer.delete(stream);
    }
    handle(request);
  });
  send({ type: "ready" });
}
