import { expect, it } from "@effect/vitest";
import { BITWING_TICKET_LIST_LIMIT, type BitwingError } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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

const harness = (
  executable: string | null | (() => string | null),
  reply: (args: ReadonlyArray<string>) => Reply,
) =>
  Effect.gen(function* () {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
      run: (input) => {
        calls.push({ command: input.command, args: input.args });
        const answer = reply(input.args);
        if (answer.missing)
          return Effect.fail(
            new ProcessRunner.ProcessSpawnError({
              command: input.command,
              argumentCount: input.args.length,
              cause: new Error("ENOENT"),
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
      },
    });
    const context = yield* Layer.build(
      Bitwing.layer.pipe(
        Layer.provide(runner),
        Layer.provide(
          Layer.mock(WingTools.WingTools)({
            bitwingExecutable: Effect.sync(() =>
              typeof executable === "function" ? executable() : executable,
            ),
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
    const { groups } = yield* h.bitwing.groups();
    expect(groups).toEqual([
      {
        key: "G-1",
        title: "Root",
        status: "in_flight",
        complete: false,
        ticketCount: 2,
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
    expect(yield* reason(h.bitwing.groups())).toBe("failed");
  }).pipe(Effect.scoped),
);

it.effect("runs nothing while Bitwing is off and reads a missing CLI as off", () =>
  Effect.gen(function* () {
    const off = yield* harness(null, () => ({ stdout: "" }));
    const error = yield* Effect.flip(off.bitwing.groups());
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
