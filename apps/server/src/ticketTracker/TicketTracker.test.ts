import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProcessRunner from "../processRunner.ts";
import { WingTools } from "../wingTools/WingTools.ts";
import * as TicketTracker from "./TicketTracker.ts";
import ticket from "./fixtures/ticket.json" with { type: "json" };
import contract from "./fixtures/contract.json" with { type: "json" };

const harness = Effect.gen(function* () {
  let reads = 0;
  let commands = 0;
  let output = JSON.stringify(ticket);
  let missing = false;
  let invocation: { command: string; env: Record<string, string> } | null = {
    command: "/opt/bitwing/bin/bitwing",
    env: {},
  };
  let spawned: string | null = null;
  let spawnedEnv: NodeJS.ProcessEnv | undefined;
  const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: (input) => {
      if (missing)
        return Effect.fail(
          new ProcessRunner.ProcessSpawnError({
            command: input.command,
            argumentCount: input.args.length,
            cause: new Error("ENOENT"),
          }),
        );
      commands++;
      spawned = input.command;
      spawnedEnv = input.env;
      if (input.args[0] === "ticket" && input.args[1] === "show") reads++;
      return Effect.succeed({
        stdout:
          input.args[1] === "show" && input.args[0] === "ticket"
            ? output
            : input.args[1] === "contract"
              ? JSON.stringify(contract)
              : JSON.stringify({ ui: "https://tracker.example.com" }),
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      });
    },
  });
  const wingTools = Layer.mock(WingTools)({ bitwingInvocation: Effect.sync(() => invocation) });
  const context = yield* Layer.build(
    TicketTracker.layer.pipe(Layer.provide(runner), Layer.provide(wingTools)),
  );
  return {
    tracker: Context.get(context, TicketTracker.TicketTracker),
    reads: () => reads,
    commands: () => commands,
    output: (value: string) => {
      output = value;
    },
    missing: () => {
      missing = true;
    },
    spawned: () => spawned,
    spawnedEnv: () => spawnedEnv,
    use: (next: typeof invocation) => {
      invocation = next;
    },
    turn: (on: boolean) => {
      invocation = on ? { command: "/opt/bitwing/bin/bitwing", env: {} } : null;
    },
  };
});

it.effect("parses Bitwing state labels and workflow dispositions from CLI fixtures", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    const value = yield* h.tracker.get("BW-42");
    expect(value).toMatchObject({
      key: "BW-42",
      title: "Example ticket",
      stage: "in flight",
      terminal: false,
      url: "https://tracker.example.com/tasks/BW-42",
      workflow: [
        {
          stage: "acme/app / Delivery decisions",
          done: true,
          evidence: expect.stringContaining("Focused tests passed"),
        },
        { stage: "acme/app / Independent review", done: false },
        { stage: "acme/app / Release", done: false },
        { stage: "acme/app / Independent verification", done: false },
      ],
    });
    h.output(
      JSON.stringify({
        ...ticket,
        workflow_state: "cancelled",
        workflow_metadata: { name: "cancelled", label: "cancelled", order: 60, terminal: true },
      }),
    );
    yield* TestClock.adjust("31 seconds");
    const cancelled = yield* h.tracker.get("BW-42");
    expect(cancelled?.terminal).toBe(true);
    h.output(JSON.stringify(ticket));
    expect((yield* h.tracker.get("BW-42"))?.terminal).toBe(true);
    expect(cancelled?.workflow?.find((step) => step.stage === "acme/app / Release")?.done).toBe(
      false,
    );
  }).pipe(Effect.scoped),
);

it.effect(
  "remembers a ticket past the cache and an unreachable tracker, until Bitwing is off",
  () =>
    Effect.gen(function* () {
      const h = yield* harness;
      expect(yield* h.tracker.lastKnown("BW-42")).toBeNull();
      yield* h.tracker.get("BW-42");
      h.missing();
      yield* TestClock.adjust("31 seconds");
      expect(yield* h.tracker.get("BW-42")).toBeNull();
      expect(yield* h.tracker.lastKnown("BW-42")).toMatchObject({ title: "Example ticket" });
      h.turn(false);
      yield* h.tracker.get("BW-42");
      expect(yield* h.tracker.lastKnown("BW-42")).toBeNull();
    }).pipe(Effect.scoped),
);

it.effect("tells whether a ticket is closed from one command, past the cache", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    yield* h.tracker.get("BW-42");
    h.output(
      JSON.stringify({
        ...ticket,
        workflow_metadata: { ...ticket.workflow_metadata, terminal: true },
      }),
    );
    const before = h.commands();
    expect(yield* h.tracker.isClosed("BW-42")).toBe(true);
    expect(h.commands() - before).toBe(1);
    h.output("not json");
    expect(yield* h.tracker.isClosed("BW-42")).toBeNull();
    expect(yield* h.tracker.isClosed("BW-42\nBW-43")).toBeNull();
    expect(h.commands() - before).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect("shares per-key reads and expires after a short TTL", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    yield* Effect.all([h.tracker.get("BW-42"), h.tracker.get("BW-42")], { concurrency: 2 });
    expect(h.reads()).toBe(1);
    yield* TestClock.adjust("31 seconds");
    yield* h.tracker.get("BW-42");
    expect(h.reads()).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect("reports unavailable for absent Bitwing, invalid JSON, or mismatched keys", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    expect(yield* h.tracker.get("OTHER-42")).toBeNull();
    expect(h.reads()).toBe(0);
    for (const output of ["not json", JSON.stringify({ ...ticket, id: "BW-43" }), "{}"]) {
      h.output(output);
      yield* TestClock.adjust("31 seconds");
      expect(yield* h.tracker.get("BW-42")).toBeNull();
    }
    h.missing();
    yield* TestClock.adjust("31 seconds");
    expect(yield* h.tracker.get("BW-42")).toBeNull();
  }).pipe(Effect.scoped),
);

it.effect("runs the Bitwing that Weavewing resolved and follows the switch past the cache", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    expect(yield* h.tracker.get("BW-42")).not.toBeNull();
    expect(h.spawned()).toBe("/opt/bitwing/bin/bitwing");
    h.turn(false);
    expect(yield* h.tracker.get("BW-42")).toBeNull();
    expect(yield* h.tracker.get("BW-43")).toBeNull();
    h.turn(true);
    expect((yield* h.tracker.get("BW-42"))?.key).toBe("BW-42");
    expect(h.reads()).toBe(1);
    h.output(JSON.stringify({ ...ticket, id: "BW-43" }));
    expect((yield* h.tracker.get("BW-43"))?.key).toBe("BW-43");
    expect(h.reads()).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect(
  "runs Weavewing's own copy pinned to its approved ledger, and the user's copy as it is",
  () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.tracker.get("BW-42");
      expect(h.spawnedEnv()).toBeUndefined();
      h.use({
        command: "/weave/tools/bitwing/bin/bitwing",
        env: { BITWING_DB: "/home/a/.bitwing/bitwing.db", BITWING_REMOTE: "off" },
      });
      yield* h.tracker.isClosed("BW-42");
      expect(h.spawned()).toBe("/weave/tools/bitwing/bin/bitwing");
      expect(h.spawnedEnv()).toEqual({
        BITWING_DB: "/home/a/.bitwing/bitwing.db",
        BITWING_REMOTE: "off",
      });
    }).pipe(Effect.scoped),
);
