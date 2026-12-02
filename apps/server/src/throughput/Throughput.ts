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
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  bucketLandings,
  cpuShare,
  parseControllerLogLine,
  parseJournal,
  parseProcCpuTicks,
  parseSchedulerQueue,
  summarizeControllerLog,
  summarizeDispatch,
  summarizeGates,
} from "./throughputReaders.ts";

export class Throughput extends Context.Service<
  Throughput,
  {
    /**
     * Reads each source at most once per its cache period and answers within a fixed deadline;
     * a source that fails or runs past its timeout becomes "not measured" instead.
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
// Status, then the slowest reader, with room to spare; past it every section reads timed out.
const REQUEST_DEADLINE_MS = 3_000;

const MACHINE_CACHE_MS = 5_000;
const LATENCY_CACHE_MS = 30_000;
// One journal read costs Sparkwing about 190 MB and 0.7 s, so it is shared for a minute.
const JOURNAL_CACHE_MS = 60_000;
const LANDINGS_CACHE_MS = 30_000;
const LANDINGS_CACHE_ENTRIES = 16;
const LANDINGS_CONCURRENCY = 2;
const BRANCH_CACHE_MS = 10 * 60_000;
const BRANCH_CACHE_ENTRIES = 32;

const DAY_MS = 86_400_000;
const LATENCY_WINDOW_MS = 15 * 60_000;
const DISPATCH_WINDOW_MS = 15 * 60_000;
// Linux reports /proc CPU times in USER_HZ, which is 100 on every supported architecture.
const CLOCK_TICKS_PER_SECOND = 100;

// Sources and details are fixed strings: never an error message, path or host name.
const SOURCE = {
  machine: "This machine",
  scheduler: "Sparkwing queue",
  cpuShare: "Sparkwing estimate",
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

/** What `sparkwing daemon status` said, read immediately before the queue. */
type Controller =
  | { readonly state: "running"; readonly pid: number | null }
  | { readonly state: "stopped" | "missing" | "no-answer" | "failed" };

const CONTROLLER_DETAIL = {
  stopped: "Sparkwing's controller is not running, so nothing is being admitted.",
  missing: SPARKWING_MISSING,
  "no-answer": "Sparkwing's controller did not answer in time.",
  failed: "Sparkwing's controller status could not be read.",
} as const;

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

const isNotMeasured = (value: unknown): value is ThroughputNotMeasured =>
  typeof value === "object" && value !== null && "status" in value;

/** Every section of a summary that ran out of time. */
const timedOutSummary = (now: number): ThroughputSummary => {
  const late = (source: string) =>
    notMeasured(
      source,
      now,
      "timed-out",
      `The summary took longer than ${REQUEST_DEADLINE_MS / 1000} seconds.`,
    );
  return {
    generatedAt: now,
    machine: late(SOURCE.machine),
    scheduler: late(SOURCE.scheduler),
    cpuShare: late(SOURCE.cpuShare),
    gates: late(SOURCE.gates),
    landings: late(SOURCE.landings),
    controllerCpu: late(SOURCE.controllerCpu),
    dispatch: late(SOURCE.gates),
    controllerLatency15m: late(SOURCE.controllerLog),
    controllerLatency24h: late(SOURCE.controllerLog),
  };
};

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
  const landingReads = yield* Semaphore.make(LANDINGS_CONCURRENCY);

  const sparkwing = (args: ReadonlyArray<string>, maxOutputBytes: number, timeoutMs: number) =>
    runner.run({
      command: "sparkwing",
      args,
      cwd: home,
      timeout: `${timeoutMs} millis`,
      maxOutputBytes,
      outputMode: "truncate",
    });

  const readController = Effect.fn("Throughput.readController")(function* () {
    const output = yield* sparkwing(
      ["daemon", "status", "-o", "json"],
      64 * 1024,
      STATUS_TIMEOUT_MS,
    );
    const status = Option.getOrNull(decodeControllerStatus(output.stdout.trim()));
    if (output.code !== 0 || status === null) return { state: "failed" } as const;
    if (status.state !== "running") return { state: "stopped" } as const;
    return { state: "running", pid: status.pid ?? null } as const;
  });

  const controllerNow: Effect.Effect<Controller> = readController().pipe(
    Effect.timeout(`${STATUS_TIMEOUT_MS} millis`),
    Effect.catch((error): Effect.Effect<Controller> => {
      const tag =
        typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
      if (tag === "ProcessSpawnError") return Effect.succeed({ state: "missing" });
      if (tag === "ProcessTimeoutError" || Cause.isTimeoutError(error)) {
        return Effect.succeed({ state: "no-answer" });
      }
      return Effect.succeed({ state: "failed" });
    }),
  );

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
      ticksBefore !== null && ticksAfter !== null && elapsedMs > 0 && ticksAfter >= ticksBefore
        ? (ticksAfter - ticksBefore) / CLOCK_TICKS_PER_SECOND / (elapsedMs / 1000)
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
    const journal =
      output.code === 0
        ? parseJournal(output.stdout, output.stdoutTruncated, output.stderr, output.stderrTruncated)
        : "failed";
    if (typeof journal === "string") {
      let reason: string = journal;
      let detail: string;
      if (journal === "no-records") {
        const wingdDir = path.join(sparkwingHome, "wingd");
        const present = yield* Effect.forEach(
          ["events.jsonl", "events.jsonl.1", "events.jsonl.2"],
          (name) =>
            fileSystem.exists(path.join(wingdDir, name)).pipe(Effect.orElseSucceed(() => false)),
        );
        if (!present.some(Boolean)) {
          reason = "no-journal";
          detail = "Sparkwing has no admission journal on this machine.";
        } else {
          detail =
            "Sparkwing's admission journal holds no grant or release records in the last 24 hours, so its coverage is unknown.";
        }
      } else {
        detail = {
          failed: "Sparkwing could not read its journal.",
          "output-truncated": "The journal was larger than one read may take.",
          "no-page": "The journal's answer was empty or cut off.",
          malformed: "Too many of the journal's records were unusable.",
          "skipped-records":
            "Sparkwing skipped unreadable records in its admission journal, so its counts are incomplete.",
        }[journal];
      }
      const gap = notMeasured(SOURCE.gates, now, reason, detail);
      return { gates: gap, dispatch: gap };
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

  /** The controller log's newest lines, in file order, back to the window's start or the cap. */
  const readControllerLatency = Effect.fn("Throughput.readControllerLatency")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const chunks: Array<ReadonlyArray<string>> = [];
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(path.join(sparkwingHome, "wingd", "d.log"), {
          flag: "r",
        });
        const size = Number((yield* file.stat).size);
        const floor = Math.max(0, size - LOG_TAIL_BYTES);
        let end = size;
        let carry = "";
        let reachedWindowStart = false;
        while (end > floor && !reachedWindowStart) {
          const start = Math.max(floor, end - LOG_CHUNK_BYTES);
          const bytes = yield* file.readAlloc(end - start, { position: BigInt(start) });
          const text = new TextDecoder().decode(Option.getOrElse(bytes, () => new Uint8Array()));
          const lines = (text + carry).split("\n");
          // The first piece may be the end of a line that starts before this chunk.
          carry = start > 0 ? (lines.shift() ?? "") : "";
          chunks.unshift(lines);
          const first = lines.find((line) => line.includes("dur_ms="));
          const firstAt = first === undefined ? null : (parseControllerLogLine(first)?.at ?? null);
          // A chunk that starts before the window means older chunks hold nothing we count.
          reachedWindowStart = firstAt !== null && firstAt < now - LATENCY_WINDOW_MS;
          end = start;
          // Parsing a chunk takes a few milliseconds; let other requests run between chunks.
          yield* Effect.yieldNow;
        }
      }),
    );
    const result = summarizeControllerLog(chunks.flat(), now, LATENCY_WINDOW_MS);
    if (typeof result !== "string") return measured(SOURCE.controllerLog, now, result);
    const detail = {
      unreadable: "The controller's log format was not recognized.",
      "no-records": "No request records in the last 15 minutes of the controller's log.",
      "clock-change": "The local clock changed its UTC offset within the last 15 minutes.",
      "out-of-order": "The controller's log times run backwards, so its window is unknown.",
    }[result];
    return notMeasured(SOURCE.controllerLog, now, result, detail);
  });

  const resolveBranch = Effect.fn("Throughput.resolveBranch")(function* (root: string) {
    const now = yield* Clock.currentTimeMillis;
    const cached = branches.get(root);
    if (cached !== undefined && now - cached.at < BRANCH_CACHE_MS) return cached;
    const remote = yield* git.resolvePrimaryRemoteName(root);
    const branch = yield* git.resolveDefaultBranchName(root, remote);
    const entry = { remote, branch, at: now };
    branches.delete(root);
    branches.set(root, entry);
    // A Map iterates in insertion order, so the first key is the least recently resolved.
    while (branches.size > BRANCH_CACHE_ENTRIES) {
      const oldest = branches.keys().next().value;
      if (oldest === undefined) break;
      branches.delete(oldest);
    }
    return entry;
  });

  const readLandings = Effect.fn("Throughput.readLandings")(function* (projectId: ProjectId) {
    const now = yield* Clock.currentTimeMillis;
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
    if (result.stdoutTruncated) {
      return notMeasured(
        SOURCE.landings,
        now,
        "output-truncated",
        "The checkout's history was larger than one read may take.",
      );
    }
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

  const journalCache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "journal") =>
      bounded(SOURCE.gates, SPARKWING_MISSING, readJournal()).pipe(
        Effect.map((read) => (isNotMeasured(read) ? { gates: read, dispatch: read } : read)),
      ),
    timeToLive: `${JOURNAL_CACHE_MS} millis`,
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

  /** Everything about the machine, shared by every caller whatever project it asks about. */
  const readMachine = Effect.fn("Throughput.readMachine")(function* () {
    // Read right before the queue, because asking a stopped controller's queue starts it.
    const controller = yield* controllerNow;
    const pid = controller.state === "running" ? controller.pid : null;
    const [cpu, queue, journal, latency] = yield* Effect.all(
      [
        bounded(SOURCE.machine, "The machine's CPU could not be read.", sampleCpu(pid)),
        controller.state === "running"
          ? bounded(
              SOURCE.scheduler,
              SPARKWING_MISSING,
              sparkwing(["queue", "list", "-o", "json"], QUEUE_BYTES, READER_TIMEOUT_MS),
            )
          : Effect.succeed(null),
        Cache.get(journalCache, "journal"),
        Cache.get(latencyCache, "latency"),
      ],
      { concurrency: "unbounded" },
    );
    const now = yield* Clock.currentTimeMillis;
    const [load1 = 0, load5 = 0, load15 = 0] = NodeOS.loadavg();
    const sample = isNotMeasured(cpu) ? null : cpu;

    let machine: Section<"machine">;
    if (platform === "win32") {
      machine = notMeasured(SOURCE.machine, now, "unsupported", "Windows reports no load average.");
    } else if (isNotMeasured(cpu)) {
      machine = cpu;
    } else {
      machine = measured(SOURCE.machine, now, {
        cores: cpu.cores,
        load1,
        load5,
        load15,
        busyCores: cpu.busyCores,
      });
    }

    let scheduler: Section<"scheduler">;
    let share: Section<"cpuShare">;
    const reading =
      controller.state === "running" &&
      queue !== null &&
      !isNotMeasured(queue) &&
      queue.code === 0 &&
      !queue.stdoutTruncated
        ? parseSchedulerQueue(queue.stdout)
        : null;
    if (reading === null) {
      let gap: ThroughputNotMeasured;
      if (controller.state !== "running") {
        gap = notMeasured(
          SOURCE.scheduler,
          now,
          controller.state,
          CONTROLLER_DETAIL[controller.state],
        );
      } else if (queue !== null && isNotMeasured(queue)) {
        gap = queue;
      } else {
        gap = notMeasured(
          SOURCE.scheduler,
          now,
          "unreadable",
          "The queue's answer was not recognized.",
        );
      }
      scheduler = gap;
      share = { ...gap, source: SOURCE.cpuShare };
    } else {
      scheduler = measured(SOURCE.scheduler, now, reading.scheduler);
      const estimate = cpuShare(reading);
      const sampledAt = now - (reading.measurementAgeMs ?? 0);
      share =
        typeof estimate !== "string"
          ? measured(SOURCE.cpuShare, sampledAt, estimate)
          : notMeasured(
              SOURCE.cpuShare,
              sampledAt,
              estimate,
              {
                incomplete: "Sparkwing has not yet sampled every admitted job's CPU.",
                unattributed:
                  "Sparkwing's outside-CPU reading includes some of its own jobs' CPU, so the outside share cannot be separated.",
                "no-external": "Sparkwing reported no figure for CPU outside admitted jobs.",
                "no-cpu": "Sparkwing measured no CPU use to divide.",
              }[estimate],
            );
    }

    let controllerCpu: Section<"controllerCpu">;
    if (platform !== "linux") {
      controllerCpu = notMeasured(
        SOURCE.controllerCpu,
        now,
        "unsupported",
        "Measured on Linux only.",
      );
    } else if (controller.state !== "running") {
      controllerCpu = notMeasured(
        SOURCE.controllerCpu,
        now,
        controller.state,
        CONTROLLER_DETAIL[controller.state],
      );
    } else if (sample === null || sample.controllerCores === null) {
      controllerCpu = notMeasured(
        SOURCE.controllerCpu,
        now,
        "failed",
        "The controller's process could not be read.",
      );
    } else {
      controllerCpu = measured(SOURCE.controllerCpu, now, {
        cores: sample.controllerCores,
        share: sample.cores > 0 ? Math.min(1, sample.controllerCores / sample.cores) : 0,
        sampleMs: sample.elapsedMs,
      });
    }

    return {
      generatedAt: now,
      machine,
      scheduler,
      cpuShare: share,
      gates: journal.gates,
      dispatch: journal.dispatch,
      controllerCpu,
      controllerLatency15m: latency,
      controllerLatency24h: notMeasured(
        SOURCE.controllerLog,
        now,
        "too-costly",
        `A request reads at most ${LOG_TAIL_BYTES / 1024 / 1024} MiB of the controller's log, which covers minutes on a busy machine, and Sparkwing does not report this figure itself.`,
      ),
    } satisfies Omit<ThroughputSummary, "landings">;
  });

  const machineCache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "machine") => readMachine(),
    timeToLive: `${MACHINE_CACHE_MS} millis`,
  });
  // Only an existing project reaches git, and at most a few projects read their reflogs at once.
  const landingsCache = yield* Cache.make({
    capacity: LANDINGS_CACHE_ENTRIES,
    lookup: (projectId: ProjectId) =>
      landingReads.withPermit(
        bounded(SOURCE.landings, "Git is not installed on this machine.", readLandings(projectId)),
      ),
    timeToLive: `${LANDINGS_CACHE_MS} millis`,
  });

  const summary = Effect.fn("Throughput.summary")(function* (input: ThroughputSummaryInput) {
    const read = Effect.all(
      [
        Cache.get(machineCache, "machine"),
        input.projectId === undefined
          ? Effect.map(Clock.currentTimeMillis, (now) =>
              notMeasured(
                SOURCE.landings,
                now,
                "no-project",
                "Open this view beside a thread to count its project's landings.",
              ),
            )
          : Cache.get(landingsCache, input.projectId),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(([machine, landings]): ThroughputSummary => ({ ...machine, landings })),
      Effect.timeout(`${REQUEST_DEADLINE_MS} millis`),
    );
    return yield* read.pipe(
      Effect.catch(() => Effect.map(Clock.currentTimeMillis, timedOutSummary)),
    );
  });

  return Throughput.of({ summary });
});

export const layer = Layer.effect(Throughput, make);
