import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { GitCommandError, ProjectId, type ThroughputSummary } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Throughput from "./Throughput.ts";

const NOW = Date.parse("2026-11-30T18:30:00Z");
const PROJECT_ID = ProjectId.make("project-throughput");
const OTHER_PROJECT_ID = ProjectId.make("project-other");

type Reply =
  | {
      readonly stdout: string;
      readonly stderr?: string;
      readonly stderrTruncated?: boolean;
      readonly code?: number;
    }
  | "missing"
  | "hang";

interface Fixture {
  readonly status?: Reply;
  readonly queue?: Reply;
  readonly events?: Reply;
  readonly reflog?: string | "fail";
  /** Lines of the controller's log; omitted means the log does not exist. */
  readonly log?: string;
}

// @effect-diagnostics-next-line globalDate:off -- Fixtures write ISO times the way Sparkwing does.
const iso = (at: number) => new Date(at).toISOString();

// No pid, so the CPU sample reads no real /proc file before its sleep and the test clock stays in step.
const RUNNING: Reply = { stdout: JSON.stringify({ state: "running" }) };
const QUEUE: Reply = {
  stdout: JSON.stringify({
    resources: [
      {
        key: "cores",
        capacity: 16,
        held: 4,
        reserved: 2,
        external: 6,
        external_source: "measured",
        available: 4,
      },
    ],
    holders: [{ usage: { cpu_measured: true, current_cpu_cores: 2 } }],
    waiters: [{}],
    external_measurement_age_ms: 4_000,
  }),
};
const EVENTS: Reply = {
  stdout: [
    { ts: iso(NOW - 600_000), kind: "grant", data: { lease_id: "a", wait_ms: 1_000 } },
    { ts: iso(NOW - 300_000), kind: "release", data: { lease_id: "a" } },
    { kind: "page", truncated: false },
  ]
    .map((record) => JSON.stringify(record))
    .join("\n"),
};

function logTime(at: number) {
  // @effect-diagnostics-next-line globalDate:off -- The controller writes local wall-clock time.
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
const logLine = (at: number, durMs: number) =>
  `${logTime(at)} INFO http request_id=r method=GET route=/api/v1/runs status=200 dur_ms=${durMs}\n`;

/** What the service asked of its processes, git and the log file. */
interface Calls {
  readonly processes: Map<string, number>;
  git: number;
  /** Bytes and positions requested from the controller's log. */
  readonly logReads: Array<{ readonly bytes: number; readonly position: number }>;
}

/** Runs `body` against the service with fake Sparkwing, Git and project readers and a temp home. */
function withThroughput<A, E>(
  fixture: Fixture,
  body: (
    service: Throughput.Throughput["Service"],
    calls: Calls,
    home: string,
  ) => Effect.Effect<A, E>,
) {
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "throughput-home-of-someone-",
    });
    const workspaceRoot = path.join(home, "code", "private-repo");
    if (fixture.log !== undefined) {
      yield* fileSystem.makeDirectory(path.join(home, ".sparkwing", "wingd"), { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(home, ".sparkwing", "wingd", "d.log"),
        fixture.log,
      );
    }
    const calls: Calls = { processes: new Map(), git: 0, logReads: [] };
    const runner = ProcessRunner.ProcessRunner.of({
      run: (input) => {
        const key = input.args.slice(0, 2).join(" ");
        calls.processes.set(key, (calls.processes.get(key) ?? 0) + 1);
        const reply =
          key === "daemon status"
            ? (fixture.status ?? RUNNING)
            : key === "queue list"
              ? (fixture.queue ?? QUEUE)
              : (fixture.events ?? EVENTS);
        if (reply === "hang") return Effect.never;
        if (reply === "missing") {
          return Effect.fail(
            new ProcessRunner.ProcessSpawnError({
              command: input.command,
              argumentCount: input.args.length,
              cause: new Error(`spawn ${input.command} ENOENT in ${home}`),
            }),
          );
        }
        return Effect.succeed({
          stdout: reply.stdout,
          stderr: reply.stderr ?? "",
          code: ChildProcessSpawner.ExitCode(reply.code ?? 0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: reply.stderrTruncated ?? false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        });
      },
    });
    const git = Layer.mock(GitVcsDriver.GitVcsDriver)({
      resolvePrimaryRemoteName: () => Effect.sync(() => (calls.git++, "origin")),
      resolveDefaultBranchName: () => Effect.sync(() => (calls.git++, "main")),
      execute: (input) =>
        Effect.suspend(() => {
          calls.git++;
          return fixture.reflog === "fail"
            ? Effect.fail(
                new GitCommandError({
                  operation: input.operation,
                  command: "git",
                  cwd: input.cwd,
                  detail: `fatal: not a git repository: ${input.cwd}`,
                }),
              )
            : Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout:
                  fixture.reflog ??
                  `origin/main@{${Math.floor((NOW - 60_000) / 1000)}}\tupdate by push`,
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
        }),
    });
    const project = (id: ProjectId, title: string) => ({
      id,
      title,
      workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
      deletedAt: null,
    });
    const projects = Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === PROJECT_ID
            ? Option.some(project(id, "Weavewing"))
            : id === OTHER_PROJECT_ID
              ? Option.some(project(id, "Other"))
              : Option.none(),
        ),
    });
    // Records what the service asks of the log file, so a whole-file read would show here.
    const recordingFileSystem = FileSystem.FileSystem.of({
      ...fileSystem,
      open: (file, options) =>
        Effect.map(
          fileSystem.open(file, options),
          (handle) =>
            new Proxy(handle, {
              get(target, property) {
                if (property === "readAlloc") {
                  return (size: number, readOptions?: FileSystem.File.ReadOptions) => {
                    calls.logReads.push({
                      bytes: size,
                      position: Number(readOptions?.position ?? 0),
                    });
                    return target.readAlloc(size, readOptions);
                  };
                }
                const value: unknown = Reflect.get(target, property);
                return typeof value === "function" ? value.bind(target) : value;
              },
            }),
        ),
    });
    const layer = Throughput.layer.pipe(
      Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)),
      Layer.provide(git),
      Layer.provide(projects),
      Layer.provide(Layer.succeed(FileSystem.FileSystem, recordingFileSystem)),
    );
    return yield* Effect.gen(function* () {
      return yield* body(yield* Throughput.Throughput, calls, home);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(HostProcess.Platform, "linux"),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
}

/** One summary, advancing the test clock through the CPU sample and any timeouts. */
const summarize = (
  service: Throughput.Throughput["Service"],
  input: { readonly projectId?: ProjectId } = { projectId: PROJECT_ID },
  advance: Duration.Input = "1 second",
) =>
  Effect.gen(function* () {
    const pending = yield* service.summary(input).pipe(Effect.forkChild);
    yield* TestClock.adjust(advance);
    return yield* Fiber.join(pending);
  });

describe("Throughput", () => {
  it.effect("measures every section from its source, each with its time and source", () =>
    withThroughput({ log: logLine(NOW - 60_000, 80) + logLine(NOW - 30_000, 120) }, (service) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service);
        expect(summary.machine.status).toBe("measured");
        expect(summary.scheduler).toMatchObject({
          source: "Sparkwing queue",
          measuredAt: NOW + 1_000,
          data: { capacityCores: 16, heldCores: 4, admittedCores: 2, externalCores: 6, waiting: 1 },
        });
        // Sparkwing's own figures only, dated when Sparkwing measured them.
        expect(summary.cpuShare).toMatchObject({
          source: "Sparkwing estimate",
          measuredAt: NOW + 1_000 - 4_000,
          data: { share: 0.75 },
        });
        expect(summary.gates).toMatchObject({
          data: { admitted: 1, waitP50Ms: 1_000, finished: 1, runP50Ms: 300_000 },
        });
        expect(summary.dispatch).toMatchObject({ data: { windowMs: 900_000, grants: 1 } });
        expect(summary.landings).toMatchObject({
          data: { projectTitle: "Weavewing", branch: "main", byPush: 1, byFetch: 0, byOther: 0 },
        });
        expect(summary.controllerLatency15m).toMatchObject({
          data: { requests: 2, meanMs: 100, windowMs: 60_000 },
        });
        expect(summary.controllerLatency24h).toMatchObject({ reason: "too-costly" });
      }),
    ),
  );

  it.effect("reads each missing source as not measured, never as zero", () =>
    withThroughput(
      { status: "missing", queue: "missing", events: "missing", reflog: "fail" },
      (service, calls) =>
        Effect.gen(function* () {
          const summary = yield* summarize(service);
          expect(summary.scheduler).toMatchObject({ status: "not-measured", reason: "missing" });
          expect(summary.cpuShare).toMatchObject({ status: "not-measured", reason: "missing" });
          expect(summary.gates).toMatchObject({ status: "not-measured", reason: "missing" });
          expect(summary.dispatch).toMatchObject({ status: "not-measured", reason: "missing" });
          expect(summary.landings).toMatchObject({ status: "not-measured", reason: "failed" });
          expect(summary.controllerCpu).toMatchObject({ reason: "missing" });
          expect(summary.controllerLatency15m).toMatchObject({ reason: "missing" });
          // A controller that is not there is never asked for its queue, which would start it.
          expect(calls.processes.get("queue list")).toBeUndefined();
        }),
    ),
  );

  it.effect("reads the share as not measured while an admitted job has no CPU sample", () =>
    withThroughput(
      {
        queue: {
          stdout: JSON.stringify({
            resources: [
              {
                key: "cores",
                capacity: 16,
                held: 2,
                reserved: 2,
                external: 6,
                external_source: "measured",
                available: 6,
              },
            ],
            holders: [{ usage: { cpu_measured: false } }],
          }),
        },
      },
      (service) =>
        Effect.gen(function* () {
          const summary = yield* summarize(service);
          expect(summary.scheduler.status).toBe("measured");
          expect(summary.cpuShare).toMatchObject({ status: "not-measured", reason: "incomplete" });
        }),
    ),
  );

  it.effect("reads an unattributed external sample as not measured and a measured zero as 0%", () =>
    Effect.gen(function* () {
      yield* withThroughput(
        {
          queue: {
            stdout: JSON.stringify({
              resources: [
                {
                  key: "cores",
                  capacity: 16,
                  held: 4,
                  reserved: 2,
                  external: 2,
                  external_source: "unattributed",
                  available: 8,
                },
              ],
              holders: [{ usage: { cpu_measured: true, current_cpu_cores: 2 } }],
            }),
          },
        },
        (service) =>
          Effect.gen(function* () {
            const summary = yield* summarize(service);
            expect(summary.scheduler.status).toBe("measured");
            expect(summary.cpuShare).toMatchObject({
              status: "not-measured",
              reason: "unattributed",
            });
          }),
      );
      yield* withThroughput(
        {
          queue: {
            stdout: JSON.stringify({
              resources: [
                {
                  key: "cores",
                  capacity: 16,
                  held: 4,
                  reserved: 2,
                  external_source: "measured",
                  available: 10,
                },
              ],
              holders: [{ usage: { cpu_measured: true, current_cpu_cores: 2 } }],
            }),
          },
        },
        (service) =>
          Effect.gen(function* () {
            const summary = yield* summarize(service);
            expect(summary.cpuShare).toMatchObject({
              status: "measured",
              data: { share: 0, admittedCores: 2, externalCores: 0 },
            });
          }),
      );
    }),
  );

  it.effect("reads unrecognized output as not measured", () =>
    withThroughput(
      {
        queue: { stdout: "{}" },
        events: { stdout: "not a journal" },
        log: Array.from({ length: 5 }, () => "garbled dur_ms=5\n").join(""),
      },
      (service) =>
        Effect.gen(function* () {
          const summary = yield* summarize(service);
          expect(summary.scheduler).toMatchObject({ reason: "unreadable" });
          expect(summary.gates).toMatchObject({ reason: "no-page" });
          expect(summary.controllerLatency15m).toMatchObject({ reason: "unreadable" });
        }),
    ),
  );

  it.effect(
    "reads an empty Sparkwing home and a journal with skipped unreadable records as not measured",
    () =>
      Effect.gen(function* () {
        yield* withThroughput(
          { events: { stdout: JSON.stringify({ kind: "page", truncated: false }) } },
          (service) =>
            Effect.gen(function* () {
              const summary = yield* summarize(service);
              expect(summary.gates).toMatchObject({
                status: "not-measured",
                reason: "no-journal",
              });
              expect(summary.dispatch).toMatchObject({
                status: "not-measured",
                reason: "no-journal",
              });
            }),
        );
        yield* withThroughput(
          {
            events: {
              stdout: EVENTS.stdout,
              stderr: "Skipped 3 unreadable journal records.\n",
            },
          },
          (service) =>
            Effect.gen(function* () {
              const summary = yield* summarize(service);
              expect(summary.gates).toMatchObject({
                status: "not-measured",
                reason: "skipped-records",
              });
              expect(summary.dispatch).toMatchObject({
                status: "not-measured",
                reason: "skipped-records",
              });
            }),
        );
      }),
  );

  it.effect("answers without a reader that runs past its timeout", () =>
    withThroughput({ events: "hang", queue: "hang" }, (service) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service, { projectId: PROJECT_ID }, "2 seconds");
        expect(summary.gates).toMatchObject({ status: "not-measured", reason: "timed-out" });
        expect(summary.scheduler).toMatchObject({ status: "not-measured", reason: "timed-out" });
        expect(summary.landings.status).toBe("measured");
      }),
    ),
  );

  it.effect(
    "says the controller did not answer when its status times out, and skips its queue",
    () =>
      withThroughput({ status: "hang" }, (service, calls) =>
        Effect.gen(function* () {
          const summary = yield* summarize(service, { projectId: PROJECT_ID }, "2 seconds");
          expect(summary.scheduler).toMatchObject({
            reason: "no-answer",
            detail: "Sparkwing's controller did not answer in time.",
          });
          expect(calls.processes.get("queue list")).toBeUndefined();
        }),
      ),
  );

  it.effect("shares one machine reading between requests for different projects", () =>
    withThroughput({}, (service, calls) =>
      Effect.gen(function* () {
        const first = yield* service.summary({ projectId: PROJECT_ID }).pipe(Effect.forkChild);
        const second = yield* service
          .summary({ projectId: OTHER_PROJECT_ID })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)];
        expect(a.landings).toMatchObject({ data: { projectTitle: "Weavewing" } });
        expect(b.landings).toMatchObject({ data: { projectTitle: "Other" } });
        // One status read precedes each machine reading and its CPU sample.
        expect(calls.processes.get("daemon status")).toBe(1);
        expect(calls.processes.get("queue list")).toBe(1);
        expect(calls.processes.get("daemon events")).toBe(1);
      }),
    ),
  );

  it.effect("does no git work for a project that does not exist", () =>
    withThroughput({}, (service, calls) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service, { projectId: ProjectId.make("project-gone") });
        expect(summary.landings).toMatchObject({ status: "not-measured", reason: "no-project" });
        expect(calls.git).toBe(0);
      }),
    ),
  );

  it.effect("keeps the journal for a minute and the controller log for half a minute", () =>
    withThroughput({ log: logLine(NOW - 30_000, 7) }, (service, calls) =>
      Effect.gen(function* () {
        yield* summarize(service);
        const logReads = calls.logReads.length;
        expect(logReads).toBeGreaterThan(0);
        yield* TestClock.adjust("10 seconds");
        yield* summarize(service);
        expect(calls.processes.get("queue list")).toBe(2);
        expect(calls.processes.get("daemon events")).toBe(1);
        expect(calls.logReads.length).toBe(logReads);
        yield* TestClock.adjust("30 seconds");
        yield* summarize(service);
        expect(calls.logReads.length).toBeGreaterThan(logReads);
        yield* TestClock.adjust("1 minute");
        yield* summarize(service);
        expect(calls.processes.get("daemon events")).toBe(2);
      }),
    ),
  );

  it.effect("never asks the controller's log for more than its byte cap", () => {
    const line = logLine(NOW - 30_000, 7);
    const recent = line.repeat(Math.ceil(Throughput.LOG_TAIL_BYTES / line.length) + 10);
    const old = logLine(NOW - 60_000, 99_999).repeat(20_000);
    const size = old.length + recent.length;
    return withThroughput({ log: old + recent }, (service, calls) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service);
        expect(summary.controllerLatency15m).toMatchObject({ data: { meanMs: 7, p90Ms: 7 } });
        const requested = calls.logReads.reduce((sum, read) => sum + read.bytes, 0);
        expect(requested).toBeLessThanOrEqual(Throughput.LOG_TAIL_BYTES);
        expect(Math.min(...calls.logReads.map((read) => read.position))).toBeGreaterThanOrEqual(
          size - Throughput.LOG_TAIL_BYTES,
        );
      }),
    );
  });

  it.effect("needs a project to count landings", () =>
    withThroughput({}, (service) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service, {});
        expect(summary.landings).toMatchObject({ status: "not-measured", reason: "no-project" });
      }),
    ),
  );

  it.effect("never puts a path, home directory or host name in what it returns", () =>
    Effect.gen(function* () {
      const responses: Array<ThroughputSummary> = [];
      const failing: Fixture = { status: "missing", events: "missing", reflog: "fail" };
      for (const fixture of [{ log: logLine(NOW - 1_000, 5) }, failing]) {
        responses.push(
          yield* withThroughput(fixture, (service, _calls, home) =>
            Effect.map(summarize(service), (summary) => {
              expect(JSON.stringify(summary)).not.toContain(home);
              return summary;
            }),
          ),
        );
      }
      const text = JSON.stringify(responses);
      expect(text).not.toContain(NodeOS.hostname());
      expect(text).not.toContain("throughput-home-of-someone");
      expect(text).not.toContain("private-repo");
    }),
  );
});
