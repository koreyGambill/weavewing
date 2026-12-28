// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off globalDate:off globalTimers:off - a platform spawner below the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeSea from "node:sea";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import type { GitStarterMode } from "@weave/contracts";
import { supportsEnvChdir } from "@weave/shared/envTrampoline";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { gitArguments, onlyReads } from "./gitCommand.ts";
import * as SpawnWorker from "./SpawnWorker.ts";
import { hostSpawns } from "./spawnWorkerSource.ts";

export const GIT_STARTER_COMMAND = "__git-starter";
const MAX_FAILURES = 3;
const EXIT_POLL_MS = 50;

/** Stands where a signal's name would, so that Effect's error for a lost command carries it. */
const OUTCOME_UNKNOWN = "The helper that starts Git ended. It is unknown whether this command ran.";

/** What to tell the user when `cause` is a Git command lost with the helper. */
export function gitOutcomeUnknown(cause: unknown): string | undefined {
  for (let error = cause; error instanceof Error; error = error.cause) {
    if (error.message.includes(OUTCOME_UNKNOWN)) return OUTCOME_UNKNOWN;
  }
  return undefined;
}

/** This process as a host, for a command that is run again. */
const HERE = {
  threadId: 0,
  on: () => {},
  ref: () => {},
  unref: () => {},
  terminate: async () => {},
};

const hasEnded = (pid: number) => {
  try {
    // After the last `)`, since the name before it can hold anything. Z: ended, but not collected.
    return /^ Z/.test(NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8").split(")").at(-1) ?? "");
  } catch {
    return true;
  }
};

/** Compare: on every other hour, swapped each day, so both see the same hours of the day. */
export const onInHour = (now: number) =>
  (Math.floor(now / 3_600_000) + Math.floor(now / 86_400_000)) % 2 === 0;

/**
 * Starts Git through a small helper process. On Linux a start copies the caller's memory tables,
 * which stops a large server for about 50 ms and the helper for 1.
 */
export class GitStarter implements SpawnWorker.SpawnPool {
  readonly platform = "linux";
  readonly workers = new Set<SpawnWorker.SpawnWorker>();
  readonly command: ReadonlyArray<string>;
  readonly answerMs: number;
  readonly now: () => number;
  helper: NodeChildProcess.ChildProcess | undefined;
  #mode: GitStarterMode = "off";
  #ready: SpawnWorker.SpawnWorker | undefined;
  #failures = 0;
  #nextId = 0;
  #onGiveUp: () => void = () => {};

  constructor({
    command = [
      process.execPath,
      ...(NodeSea.isSea() ? [] : [process.argv[1] ?? ""]),
      GIT_STARTER_COMMAND,
    ],
    answerMs = 2_000,
    now = Date.now,
  } = {}) {
    this.command = command;
    this.answerMs = answerMs;
    this.now = now;
  }

  configure(mode: GitStarterMode, onGiveUp: () => void): void {
    this.#mode = mode;
    this.#onGiveUp = onGiveUp;
    if (mode !== "off") this.#start();
  }

  /** Whether Git goes through the helper now, or undefined when the setting is off or it gave up. */
  get state(): "on" | "off" | undefined {
    if (this.#mode === "off" || this.#failures >= MAX_FAILURES) return undefined;
    return this.#mode === "on" || onInHour(this.now()) ? "on" : "off";
  }

  readonly spawn = (
    command: string,
    args: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ) => {
    const helper = this.state === "on" ? this.#ready : undefined;
    if (helper === undefined || gitArguments({ command, args, options }) === undefined) {
      return NodeChildProcess.spawn(command, [...args], options);
    }
    const child = helper.spawn(++this.#nextId, command, args, options);
    const check = () => {
      if (child.worker === helper && !child.spawned && !child.exited) {
        helper.fail(new Error("The Git starter did not answer."));
      }
    };
    // After a pause of the server its timers run before the answers that wait in the channel.
    setTimeout(() => setTimeout(check, 250).unref(), this.answerMs).unref();
    return child;
  };

  #start(): void {
    const [command = "", ...args] = this.command;
    const { ELECTRON_RUN_AS_NODE } = process.env;
    const helper = NodeChildProcess.spawn(command, args, {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
      env: ELECTRON_RUN_AS_NODE === undefined ? {} : { ELECTRON_RUN_AS_NODE },
    });
    this.helper = helper;
    const worker = new SpawnWorker.SpawnWorker(this, {
      threadId: 0,
      postMessage: (message) =>
        void helper.send(message, (error) => {
          if (error) worker.fail(error);
        }),
      // The channel closes after its last message; the exit can come before answers in it.
      on: (event: string, listener: (...values: Array<never>) => void) =>
        helper.on(event === "exit" ? "disconnect" : event, listener as () => void),
      ref: () => {
        helper.ref();
        helper.channel?.ref();
      },
      unref: () => {
        helper.unref();
        helper.channel?.unref();
      },
      terminate: async () => helper.kill("SIGKILL"),
    });
    this.workers.add(worker);
    helper.once("message", () => {
      if (!worker.closed) this.#ready = worker;
    });
  }

  release(): void {}

  failed(worker: SpawnWorker.SpawnWorker): void {
    this.#ready = undefined;
    this.#failures += 1;
    for (const child of worker.children.values()) this.#recover(child);
    if (this.#failures < MAX_FAILURES) this.#start();
    else this.#onGiveUp();
  }

  #recover(child: SpawnWorker.WorkerChild): void {
    if (child.exited) return child.abandon();
    const end = () => {
      // Its caller waits for the start before it looks at the exit.
      if (!child.spawned) child.emit("spawn");
      child.exit(null, OUTCOME_UNKNOWN as NodeJS.Signals);
      child.abandon();
    };
    const { request, pid } = child;
    if (request !== undefined && !child.used && onlyReads(gitArguments(request) ?? [])) {
      const here: SpawnWorker.SpawnWorker = new SpawnWorker.SpawnWorker(this, {
        ...HERE,
        postMessage: hostSpawns((message) => here.onMessage(message)),
      });
      // Its caller may have heard of the first start already and no longer listens for this.
      if (child.spawned) child.once("error", end);
      here.launch(child, request);
      if (child.stdin?.writableEnded) here.post({ type: "end", id: child.id, fd: 0 });
      return;
    }
    // Reported as ended, it would be sent a stop signal, perhaps in the middle of a write.
    const wait = () => {
      if (pid === undefined || hasEnded(pid)) end();
      else setTimeout(wait, EXIT_POLL_MS).unref();
    };
    wait();
  }

  close(): void {
    this.#failures = MAX_FAILURES;
    this.#ready = undefined;
    for (const worker of this.workers) worker.close();
  }
}

const server = new GitStarter();
let supported = false;

/** "on" or "off" while the setting is on, for telling times with and without the helper apart. */
export const state = () => server.state;

/** Applies the setting, once at startup. */
export const configure = Effect.fn("GitStarter.configure")(function* (mode: GitStarterMode) {
  if (mode === "off") return;
  if (!supported) {
    yield* Effect.logWarning(
      "The gitStarter setting does nothing here. It needs Linux with GNU env.",
    );
    return;
  }
  const run = Effect.runForkWith(yield* Effect.context<never>());
  server.configure(mode, () => {
    run(Effect.logWarning("The Git starter failed too often. Weavewing starts Git itself again."));
  });
  yield* Effect.logInfo("Git starts through a helper process.", { mode });
});

/** The server's spawner: `GitStarter` where it works, the one it had elsewhere. */
export const layerServer = Layer.unwrap(
  Effect.gen(function* () {
    supported =
      (yield* HostProcess.Platform) === "linux" && (yield* Effect.promise(supportsEnvChdir));
    if (!supported) return SpawnWorker.layerServer;
    yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
    return NodeChildProcessSpawner.layerWithSpawn(server.spawn);
  }),
);
