import { expect, it } from "@effect/vitest";
import { BITWING_TICKET_LIST_LIMIT, type BitwingError } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProcessRunner from "../processRunner.ts";
import * as WingTools from "../wingTools/WingTools.ts";
import * as Bitwing from "./Bitwing.ts";

interface Reply {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
  readonly missing?: boolean;
  readonly spawnError?: string;
  readonly timedOut?: boolean;
}

const listed = (id: number, status = "triage") => ({
  id: `BW-${id}`,
  title: `Ticket ${id}`,
  status,
  workflow_key: "ticket",
  priority: "P2",
  repo: "acme",
  labels: ["ui"],
  group: "G-2",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
});

const answerWith = (
  input: ProcessRunner.ProcessRunInput,
  answer: Reply,
): Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError> => {
  if (answer.missing || answer.spawnError)
    return Effect.fail(
      new ProcessRunner.ProcessSpawnError({
        command: input.command,
        argumentCount: input.args.length,
        cause: Object.assign(new Error("spawn failed"), { code: answer.spawnError ?? "ENOENT" }),
      }),
    );
  if (answer.timedOut)
    return Effect.fail(
      new ProcessRunner.ProcessTimeoutError({
        command: input.command,
        argumentCount: input.args.length,
        timeoutMs: 10_000,
      }),
    );
  return Effect.succeed({
    stdout: answer.stdout ?? "",
    stderr: answer.stderr ?? "",
    code: ChildProcessSpawner.ExitCode(answer.code ?? 0),
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  });
};

const harness = (
  executable: string | null | (() => string | null),
  reply: (args: ReadonlyArray<string>) => Reply,
  before: Effect.Effect<void> = Effect.void,
  env: WingTools.BitwingInvocation["env"] | (() => WingTools.BitwingInvocation["env"]) = {},
) =>
  Effect.gen(function* () {
    const calls: Array<{
      command: string;
      args: ReadonlyArray<string>;
      env?: NodeJS.ProcessEnv | undefined;
    }> = [];
    const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
      run: (input) => {
        calls.push({
          command: input.command,
          args: input.args,
          ...(input.env === undefined ? {} : { env: input.env }),
        });
        return before.pipe(Effect.flatMap(() => answerWith(input, reply(input.args))));
      },
    });
    const context = yield* Layer.build(
      Bitwing.layer.pipe(
        Layer.provide(runner),
        Layer.provide(
          Layer.mock(WingTools.WingTools)({
            bitwingInvocation: Effect.sync(() => {
              const command = typeof executable === "function" ? executable() : executable;
              return command === null
                ? null
                : { command, env: typeof env === "function" ? env() : env };
            }),
          }),
        ),
      ),
    );
    return { bitwing: Context.get(context, Bitwing.Bitwing), calls };
  });

it.effect("lists tickets with search, group and closed filters, capped with a total", () =>
  Effect.gen(function* () {
    const rows = Array.from({ length: BITWING_TICKET_LIST_LIMIT + 5 }, (_, index) =>
      JSON.stringify(listed(index + 1)),
    );
    const h = yield* harness("/opt/bin/bitwing", () => ({ stdout: `${rows.join("\n")}\n` }));
    const list = yield* h.bitwing.tickets({
      search: " -draft ",
      group: "G-2",
      includeClosed: true,
    });
    expect(h.calls).toEqual([
      {
        command: "/opt/bin/bitwing",
        args: ["ticket", "list", "--search=-draft", "--group=G-2", "--all", "-o", "json"],
      },
    ]);
    expect(list.total).toBe(BITWING_TICKET_LIST_LIMIT + 5);
    expect(list.tickets).toHaveLength(BITWING_TICKET_LIST_LIMIT);
    expect(list.tickets[0]).toEqual({
      key: "BW-1",
      title: "Ticket 1",
      status: "triage",
      priority: "P2",
      repo: "acme",
      labels: ["ui"],
      group: "G-2",
      updatedAt: "2026-12-02T00:00:00Z",
    });
  }).pipe(Effect.scoped),
);

it.effect("reads an empty result as no tickets", () =>
  Effect.gen(function* () {
    const h = yield* harness("bitwing", () => ({ stdout: "" }));
    expect(yield* h.bitwing.tickets({})).toEqual({ tickets: [], total: 0 });
    expect(h.calls[0]?.args).toEqual(["ticket", "list", "-o", "json"]);
  }).pipe(Effect.scoped),
);

it.effect("flattens the nested group tree with parents and open ticket counts", () =>
  Effect.gen(function* () {
    const root = {
      id: "G-1",
      title: "Root",
      status: "in_flight",
      complete: false,
      updated_at: "2026-12-03T00:00:00Z",
      tickets: [listed(1, "done"), listed(2, "ready")],
      groups: [
        {
          id: "G-2",
          title: "Child",
          status: "triage",
          complete: true,
          updated_at: "2026-12-04T00:00:00Z",
          tickets: [listed(3, "cancelled")],
        },
      ],
    };
    const lone = { id: "G-9", title: "Empty", status: "done", updated_at: "2026-12-05T00:00:00Z" };
    const h = yield* harness("bitwing", () => ({
      stdout: `${JSON.stringify(root)}\n${JSON.stringify(lone)}\n`,
    }));
    const { groups } = yield* h.bitwing.groups({});
    expect(groups).toEqual([
      {
        key: "G-1",
        title: "Root",
        status: "in_flight",
        complete: false,
        ticketCount: 3,
        openTicketCount: 1,
        updatedAt: "2026-12-03T00:00:00Z",
      },
      {
        key: "G-2",
        parent: "G-1",
        title: "Child",
        status: "triage",
        complete: true,
        ticketCount: 1,
        openTicketCount: 0,
        updatedAt: "2026-12-04T00:00:00Z",
      },
      {
        key: "G-9",
        title: "Empty",
        status: "done",
        complete: false,
        ticketCount: 0,
        openTicketCount: 0,
        updatedAt: "2026-12-05T00:00:00Z",
      },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("shows a ticket's body, stage and comments", () =>
  Effect.gen(function* () {
    const shown = {
      ...listed(42, "in_flight"),
      body: "## Summary",
      workflow_metadata: { name: "in_flight", label: "in flight", order: 30 },
      comments: [
        { id: 1, ticket: "BW-42", author: "lead", body: "Q1", created_at: "2026-12-06T00:00:00Z" },
      ],
    };
    const h = yield* harness("bitwing", () => ({ stdout: JSON.stringify(shown) }));
    const detail = yield* h.bitwing.ticket({ key: "BW-42" });
    expect(h.calls[0]?.args).toEqual(["ticket", "show", "--id=BW-42", "-o", "json"]);
    expect(detail).toMatchObject({
      key: "BW-42",
      stage: "in flight",
      body: "## Summary",
      createdAt: "2026-12-01T00:00:00Z",
      comments: [{ id: 1, author: "lead", body: "Q1", createdAt: "2026-12-06T00:00:00Z" }],
    });
  }).pipe(Effect.scoped),
);

it.effect("reports a missing ticket, a mismatched key and unreadable output", () =>
  Effect.gen(function* () {
    let reply: Reply = { code: 1, stderr: "ticket BW-7 not found" };
    const h = yield* harness("bitwing", () => reply);
    const reason = <A>(effect: Effect.Effect<A, BitwingError>) =>
      effect.pipe(
        Effect.flip,
        Effect.map((error) => error.reason),
      );
    expect(yield* reason(h.bitwing.ticket({ key: "BW-7" }))).toBe("not-found");
    reply = { stdout: JSON.stringify(listed(8)) };
    expect(yield* reason(h.bitwing.ticket({ key: "BW-7" }))).toBe("failed");
    reply = { stdout: "not json" };
    expect(yield* reason(h.bitwing.tickets({}))).toBe("failed");
    reply = { stdout: JSON.stringify({ id: "BW-1" }) };
    expect(yield* reason(h.bitwing.tickets({}))).toBe("failed");
    reply = { code: 2, stderr: "database locked" };
    expect(yield* reason(h.bitwing.groups({}))).toBe("failed");
  }).pipe(Effect.scoped),
);

it.effect("runs nothing while Bitwing is off and reads a missing CLI as off", () =>
  Effect.gen(function* () {
    const off = yield* harness(null, () => ({ stdout: "" }));
    const error = yield* Effect.flip(off.bitwing.groups({}));
    expect(error.reason).toBe("off");
    expect(off.calls).toEqual([]);
    const missing = yield* harness("bitwing", () => ({ missing: true }));
    expect((yield* Effect.flip(missing.bitwing.tickets({}))).reason).toBe("off");
  }).pipe(Effect.scoped),
);

it.effect("discards a result that finishes after Bitwing is turned off", () =>
  Effect.gen(function* () {
    let on = true;
    const h = yield* harness(
      () => (on ? "bitwing" : null),
      () => {
        on = false;
        return { stdout: JSON.stringify(listed(1)) };
      },
    );
    expect((yield* Effect.flip(h.bitwing.tickets({}))).reason).toBe("off");
    expect(h.calls).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("runs at most four Bitwing commands at once", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    let running = 0;
    let most = 0;
    const h = yield* harness(
      "bitwing",
      () => ({ stdout: JSON.stringify(listed(1)) }),
      Effect.gen(function* () {
        running++;
        most = Math.max(most, running);
        yield* Deferred.await(gate);
        running--;
      }),
    );
    const lookups = yield* Effect.forkChild(
      Effect.forEach(
        Array.from({ length: 10 }, () => h.bitwing.ticket({ key: "BW-1" })),
        (lookup) => lookup,
        { concurrency: "unbounded" },
      ),
    );
    for (let turn = 0; turn < 50; turn++) yield* Effect.yieldNow;
    expect(running).toBe(4);
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(lookups);
    expect(most).toBe(4);
    expect(h.calls).toHaveLength(10);
  }).pipe(Effect.scoped),
);

it.effect("does not start a queued read after Bitwing is turned off", () =>
  Effect.gen(function* () {
    let enabled = true;
    const gate = yield* Deferred.make<void>();
    const h = yield* harness(
      () => (enabled ? "bitwing" : null),
      () => ({ stdout: "" }),
      Deferred.await(gate),
    );
    const reads = yield* Effect.forEach([1, 2, 3, 4, 5], () =>
      h.bitwing.groups({}).pipe(Effect.flip, Effect.forkChild({ startImmediately: true })),
    );
    expect(h.calls).toHaveLength(4);
    enabled = false;
    yield* Deferred.succeed(gate, undefined);
    for (const read of reads) expect((yield* Fiber.join(read)).reason).toBe("off");
    expect(h.calls).toHaveLength(4);
  }).pipe(Effect.scoped),
);

it.effect("discards results if the approved ledger changes during a read", () =>
  Effect.gen(function* () {
    let ledger = "/data/first.db";
    const h = yield* harness(
      "bitwing",
      () => {
        ledger = "/data/second.db";
        return { stdout: "" };
      },
      Effect.void,
      () => ({ BITWING_DB: ledger }),
    );
    expect((yield* Effect.flip(h.bitwing.groups({}))).reason).toBe("off");
  }).pipe(Effect.scoped),
);

it.effect("reports malformed keys from the CLI as a failure, not a defect", () =>
  Effect.gen(function* () {
    const h = yield* harness("bitwing", (args) =>
      args[0] === "group"
        ? { stdout: JSON.stringify({ id: "X-1", title: "t", status: "triage", updated_at: "" }) }
        : { stdout: JSON.stringify({ ...listed(1), id: "OTHER-1" }) },
    );
    expect((yield* Effect.flip(h.bitwing.tickets({}))).reason).toBe("failed");
    expect((yield* Effect.flip(h.bitwing.groups({}))).reason).toBe("failed");
  }).pipe(Effect.scoped),
);

it.effect("reads who a ticket waits on from its workflow state", () =>
  Effect.gen(function* () {
    const shown = {
      ...listed(5),
      workflow_metadata: { name: "triage", label: "triage", order: 10, turn: "agent" },
    };
    const h = yield* harness("bitwing", () => ({ stdout: JSON.stringify(shown) }));
    expect((yield* h.bitwing.ticket({ key: "BW-5" })).turn).toBe("agent");
  }).pipe(Effect.scoped),
);

it.effect("reports off for a command that fails after Bitwing is turned off", () =>
  Effect.gen(function* () {
    let on = true;
    const h = yield* harness(
      () => (on ? "bitwing" : null),
      () => {
        on = false;
        return { timedOut: true };
      },
    );
    expect((yield* Effect.flip(h.bitwing.groups({}))).reason).toBe("off");
  }).pipe(Effect.scoped),
);

it.effect("calls a ticket missing only when Bitwing says that ticket is not found", () =>
  Effect.gen(function* () {
    let stderr = "error: config file not found";
    const h = yield* harness("bitwing", () => ({ code: 1, stderr }));
    expect((yield* Effect.flip(h.bitwing.ticket({ key: "BW-7" }))).reason).toBe("failed");
    stderr = "Ticket BW-7 not found";
    expect((yield* Effect.flip(h.bitwing.ticket({ key: "BW-7" }))).reason).toBe("not-found");
  }).pipe(Effect.scoped),
);

it.effect("asks for cancelled groups only when closed groups are wanted", () =>
  Effect.gen(function* () {
    const h = yield* harness("bitwing", () => ({ stdout: "" }));
    yield* h.bitwing.groups({ includeClosed: true });
    yield* h.bitwing.groups({});
    expect(h.calls.map((call) => call.args)).toEqual([
      ["group", "tree", "--all", "-o", "json"],
      ["group", "tree", "-o", "json"],
    ]);
  }).pipe(Effect.scoped),
);

it.effect("reads a CLI that cannot start for another reason as a failure, not off", () =>
  Effect.gen(function* () {
    const h = yield* harness("bitwing", () => ({ spawnError: "EACCES" }));
    expect((yield* Effect.flip(h.bitwing.tickets({}))).reason).toBe("failed");
  }).pipe(Effect.scoped),
);

it.effect("runs Weavewing's own copy with the environment that pins its approved ledger", () =>
  Effect.gen(function* () {
    const pinned = { BITWING_DB: "/data/approved.db", BITWING_REMOTE: "off", HOME: "/weave/bw" };
    const own = yield* harness("/weave/tools/bitwing", () => ({ stdout: "" }), Effect.void, pinned);
    yield* own.bitwing.tickets({});
    yield* own.bitwing.groups({});
    expect(own.calls.map((call) => call.env)).toEqual([pinned, pinned]);
    const users = yield* harness("bitwing", () => ({ stdout: "" }));
    yield* users.bitwing.tickets({});
    expect(users.calls[0]?.env).toBeUndefined();
  }).pipe(Effect.scoped),
);
