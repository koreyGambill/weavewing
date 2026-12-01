import * as NodeOS from "node:os";
import type {
  ProjectId,
  ThroughputNotMeasured,
  ThroughputSummary,
  ThroughputSummaryInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  bucketLandings,
  parseControllerLogLine,
  parseProcCpuTicks,
  parseSchedulerQueue,
  parseJournal,
  summarizeDispatch,
  summarizeGates,
  summarizeLatency,
} from "./throughputReaders.ts";

export class Throughput extends Context.Service<
  Throughput,
  {
    /**
     * Reads each source at most once per its cache period; a source that fails or runs past its
     * timeout becomes "not measured" instead of holding the response.
     */
    readonly summary: (input: ThroughputSummaryInput) => Effect.Effect<ThroughputSummary>;
  }
>()("t3/throughput/Throughput") {}

type Section<K extends keyof ThroughputSummary> = ThroughputSummary[K];

/** The most bytes read from the end of the controller's log for one reading. */
export const LOG_TAIL_BYTES = 8 * 1024 * 1024;
const LOG_CHUNK_BYTES = 1024 * 1024;
const JOURNAL_RECORDS = 5_000;
const JOURNAL_BYTES = 4 * 1024 * 1024;
const QUEUE_BYTES = 1024 * 1024;
const REFLOG_ENTRIES = 1_000;
const REFLOG_BYTES = 256 * 1024;

const READER_TIMEOUT_MS = 2_000;
// A stopped or wedged controller must not use up the readers' share of the request.
const STATUS_TIMEOUT_MS = 500;
const CPU_SAMPLE_MS = 1_000;

const SUMMARY_CACHE_MS = 5_000;
const STATUS_CACHE_MS = 30_000;
const LATENCY_CACHE_MS = 30_000;
// One journal read costs Sparkwing about 190 MB and 0.6 s, so it is shared for a minute.
const GATES_CACHE_MS = 60_000;
const BRANCH_CACHE_MS = 10 * 60_000;

const DAY_MS = 86_400_000;
const LATENCY_WINDOW_MS = 15 * 60_000;
const DISPATCH_WINDOW_MS = 15 * 60_000;
// Linux reports /proc CPU times in USER_HZ, which is 100 on every supported architecture.
const CLOCK_TICKS_PER_SECOND = 100;

// Sources and details are fixed strings: never an error message, path or host name.
const SOURCE = {
  machine: "This machine",
  scheduler: "Sparkwing queue",
  gates: "Sparkwing admission journal",
  landings: "Git reflog",
  controllerCpu: "Sparkwing controller process",
  controllerLog: "Sparkwing controller request log",
} as const;
const SPARKWING_MISSING = "Sparkwing is not installed on this machine.";

const ControllerStatus = Schema.Struct({
  state: Schema.String,
  pid: Schema.optional(Schema.Int),
});
const decodeControllerStatus = Schema.decodeUnknownOption(Schema.fromJsonString(ControllerStatus));

const notMeasured = (
  source: string,
  measuredAt: number,
  reason: string,
  detail: string,
): ThroughputNotMeasured => ({ status: "not-measured", measuredAt, source, reason, detail });

const measured = <A>(source: string, measuredAt: number, data: A) => ({
  status: "measured" as const,
  measuredAt,
  source,
  data,
});

function machineCpuTimes() {
  return NodeOS.cpus().reduce(
    (sum, { times }) => ({
      idle: sum.idle + times.idle,
      total: sum.total + times.user + times.nice + times.sys + times.idle + times.irq,
    }),
    { idle: 0, total: 0 },
  );
}

/** A reader's failure as the reason the view shows; never the error's own text. */
const failure = (source: string, missing: string, error: unknown) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const tag =
      typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
    if (
      tag === "ProcessSpawnError" ||
      (PlatformError.isPlatformError(error) && error.reason._tag === "NotFound")
    ) {
      return notMeasured(source, now, "missing", missing);
    }
    if (tag === "ProcessTimeoutError" || Cause.isTimeoutError(error)) {
      return notMeasured(
        source,
        now,
        "timed-out",
        `Reading it took longer than ${READER_TIMEOUT_MS / 1000} seconds.`,
      );
    }
    return notMeasured(source, now, "failed", "Reading it failed.");
  });

/** Bounds a reader by the reader timeout and turns every failure into "not measured". */
const bounded = <A, E, R>(source: string, missing: string, reader: Effect.Effect<A, E, R>) =>
  reader.pipe(
    Effect.timeout(`${READER_TIMEOUT_MS} millis`),
    Effect.catch((error) => failure(source, missing, error)),
  );

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const sparkwingHome = environment.SPARKWING_HOME || path.join(home, ".sparkwing");
  const branches = new Map<
    string,
    { readonly remote: string; readonly branch: string | null; readonly at: number }
  >();

  const sparkwing = (args: ReadonlyArray<string>, maxOutputBytes: number, timeoutMs: number) =>
    runner.run({
      command: "sparkwing",
      args,
      cwd: home,
      timeout: `${timeoutMs} millis`,
      maxOutputBytes,
      outputMode: "truncate",
    });

  const readControllerStatus = Effect.fn("Throughput.readControllerStatus")(function* () {
    const output = yield* sparkwing(
      ["daemon", "status", "-o", "json"],
      64 * 1024,
      STATUS_TIMEOUT_MS,
    );
    const status = Option.getOrNull(decodeControllerStatus(output.stdout.trim()));
    if (output.code !== 0 || status === null) return { running: false, pid: null } as const;
    return { running: status.state === "running", pid: status.pid ?? null } as const;
  });

  const readTicks = (pid: number | null) =>
    pid === null || platform !== "linux"
      ? Effect.succeed(null)
      : fileSystem.readFileString(`/proc/${pid}/stat`).pipe(
          Effect.map(parseProcCpuTicks),
          Effect.orElseSucceed(() => null),
        );

  /** Busy machine CPU and the controller's CPU over one short window. */
  const sampleCpu = Effect.fn("Throughput.sampleCpu")(function* (pid: number | null) {
    const startedAt = yield* Clock.currentTimeMillis;
    const before = machineCpuTimes();
    const ticksBefore = yield* readTicks(pid);
    yield* Effect.sleep(`${CPU_SAMPLE_MS} millis`);
    const after = machineCpuTimes();
    const ticksAfter = yield* readTicks(pid);
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    const cores = NodeOS.cpus().length;
    const total = after.total - before.total;
    const idle = after.idle - before.idle;
    const busyCores =
      total > 0 && idle >= 0 ? Math.min(cores, Math.max(0, (1 - idle / total) * cores)) : null;
    const controllerCores =
      ticksBefore !== null && ticksAfter !== null && elapsedMs > 0
        ? Math.max(0, (ticksAfter - ticksBefore) / CLOCK_TICKS_PER_SECOND / (elapsedMs / 1000))
        : null;
    return { cores, busyCores, controllerCores, elapsedMs };
  });

  const readJournal = Effect.fn("Throughput.readJournal")(function* () {
    const output = yield* sparkwing(
      [
        "daemon",
        "events",
        "--since",
        "24h",
        "--kind",
        "grant,release",
        "--limit",
        String(JOURNAL_RECORDS),
        "-o",
        "json",
      ],
      JOURNAL_BYTES,
      READER_TIMEOUT_MS,
    );
    const now = yield* Clock.currentTimeMillis;
    const journal = output.code === 0 ? parseJournal(output.stdout, output.stdoutTruncated) : null;
    if (journal === null) {
      const failed =
        output.code !== 0
          ? notMeasured(SOURCE.gates, now, "failed", "Sparkwing could not read its journal.")
          : notMeasured(
              SOURCE.gates,
              now,
              "unreadable",
              "The journal's format was not recognized.",
            );
      return { gates: failed, dispatch: failed };
    }
    const dispatch = summarizeDispatch(journal, { now, windowMs: DISPATCH_WINDOW_MS });
    return {
      gates: measured(SOURCE.gates, now, summarizeGates(journal, { now, windowMs: DAY_MS })),
      dispatch:
        dispatch === null
          ? notMeasured(
              SOURCE.gates,
              now,
              "not-covered",
              "The journal read stopped at its record limit before the last 15 minutes.",
            )
          : measured(SOURCE.gates, now, dispatch),
    };
  });

  /** The queue snapshot; `busyCores` is the machine's own busy CPU at about the same moment. */
  const readScheduler = Effect.fn("Throughput.readScheduler")(function* (
    busyCores: Effect.Effect<number | null>,
  ) {
    const output = yield* sparkwing(
      ["queue", "list", "-o", "json"],
      QUEUE_BYTES,
      READER_TIMEOUT_MS,
    );
    const busy = yield* busyCores;
    const now = yield* Clock.currentTimeMillis;
    if (output.code !== 0 || output.stdoutTruncated) {
      return notMeasured(SOURCE.scheduler, now, "failed", "Sparkwing could not read its queue.");
    }
    const scheduler = parseSchedulerQueue(output.stdout, busy);
    return scheduler === null
      ? notMeasured(SOURCE.scheduler, now, "unreadable", "The queue's format was not recognized.")
      : measured(SOURCE.scheduler, now, scheduler);
  });

  /** Reads the log backwards a chunk at a time, stopping at the window's start or the byte cap. */
  const readControllerLatency = Effect.fn("Throughput.readControllerLatency")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const durations: Array<number> = [];
    let unparsed = 0;
    let oldest = now;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(path.join(sparkwingHome, "wingd", "d.log"), {
          flag: "r",
        });
        const size = Number((yield* file.stat).size);
        const floor = Math.max(0, size - LOG_TAIL_BYTES);
        let end = size;
        let carry = "";
        while (end > floor && oldest >= now - LATENCY_WINDOW_MS) {
          const start = Math.max(floor, end - LOG_CHUNK_BYTES);
          const bytes = yield* file.readAlloc(end - start, { position: BigInt(start) });
          const text = new TextDecoder().decode(Option.getOrElse(bytes, () => new Uint8Array()));
          const lines = (text + carry).split("\n");
          // The first piece may be the end of a line that starts before this chunk.
          carry = start > 0 ? (lines.shift() ?? "") : "";
          for (const line of lines) {
            if (!line.includes("dur_ms=")) continue;
            const request = parseControllerLogLine(line);
            if (request === null) {
              unparsed++;
              continue;
            }
            oldest = Math.min(oldest, request.at);
            if (request.at >= now - LATENCY_WINDOW_MS) durations.push(request.durMs);
          }
          end = start;
          // Parsing a chunk takes a few milliseconds; let other requests run between chunks.
          yield* Effect.yieldNow;
        }
      }),
    );
    if (unparsed > durations.length) {
      return notMeasured(
        SOURCE.controllerLog,
        now,
        "unreadable",
        "The controller's log format was not recognized.",
      );
    }
    const latency = summarizeLatency(
      durations,
      Math.min(LATENCY_WINDOW_MS, Math.max(0, now - oldest)),
    );
    return latency === null
      ? notMeasured(
          SOURCE.controllerLog,
          now,
          "idle",
          "The controller logged no requests in the last 15 minutes.",
        )
      : measured(SOURCE.controllerLog, now, latency);
  });

  const resolveBranch = Effect.fn("Throughput.resolveBranch")(function* (root: string) {
    const now = yield* Clock.currentTimeMillis;
    const cached = branches.get(root);
    if (cached !== undefined && now - cached.at < BRANCH_CACHE_MS) return cached;
    const remote = yield* git.resolvePrimaryRemoteName(root);
    const branch = yield* git.resolveDefaultBranchName(root, remote);
    const entry = { remote, branch, at: now };
    branches.set(root, entry);
    return entry;
  });

  const readLandings = Effect.fn("Throughput.readLandings")(function* (
    projectId: ProjectId | undefined,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (projectId === undefined) {
      return notMeasured(
        SOURCE.landings,
        now,
        "no-project",
        "Open this view beside a thread to count its project's landings.",
      );
    }
    const project = Option.getOrNull(yield* projects.getById(projectId));
    if (project === null) {
      return notMeasured(SOURCE.landings, now, "no-project", "The project no longer exists.");
    }
    const { remote, branch } = yield* resolveBranch(project.workspaceRoot);
    if (branch === null) {
      return notMeasured(
        SOURCE.landings,
        now,
        "no-default-branch",
        "The checkout does not know its remote's default branch.",
      );
    }
    const result = yield* git.execute({
      operation: "Throughput.readLandings",
      cwd: project.workspaceRoot,
      args: [
        "reflog",
        "show",
        "--date=unix",
        "-n",
        String(REFLOG_ENTRIES),
        "--format=%gd%x09%gs",
        `refs/remotes/${remote}/${branch}`,
        "--",
      ],
      allowNonZeroExit: true,
      timeoutMs: READER_TIMEOUT_MS,
      maxOutputBytes: REFLOG_BYTES,
    });
    const landings = result.exitCode === 0 ? bucketLandings(result.stdout, now) : null;
    return landings === null
      ? notMeasured(
          SOURCE.landings,
          now,
          "no-history",
          "The checkout keeps no history of its default branch's updates.",
        )
      : measured(SOURCE.landings, now, { projectTitle: project.title, branch, ...landings });
  });

  const statusCache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "status") =>
      readControllerStatus().pipe(
        Effect.timeout(`${STATUS_TIMEOUT_MS} millis`),
        Effect.orElseSucceed(() => ({ running: false, pid: null }) as const),
      ),
    timeToLive: `${STATUS_CACHE_MS} millis`,
  });
  const journalCache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "journal") =>
      bounded(SOURCE.gates, SPARKWING_MISSING, readJournal()).pipe(
        Effect.map((read) => ("status" in read ? { gates: read, dispatch: read } : read)),
      ),
    timeToLive: `${GATES_CACHE_MS} millis`,
  });
  const latencyCache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "latency") =>
      bounded(
        SOURCE.controllerLog,
        "The controller's request log does not exist on this machine.",
        readControllerLatency(),
      ),
    timeToLive: `${LATENCY_CACHE_MS} millis`,
  });

  const compute = Effect.fn("Throughput.compute")(function* (projectKey: ProjectId | "") {
    const status = yield* Cache.get(statusCache, "status");
    const sample = yield* Effect.cached(sampleCpu(status.pid));
    const stopped = Effect.map(Clock.currentTimeMillis, (now) =>
      notMeasured(
        SOURCE.scheduler,
        now,
        "stopped",
        "Sparkwing's controller is not running or not installed, so nothing is being admitted.",
      ),
    );
    const [cpu, scheduler, journal, landings, latency] = yield* Effect.all(
      [
        sample,
        status.running
          ? bounded(
              SOURCE.scheduler,
              SPARKWING_MISSING,
              readScheduler(Effect.map(sample, (value) => value.busyCores)),
            )
          : stopped,
        Cache.get(journalCache, "journal"),
        bounded(
          SOURCE.landings,
          "Git is not installed on this machine.",
          readLandings(projectKey === "" ? undefined : projectKey),
        ),
        Cache.get(latencyCache, "latency"),
      ],
      { concurrency: "unbounded" },
    );
    const now = yield* Clock.currentTimeMillis;
    const [load1 = 0, load5 = 0, load15 = 0] = NodeOS.loadavg();

    const machine: Section<"machine"> =
      platform === "win32"
        ? notMeasured(SOURCE.machine, now, "unsupported", "Windows reports no load average.")
        : measured(SOURCE.machine, now, {
            cores: cpu.cores,
            load1,
            load5,
            load15,
            busyCores: cpu.busyCores,
          });

    let controllerCpu: Section<"controllerCpu">;
    if (platform !== "linux") {
      controllerCpu = notMeasured(
        SOURCE.controllerCpu,
        now,
        "unsupported",
        "Measured on Linux only.",
      );
    } else if (!status.running) {
      controllerCpu = notMeasured(
        SOURCE.controllerCpu,
        now,
        "stopped",
        "Sparkwing's controller is not running or not installed.",
      );
    } else if (cpu.controllerCores === null) {
      controllerCpu = notMeasured(
        SOURCE.controllerCpu,
        now,
        "failed",
        "The controller's process could not be read.",
      );
    } else {
      controllerCpu = measured(SOURCE.controllerCpu, now, {
        cores: cpu.controllerCores,
        share: cpu.cores > 0 ? Math.min(1, cpu.controllerCores / cpu.cores) : 0,
        sampleMs: cpu.elapsedMs,
      });
    }

    return {
      generatedAt: now,
      machine,
      scheduler,
      gates: journal.gates,
      dispatch: journal.dispatch,
      landings,
      controllerCpu,
      controllerLatency15m: latency,
      controllerLatency24h: notMeasured(
        SOURCE.controllerLog,
        now,
        "too-costly",
        "The controller logs about 130 MB a day, more than one request may read, and Sparkwing does not report this figure itself.",
      ),
    } satisfies ThroughputSummary;
  });

  const summaryCache = yield* Cache.make({
    capacity: 16,
    lookup: compute,
    timeToLive: `${SUMMARY_CACHE_MS} millis`,
  });

  return Throughput.of({
    summary: Effect.fn("Throughput.summary")(function* (input) {
      return yield* Cache.get(summaryCache, input.projectId ?? "");
    }),
  });
});

export const layer = Layer.effect(Throughput, make);
