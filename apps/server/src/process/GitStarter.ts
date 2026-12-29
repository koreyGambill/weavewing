// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off globalDate:off globalTimers:off - a platform spawner below the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeSea from "node:sea";
import type * as NodeStream from "node:stream";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import type { GitStarterMode } from "@weave/contracts";
import { supportsEnvChdir } from "@weave/shared/envTrampoline";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { startsGit } from "./gitStarterProcess.ts";
import * as SpawnWorker from "./SpawnWorker.ts";

export const GIT_STARTER_COMMAND = "__git-starter";
const MAX_FAILURES = 3;

/** After a pause of the server its timers run before the messages that wait in the channel. */
const after = (ms: number, check: () => void) =>
  void setTimeout(() => setTimeout(check, 250).unref(), ms).unref();

/** Stands where a signal's name would, so that Effect's error for a lost command carries it. */
const OUTCOME_UNKNOWN = "The helper that starts Git ended. It is unknown whether this command ran.";

/** What to tell the user when `cause` is a Git command lost with the helper. */
export function gitOutcomeUnknown(cause: unknown): string | undefined {
  for (let error = cause; error instanceof Error; error = error.cause) {
    if (error.message.includes(OUTCOME_UNKNOWN)) return OUTCOME_UNKNOWN;
  }
  return undefined;
}

/**
 * Ends a command that the helper can say nothing more about. Git itself goes on: without its number
 * nobody stops it, or whatever has that number later.
 */
const lose = (child: SpawnWorker.WorkerChild) => {
  child.pid = undefined;
  // Its caller waits for the start before it looks at the exit.
  if (!child.spawned) child.emit("spawn");
  child.exit(null, OUTCOME_UNKNOWN as NodeJS.Signals);
  // The caller may only now get the streams of a command that has just started.
  setImmediate(() => {
    for (const fd of [1, 2]) {
      // Output without its end must not pass for all of it, also after a good exit.
      if (!child.ended.has(fd)) child.stdio[fd]?.destroy(new Error(OUTCOME_UNKNOWN));
    }
  });
};

/** An output can fail before anyone reads it, and an error nobody hears would end the server. */
const hearErrors = (output: NodeStream.Readable | null) => {
  if (output === null) return;
  output.on("error", () => {});
  const pipe = output.pipe.bind(output);
  output.pipe = (target, options) => pipe(target, options).on("error", () => {}) as typeof target;
};

/** Compare: on every other hour, swapped each day, so both see the same hours of the day. */
export const onInHour = (now: number) =>
  (Math.floor(now / 3_600_000) + Math.floor(now / 86_400_000)) % 2 === 0;

export interface GitRoute {
  readonly side: "on" | "off" | undefined;
  readonly since: number;
}

/**
 * Starts Git through a small helper process. On Linux a start copies the caller's memory tables,
 * which stops a large server for about 50 ms and the helper for 1.
 */
export class GitStarter implements SpawnWorker.SpawnPool {
  readonly platform = "linux";
  readonly workers = new Set<SpawnWorker.SpawnWorker>();
  readonly command: ReadonlyArray<string>;
  readonly answerMs: number;
  readonly readyMs: number;
  readonly now: () => number;
  helper: NodeChildProcess.ChildProcess | undefined;
  #mode: GitStarterMode = "off";
  /** The current helper. One that was switched off is no longer it, and ends after its last command. */
  #worker: SpawnWorker.SpawnWorker | undefined;
  #ready = false;
  /** When Git last began to go another way, or may have. */
  #since = 0;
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
    readyMs = 5_000,
    now = Date.now,
  } = {}) {
    this.command = command;
    this.answerMs = answerMs;
    this.readyMs = readyMs;
    this.now = now;
  }

  configure(mode: GitStarterMode, onGiveUp: () => void): void {
    this.#mode = mode;
    this.#onGiveUp = onGiveUp;
    this.#failures = 0;
    this.#since = this.now();
    if (mode !== "off") {
      if (this.#worker === undefined) this.#start();
      return;
    }
    const last = this.#worker;
    this.#worker = undefined;
    if (last !== undefined) this.release(last);
  }

  get #inUse(): SpawnWorker.SpawnWorker | undefined {
    const wanted = this.#mode === "on" || (this.#mode === "compare" && onInHour(this.now()));
    return wanted && this.#ready ? this.#worker : undefined;
  }

  /** Which way Git goes now, undefined when the setting is off or it gave up, and since when. */
  get state(): GitRoute {
    const off = this.#mode === "off" || this.#failures >= MAX_FAILURES;
    const hour = this.#mode === "compare" ? Math.floor(this.now() / 3_600_000) * 3_600_000 : 0;
    return {
      side: off ? undefined : this.#inUse === undefined ? "off" : "on",
      since: Math.max(this.#since, hour),
    };
  }

  readonly spawn = (
    command: string,
    args: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ) => {
    if (!startsGit({ command, args, options })) {
      return NodeChildProcess.spawn(command, [...args], options);
    }
    const helper = this.#inUse;
    if (helper === undefined) return NodeChildProcess.spawn(command, [...args], options);
    const child = helper.spawn(++this.#nextId, command, args, options);
    hearErrors(child.stdout);
    hearErrors(child.stderr);
    after(this.answerMs, () => {
      if (!child.spawned && !child.exited) {
        helper.fail(new Error("The Git starter did not answer."));
      }
    });
    return child;
  };

  #start(): void {
    const [command = "", ...args] = this.command;
    const { ELECTRON_RUN_AS_NODE } = process.env;
    const helper = NodeChildProcess.spawn(command, args, {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
      env: {
        // Node would let the buffers of finished commands pile up to about 80 MB; so it stays below 40.
        NODE_OPTIONS: "--max-semi-space-size=1",
        ...(ELECTRON_RUN_AS_NODE === undefined ? {} : { ELECTRON_RUN_AS_NODE }),
      },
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
    this.#worker = worker;
    this.#ready = false;
    helper.once("message", () => {
      if (this.#worker !== worker) return;
      this.#ready = true;
      this.#since = this.now();
    });
    after(this.readyMs, () => {
      if (this.#worker === worker && !this.#ready)
        worker.fail(new Error("The Git starter did not get ready."));
    });
  }

  release(worker: SpawnWorker.SpawnWorker): void {
    if (worker !== this.#worker && worker.children.size === 0) worker.close();
  }

  failed(worker: SpawnWorker.SpawnWorker): void {
    for (const child of worker.children.values()) lose(child);
    if (worker !== this.#worker) return;
    this.#worker = undefined;
    this.#failures += 1;
    this.#since = this.now();
    if (this.#failures < MAX_FAILURES) this.#start();
    else this.#onGiveUp();
  }

  close(): void {
    this.#mode = "off";
    this.#worker = undefined;
    for (const worker of this.workers) worker.close();
  }
}

const server = new GitStarter();
let supported = false;

export const isSupported = () => supported;

/** For telling times with and without the helper apart. */
export const state = () => server.state;

/** Applies the setting, at startup and at each change. */
export const configure = Effect.fn("GitStarter.configure")(function* (mode: GitStarterMode) {
  if (!supported) {
    if (mode === "off") return;
    yield* Effect.logWarning(
      "The gitStarter setting does nothing here. It needs Linux with GNU env.",
    );
    return;
  }
  const run = Effect.runForkWith(yield* Effect.context<never>());
  server.configure(mode, () => {
    run(Effect.logWarning("The Git starter failed too often. Weavewing starts Git itself again."));
  });
  yield* Effect.logInfo("The Git starter setting applies.", { mode });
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
