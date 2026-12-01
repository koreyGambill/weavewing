// @effect-diagnostics globalDate:off -- Fixtures write journal and log timestamps the way Sparkwing does.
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

type Reply = { readonly stdout: string; readonly code?: number } | "missing" | "hang";

interface Fixture {
  readonly status?: Reply;
  readonly queue?: Reply;
  readonly events?: Reply;
  readonly reflog?: string | "fail";
  /** Lines of the controller's log; omitted means the log does not exist. */
  readonly log?: string;
}

const RUNNING: Reply = { stdout: JSON.stringify({ state: "running", pid: process.pid }) };
const QUEUE: Reply = {
  stdout: JSON.stringify({
    resources: [{ key: "cores", capacity: 16, held: 4, external: 6 }],
    holders: [{ usage: { cpu_measured: true, current_cpu_cores: 2 } }],
    waiters: [{}],
  }),
};
const EVENTS: Reply = {
  stdout: [
    {
      ts: new Date(NOW - 600_000).toISOString(),
      kind: "grant",
      data: { lease_id: "a", wait_ms: 1_000 },
    },
    { ts: new Date(NOW - 300_000).toISOString(), kind: "release", data: { lease_id: "a" } },
    { kind: "page", truncated: false },
  ]
    .map((record) => JSON.stringify(record))
    .join("\n"),
};

function logTime(at: number) {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
const logLine = (at: number, durMs: number) =>
  `${logTime(at)} INFO http request_id=r method=GET route=/api/v1/runs status=200 dur_ms=${durMs}\n`;

/** Runs `body` against the service with fake Sparkwing, Git and project readers and a temp home. */
function withThroughput<A, E>(
  fixture: Fixture,
  body: (
    service: Throughput.Throughput["Service"],
    calls: Map<string, number>,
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
    const calls = new Map<string, number>();
    const runner = ProcessRunner.ProcessRunner.of({
      run: (input) => {
        const key = input.args.slice(0, 2).join(" ");
        calls.set(key, (calls.get(key) ?? 0) + 1);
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
          stderr: "",
          code: ChildProcessSpawner.ExitCode(reply.code ?? 0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        });
      },
    });
    const git = Layer.mock(GitVcsDriver.GitVcsDriver)({
      resolvePrimaryRemoteName: () => Effect.succeed("origin"),
      resolveDefaultBranchName: () => Effect.succeed("main"),
      execute: (input) =>
        fixture.reflog === "fail"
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
            }),
    });
    const projects = Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === PROJECT_ID
            ? Option.some({
                id,
                title: "Weavewing",
                workspaceRoot,
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-01T00:00:00.000Z",
                deletedAt: null,
              })
            : Option.none(),
        ),
    });
    const layer = Throughput.layer.pipe(
      Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)),
      Layer.provide(git),
      Layer.provide(projects),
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

const statuses = (summary: ThroughputSummary) => ({
  machine: summary.machine.status,
  scheduler: summary.scheduler.status,
  gates: summary.gates.status,
  landings: summary.landings.status,
  controllerLatency15m: summary.controllerLatency15m.status,
  controllerLatency24h: summary.controllerLatency24h.status,
});

describe("Throughput", () => {
  it.effect("measures every section from its source, each with its time and source", () =>
    withThroughput({ log: logLine(NOW - 60_000, 80) + logLine(NOW - 30_000, 120) }, (service) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service);
        expect(statuses(summary)).toEqual({
          machine: "measured",
          scheduler: "measured",
          gates: "measured",
          landings: "measured",
          controllerLatency15m: "measured",
          controllerLatency24h: "not-measured",
        });
        expect(summary.scheduler).toMatchObject({
          source: "Sparkwing queue",
          measuredAt: NOW + 1_000,
          data: { capacityCores: 16, heldCores: 4, admittedCores: 2, externalCores: 6, waiting: 1 },
        });
        expect(summary.gates).toMatchObject({
          data: { admitted: 1, waitP50Ms: 1_000, finished: 1, runP50Ms: 300_000 },
        });
        expect(summary.dispatch).toMatchObject({
          source: "Sparkwing admission journal",
          data: { windowMs: 900_000, grants: 1 },
        });
        expect(summary.landings).toMatchObject({
          data: { projectTitle: "Weavewing", branch: "main", byPush: 1, byFetch: 0 },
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
      (service) =>
        Effect.gen(function* () {
          const summary = yield* summarize(service);
          expect(summary.scheduler).toMatchObject({ status: "not-measured", reason: "stopped" });
          expect(summary.gates).toMatchObject({ status: "not-measured", reason: "missing" });
          expect(summary.dispatch).toMatchObject({ status: "not-measured", reason: "missing" });
          expect(summary.landings).toMatchObject({ status: "not-measured", reason: "failed" });
          expect(summary.controllerCpu).toMatchObject({
            status: "not-measured",
            reason: "stopped",
          });
          expect(summary.controllerLatency15m).toMatchObject({
            status: "not-measured",
            reason: "missing",
          });
          // A stopped controller is never asked for its queue, which would start it.
          expect(summary.machine.status).toBe("measured");
        }),
    ),
  );

  it.effect("reads unrecognized output as unreadable", () =>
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
          expect(summary.gates).toMatchObject({ reason: "unreadable" });
          expect(summary.controllerLatency15m).toMatchObject({ reason: "unreadable" });
        }),
    ),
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

  it.effect("treats a controller that does not answer its status as stopped", () =>
    withThroughput({ status: "hang" }, (service, calls) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service, { projectId: PROJECT_ID }, "2 seconds");
        expect(summary.scheduler).toMatchObject({ reason: "stopped" });
        expect(calls.get("queue list")).toBeUndefined();
      }),
    ),
  );

  it.effect(
    "shares one reading between concurrent requests and keeps the journal for a minute",
    () =>
      withThroughput({}, (service, calls) =>
        Effect.gen(function* () {
          const first = yield* service.summary({ projectId: PROJECT_ID }).pipe(Effect.forkChild);
          const second = yield* service.summary({ projectId: PROJECT_ID }).pipe(Effect.forkChild);
          yield* TestClock.adjust("1 second");
          expect(yield* Fiber.join(first)).toBe(yield* Fiber.join(second));
          expect(calls.get("queue list")).toBe(1);
          expect(calls.get("daemon events")).toBe(1);

          yield* TestClock.adjust("10 seconds");
          yield* summarize(service);
          expect(calls.get("queue list")).toBe(2);
          expect(calls.get("daemon events")).toBe(1);

          yield* TestClock.adjust("1 minute");
          yield* summarize(service);
          expect(calls.get("daemon events")).toBe(2);
        }),
      ),
  );

  it.effect("never reads the controller's log past its byte cap", () => {
    const line = logLine(NOW - 30_000, 7);
    const old = logLine(NOW - 60_000, 99_999);
    const recent = line.repeat(Math.ceil(Throughput.LOG_TAIL_BYTES / line.length) + 10);
    return withThroughput({ log: old.repeat(20_000) + recent }, (service) =>
      Effect.gen(function* () {
        const summary = yield* summarize(service);
        expect(summary.controllerLatency15m).toMatchObject({
          status: "measured",
          data: { meanMs: 7, p90Ms: 7 },
        });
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
