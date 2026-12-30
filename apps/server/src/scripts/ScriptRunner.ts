import {
  SCRIPT_OUTPUT_SHOWN_CHARS,
  ScriptError,
  type ScheduledTaskId,
  type ScriptOutputEvent,
  ScriptRunId,
  type ScriptRunState,
} from "@weave/contracts";
import { signalProcessGroup } from "@weave/provider-core/server/processGroup";
import * as HostProcess from "@weave/shared/HostProcess";
import { resolveSpawnCommand } from "@weave/shared/shell";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeStoreReads } from "../profiles/homes.ts";
import { legacyOwnerStartTimeCommand } from "../legacyServerOwner.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  shouldExcludeTerminalEnvKey,
  stripAppImageRuntimeEnv,
} from "../terminal/inheritedEnvironment.ts";
import * as ScriptCatalog from "./ScriptCatalog.ts";
import { ScriptOutput } from "./scriptOutput.ts";

const RUNS_KEPT_PER_SCRIPT = 50;
const FORCE_KILL_AFTER = Duration.seconds(10);
/** Something the script left in the background can hold its output open after it ended. */
const OUTPUT_GRACE = Duration.seconds(1);
const OUTPUT_EVERY = Duration.millis(250);
const LEFTOVER_CHECK = Duration.millis(250);

/** Runs the user's scripts, one run per script at a time. */
export class ScriptRunner extends Context.Service<
  ScriptRunner,
  {
    /**
     * Returns once the run is recorded; the script goes on by itself. The effect it returns waits
     * until the run is over and the script is free again. `publish` runs before that, so no other
     * run can change the result while it is used.
     */
    readonly start: (
      path: string,
      automation?: {
        readonly id: ScheduledTaskId;
        readonly publish: (ended: EndedScript) => Effect.Effect<void>;
      },
    ) => Effect.Effect<Effect.Effect<void>, ScriptError>;
    /** Asks the script and everything it started to end, and forces it after ten seconds. */
    readonly stop: (path: string) => Effect.Effect<void, ScriptError>;
    /** What the newest run printed, then what it and later runs print. */
    readonly output: (path: string) => Stream.Stream<ScriptOutputEvent, ScriptError>;
  }
>()("weave/scripts/ScriptRunner") {}

interface ActiveRun {
  /** Normal output alone, which is the result of a script that writes no file. */
  readonly printed: ScriptOutput;
  /** Normal output was read to its end. */
  printedWhole: boolean;
  readonly id: ScriptRunId;
  readonly output: ScriptOutput;
  readonly stop: Deferred.Deferred<void>;
}

export interface EndedScript extends Outcome {
  readonly name: string;
  readonly outputFile: string | null;
  /** Normal output, whether its beginning is missing, and whether it was read to its end. */
  readonly printed: { readonly text: string; readonly cut: boolean; readonly whole: boolean };
}

interface Outcome {
  readonly state: Exclude<ScriptRunState, "running">;
  readonly exitCode: number | null;
  readonly error: string | null;
}

interface OpenRunRow {
  readonly id: string;
  readonly path: string;
  readonly process_id: number | null;
  readonly process_started: string | null;
}

const storageError = (cause: unknown) => new ScriptError({ reason: "storage", cause });
const failed = (error: string | null, exitCode: number | null = null): Outcome => ({
  state: "failed",
  exitCode,
  error,
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const processes = yield* ProcessRunner.ProcessRunner;
  const catalog = yield* ScriptCatalog.ScriptCatalog;
  const platform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  const serviceScope = yield* Effect.scope;
  const active = new Map<string, ActiveRun>();
  const newestRun = new Map<string, ScriptRunId>();
  /** Scripts whose run from before a crash is still being ended. */
  const clearing = new Set<string>();

  const scriptEnvironment = () =>
    stripAppImageRuntimeEnv(
      Object.fromEntries(
        Object.entries(hostEnvironment).filter(([key]) => !shouldExcludeTerminalEnvKey(key)),
      ),
    );

  /** When the process began, null when there is none, undefined when that cannot be told. */
  const processStarted = Effect.fnUntraced(function* (pid: number) {
    if (platform === "win32") return undefined;
    const result = yield* processes
      .run({ ...legacyOwnerStartTimeCommand(pid, platform), timeout: "5 seconds" })
      .pipe(Effect.option);
    return Option.match(result, {
      onNone: () => undefined,
      onSome: ({ code, stdout }) => (code === 0 ? stdout.trim() || null : null),
    });
  });

  /** Changes whenever the file is written; null while there is none. */
  const fileVersion = Effect.fnUntraced(function* (path: string | null) {
    if (path === null) return null;
    const info = yield* fs.stat(path).pipe(Effect.option);
    return Option.match(info, {
      onNone: () => null,
      onSome: ({ ino, size, mtime }) =>
        [Option.getOrNull(ino), size, Option.getOrNull(mtime)?.getTime()].join(" "),
    });
  });

  const execute = Effect.fn("ScriptRunner.execute")(function* (
    script: ScriptCatalog.RunnableScript,
    run: ActiveRun,
  ) {
    const env = scriptEnvironment();
    const before = yield* fileVersion(script.outputFile);
    const launch = yield* resolveSpawnCommand(script.command, script.args, { env });
    const spawned = yield* spawner
      .spawn(
        ChildProcess.make(launch.command, launch.args, {
          cwd: script.folder,
          env,
          extendEnv: false,
          shell: launch.shell,
          stdin: "ignore",
          forceKillAfter: FORCE_KILL_AFTER,
        }),
      )
      .pipe(Effect.option);
    if (Option.isNone(spawned)) return failed(`${script.command} could not be started.`);
    const child = spawned.value;
    yield* processStarted(child.pid).pipe(
      Effect.flatMap(
        (
          started,
        ) => sql`UPDATE script_runs SET process_id = ${child.pid}, process_started = ${started ?? null}
          WHERE id = ${run.id}`,
      ),
      Effect.ignore,
      Effect.forkScoped,
    );
    const read = (
      stream: typeof child.stdout,
      outputs: ReadonlyArray<ScriptOutput>,
      atEnd: () => void,
    ) => {
      const writers = outputs.map((output) => output.writer());
      return stream.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) => Effect.sync(() => writers.forEach((write) => write(chunk)))),
        Effect.tap(() => Effect.sync(atEnd)),
        Effect.ignore,
      );
    };
    const readers = yield* Effect.all(
      [
        read(child.stdout, [run.output, run.printed], () => {
          run.printedWhole = true;
        }),
        read(child.stderr, [run.output], () => {}),
      ],
      { concurrency: "unbounded", discard: true },
    ).pipe(Effect.forkScoped);
    const exitCode = yield* child.exitCode.pipe(Effect.option);
    const untilRead = Fiber.join(readers).pipe(Effect.timeoutOption(OUTPUT_GRACE));
    if (Option.isNone(yield* untilRead)) {
      // What still holds the output open is ended first, so the result is whole or known not to be.
      yield* child.kill({ forceKillAfter: FORCE_KILL_AFTER }).pipe(Effect.ignore);
      yield* untilRead;
    }
    if (Option.isNone(exitCode)) return failed("It was ended from outside.");
    if (exitCode.value !== 0) return failed(null, exitCode.value);
    if (script.outputFile !== null) {
      const after = yield* fileVersion(script.outputFile);
      if (after === null || after === before) {
        return failed(`It ended without writing ${script.outputFile}.`, 0);
      }
    }
    return { state: "succeeded", exitCode: 0, error: null } satisfies Outcome;
  }, Effect.scoped);

  const finish = Effect.fn("ScriptRunner.finish")(function* (
    { path, folder, added }: ScriptCatalog.RunnableScript,
    run: ActiveRun,
    outcome: Outcome,
  ) {
    const endedAt = DateTime.formatIso(yield* DateTime.now);
    const { text, cut } = run.output.all();
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`UPDATE script_runs SET ended_at = ${endedAt}, state = ${outcome.state},
            exit_code = ${outcome.exitCode}, error = ${outcome.error},
            output = CASE WHEN EXISTS (SELECT 1 FROM script_folders WHERE path = ${folder})
              AND (${added ? 0 : 1} = 1 OR EXISTS (SELECT 1 FROM script_entries WHERE path = ${path}))
              THEN ${text} END, output_cut = ${cut ? 1 : 0}
          WHERE id = ${run.id}`;
        yield* sql`UPDATE script_runs SET output = NULL
          WHERE path = ${path} AND id <> ${run.id} AND output IS NOT NULL`;
        yield* sql`DELETE FROM script_runs WHERE path = ${path} AND rowid NOT IN (
          SELECT rowid FROM script_runs WHERE path = ${path}
          ORDER BY started_at DESC, rowid DESC LIMIT ${RUNS_KEPT_PER_SCRIPT})`;
      }),
    );
  });

  const start: ScriptRunner["Service"]["start"] = Effect.fn("ScriptRunner.start")(
    function* (path, automation) {
      const script = yield* catalog.find(path);
      const id = ScriptRunId.make(
        `script-run:${yield* random.uuidV4().pipe(Effect.mapError(storageError))}`,
      );
      const run: ActiveRun = {
        id,
        output: new ScriptOutput(),
        printed: new ScriptOutput(),
        printedWhole: false,
        stop: yield* Deferred.make<void>(),
      };
      const over = yield* Deferred.make<void>();
      const forget = Effect.sync(() => active.delete(path)).pipe(
        Effect.andThen(catalog.runsChanged()),
      );
      // The loser of a race is interrupted, which ends the script before the race is over.
      const untilEnded = execute(script, run).pipe(
        Effect.raceFirst(
          Deferred.await(run.stop).pipe(
            Effect.as<Outcome>({ state: "stopped", exitCode: null, error: null }),
          ),
        ),
        Effect.raceFirst(
          Effect.sleep(Duration.minutes(script.timeLimitMinutes)).pipe(
            Effect.as<Outcome>({
              state: "timed-out",
              exitCode: null,
              error: `It was stopped after ${script.timeLimitMinutes} minutes.`,
            }),
          ),
        ),
      );
      const wholeRun = untilEnded.pipe(
        Effect.tap((outcome) =>
          automation === undefined
            ? Effect.void
            : automation.publish({
                ...outcome,
                name: script.name,
                outputFile: script.outputFile,
                printed: { ...run.printed.all(), whole: run.printedWhole },
              }),
        ),
        Effect.flatMap((outcome) => finish(script, run, outcome)),
        Effect.catchCause((cause) => Effect.logWarning("Could not record a script run", { cause })),
        Effect.ensuring(forget),
        Effect.ensuring(Deferred.succeed(over, undefined)),
      );
      // A caller that goes away must not leave a run recorded that never starts.
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          if (clearing.has(path)) return yield* new ScriptError({ reason: "still-ending" });
          if (active.has(path)) {
            return yield* new ScriptError({ reason: "already-running" });
          }
          active.set(path, run);
          yield* sql`INSERT INTO script_runs ${sql.insert({
            id,
            path,
            automation_id: automation?.id ?? null,
            started_at: DateTime.formatIso(yield* DateTime.now),
            state: "running",
            fingerprint: script.fingerprint,
          })}`.pipe(
            Effect.mapError(storageError),
            Effect.onError(() => forget),
          );
          newestRun.set(path, id);
          yield* catalog.runsChanged();
          yield* Effect.interruptible(wholeRun).pipe(Effect.forkIn(serviceScope));
        }),
      );
      return Deferred.await(over);
    },
  );

  const stop = Effect.fn("ScriptRunner.stop")(function* (path: string) {
    const run = active.get(path);
    if (run === undefined) {
      return yield* new ScriptError({
        reason: clearing.has(path) ? "still-ending" : "not-running",
      });
    }
    yield* Deferred.succeed(run.stop, undefined);
  });

  const readStored = Effect.fnUntraced(function* (path: string) {
    const [row] = yield* sql<{ id: string; output: string | null; cut: number }>`
      SELECT id, substr(output, ${-SCRIPT_OUTPUT_SHOWN_CHARS}) AS output,
        output_cut OR length(output) > ${SCRIPT_OUTPUT_SHOWN_CHARS} AS cut
      FROM script_runs WHERE path = ${path} ORDER BY started_at DESC, rowid DESC LIMIT 1`.pipe(
      Effect.mapError(storageError),
    );
    return {
      runId: row === undefined ? null : ScriptRunId.make(row.id),
      text: row?.output ?? "",
      append: false,
      cut: Boolean(row?.cut),
    } satisfies ScriptOutputEvent;
  });

  const output = (path: string) => {
    let shown: { readonly run: ScriptRunId | null | undefined; readonly position: number } = {
      run: undefined,
      position: 0,
    };
    let settled: ScriptRunId | null | undefined;
    const next = Effect.fnUntraced(function* (): Effect.fn.Return<
      ReadonlyArray<ScriptOutputEvent>,
      ScriptError
    > {
      const run = active.get(path);
      if (run === undefined) {
        const newest = newestRun.get(path) ?? null;
        if (settled === newest) return [];
        settled = newest;
        return [yield* readStored(path)];
      }
      const position = run.output.position;
      if (shown.run === run.id && shown.position === position) return [];
      const added = shown.run === run.id ? run.output.since(shown.position) : null;
      shown = { run: run.id, position };
      const { text, cut } = added ?? run.output.end(SCRIPT_OUTPUT_SHOWN_CHARS);
      return [{ runId: run.id, text, append: added !== null, cut }];
    });
    // Looking at intervals joins whatever a chatty script printed in between into one message.
    return Stream.tick(OUTPUT_EVERY).pipe(
      Stream.mapEffect(next),
      Stream.flatMap((events) => Stream.fromIterable(events)),
    );
  };

  /**
   * Ends what a crashed server left running, if the process is provably the one it started, and says
   * how that went. What outlives a forced end can do no more work, so it does not block the script.
   */
  const endLeftover = Effect.fn("ScriptRunner.endLeftover")(function* (row: OpenRunRow) {
    const pid = row.process_id;
    const maybeRunning = "Weavewing ended while it ran. Parts of it may still be running.";
    if (pid === null) return maybeRunning;
    const signal = (kind: NodeJS.Signals | 0) => {
      try {
        signalProcessGroup(pid, kind);
        return "sent";
      } catch (cause) {
        return Predicate.hasProperty(cause, "code") && cause.code === "ESRCH" ? "gone" : "refused";
      }
    };
    const untilGone = Effect.sleep(LEFTOVER_CHECK).pipe(
      Effect.repeat({ while: () => signal(0) !== "gone" }),
      Effect.timeoutOption(FORCE_KILL_AFTER),
    );
    const started = yield* processStarted(pid);
    if (row.process_started !== null && started === row.process_started) {
      if (signal("SIGTERM") === "refused") return maybeRunning;
      yield* untilGone;
      if (signal(0) !== "gone") {
        // No new process gets the number of a group that still has members. So without its first
        // process the group is still ours, and with another one under that number ours is gone.
        const now = yield* processStarted(pid);
        if (now === undefined || (now !== null && now !== started)) return maybeRunning;
        if (signal("SIGKILL") === "refused") return maybeRunning;
        yield* untilGone;
      }
    }
    return platform === "win32" || signal(0) !== "gone"
      ? maybeRunning
      : "Weavewing ended while it ran.";
  });

  // Read before anything can start, so a new run is never taken for a leftover. Until a script's old
  // run is ended, it counts as running.
  const leftovers = yield* sql<OpenRunRow>`
    SELECT id, path, process_id, process_started FROM script_runs WHERE ended_at IS NULL`;
  for (const { path } of leftovers) clearing.add(path);
  yield* Effect.forEach(
    leftovers,
    (row) =>
      endLeftover(row).pipe(
        Effect.flatMap((error) =>
          Effect.flatMap(
            DateTime.now,
            (now) => sql`UPDATE script_runs SET state = 'interrupted', error = ${error},
              ended_at = ${DateTime.formatIso(now)} WHERE id = ${row.id}`,
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not clear up after an interrupted script", { cause }),
        ),
        Effect.ensuring(Effect.sync(() => clearing.delete(row.path))),
        Effect.andThen(catalog.runsChanged()),
      ),
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.forkScoped);

  const store = ScriptRunner.of({ start, stop, output });
  return makeStoreReads(sql, storageError).declareStore(store, {
    forServer: ["start", "stop", "output"],
  });
});

export const layer = Layer.effect(ScriptRunner, make);
