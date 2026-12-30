import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type ApprovalHistoryInput, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ApprovalHistory from "./ApprovalHistory.ts";

const layerTest = ApprovalHistory.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

const at = (minute: number) =>
  `2026-12-0${1 + Math.floor(minute / 60)}T10:${String(minute % 60).padStart(2, "0")}:00.000Z`;

const addThread = Effect.fnUntraced(function* (
  id: string,
  options: { readonly parent?: string; readonly fork?: boolean; readonly deleted?: boolean } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: id,
    project_id: "project",
    title: `Title of ${id}`,
    default_provider: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: at(0),
    updated_at: at(0),
    deleted_at: options.deleted ? at(1) : null,
    payload_json: JSON.stringify({
      lineage: {
        rootThreadId: "lead",
        parentThreadId: options.parent ?? null,
        relationshipToParent:
          options.parent === undefined ? null : options.fork ? "fork" : "subagent",
      },
    }),
  })}`;
});

const addRequest = Effect.fnUntraced(function* (
  threadId: string,
  id: string,
  minute: number,
  payload: Record<string, unknown> = {},
  item: Record<string, unknown> = { prompt: `run ${id}` },
) {
  const sql = yield* SqlClient.SqlClient;
  const { status = "resolved", kind = "command", ...rest } = payload;
  yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests ${sql.insert({
    runtime_request_id: id,
    thread_id: threadId,
    node_id: `node:${id}`,
    provider_turn_id: null,
    kind: String(kind),
    status: String(status),
    created_at: at(minute - 3),
    resolved_at: status === "pending" ? null : at(minute),
    payload_json: JSON.stringify({ decision: "accept", ...rest }),
  })}`;
  yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
    turn_item_id: `item:${id}`,
    thread_id: threadId,
    run_id: `run:${id}`,
    node_id: `node:${id}`,
    ordinal: minute,
    type: "approval_request",
    status: "completed",
    updated_at: at(minute),
    payload_json: JSON.stringify({ requestId: id, ...item }),
  })}`;
});

const list = Effect.fnUntraced(function* (input: ApprovalHistoryInput = {}) {
  return yield* (yield* ApprovalHistory.ApprovalHistory).list(input);
});
const ids = (input?: ApprovalHistoryInput) =>
  Effect.map(list(input), ({ approvals }) => approvals.map(({ requestId }) => String(requestId)));

it.effect("says what was asked, the outcome, when, for whom and why, never the full command", () =>
  Effect.gen(function* () {
    yield* addThread("lead");
    yield* addThread("helper", { parent: "lead" });
    const command = `API_TOKEN=hunter2Zq9 rm -rf ${"build/".repeat(30)}end-of-command`;
    yield* addRequest(
      "helper",
      "a",
      5,
      { runtimeMode: "full-access" },
      { prompt: command, reason: `Could not rule out a dangerous removal in ${command}` },
    );
    const page = yield* list();
    assert.deepEqual(page.approvals, [
      {
        requestId: "a",
        threadId: "helper",
        threadTitle: "Title of helper",
        lead: { threadId: "lead", title: "Title of lead" },
        runId: "run:a",
        itemId: "item:a",
        kind: "command",
        action: "API_TOKEN=••••",
        more: true,
        outcome: "approved",
        askedAt: at(2),
        endedAt: at(5),
        reason: "Could not rule out a dangerous removal in the command",
        runtimeMode: "full-access",
      },
    ] as never);
    const sent = JSON.stringify(page);
    assert.notInclude(sent, "hunter2Zq9");
    assert.notInclude(sent, "end-of-command");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("shows the agent's words when the provider gave no reason, and that more follows", () =>
  Effect.gen(function* () {
    yield* addThread("lead");
    yield* addRequest("lead", "a", 5, {}, { prompt: "TOKEN=x; ls", purpose: "TOKEN=y is needed" });
    yield* addRequest("lead", "b", 4, {}, { prompt: "ls; ls", reason: "why", purpose: "words" });
    const { approvals } = yield* list();
    assert.deepEqual(
      approvals.map(({ action, more, reason }) => [action, more, reason]),
      [
        ["TOKEN=••••", true, "TOKEN=•••• and more"],
        ["ls; ls", undefined, "why"],
      ],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("names each way an approval ended, and lists nothing that waits or is a question", () =>
  Effect.gen(function* () {
    yield* addThread("lead");
    const endings = [
      ["approved", {}],
      ["approved-session", { decision: "acceptForSession" }],
      ["approved-always", { decision: "acceptAlways" }],
      ["approved-always", { decision: "accept", repeat: true }],
      ["refused", { decision: "decline" }],
      ["discussed", { decision: "decline", discussed: true }],
      ["cancelled", { decision: "cancel" }],
      ["cancelled", { status: "cancelled", decision: null }],
      ["expired", { status: "expired", decision: null }],
      ["answered", { decision: null }],
    ] as const;
    for (const [index, [, payload]] of endings.entries())
      yield* addRequest("lead", `r${index}`, 50 - index, payload);
    yield* addRequest("lead", "waiting", 55, { status: "pending" });
    yield* addRequest("lead", "question", 56, { kind: "user_input" });
    const { approvals } = yield* list();
    assert.deepEqual(
      approvals.map(({ outcome }) => outcome),
      endings.map(([outcome]) => outcome),
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tells what an earlier choice allowed from what the user was asked", () =>
  Effect.gen(function* () {
    yield* addThread("lead");
    yield* addRequest("lead", "choice", 5, { decision: "acceptForSession" });
    yield* addRequest("lead", "covered", 6, { allowedBy: "choice" });
    const { approvals } = yield* list();
    assert.deepEqual(
      approvals.map(({ outcome, allowedEarlier }) => [outcome, allowedEarlier]),
      [
        ["approved", true],
        ["approved-session", undefined],
      ],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps to a thread and its helpers at any depth, without its forks", () =>
  Effect.gen(function* () {
    yield* addThread("lead");
    yield* addThread("helper", { parent: "lead" });
    yield* addThread("below", { parent: "helper" });
    yield* addThread("fork", { parent: "lead", fork: true });
    yield* addThread("gone", { parent: "lead", deleted: true });
    for (const [index, id] of ["lead", "helper", "below", "fork", "gone"].entries())
      yield* addRequest(id, id, 30 - index);
    assert.deepEqual(yield* ids(), ["lead", "helper", "below", "fork"]);
    assert.deepEqual(yield* ids({ threadId: ThreadId.make("lead") }), ["lead", "helper", "below"]);
    assert.deepEqual(yield* ids({ threadId: ThreadId.make("helper") }), ["helper", "below"]);
    assert.isUndefined((yield* list()).approvals.at(-1)!.lead);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("searches titles and the kind of action, never the text of a command", () =>
  Effect.gen(function* () {
    yield* addThread("lead");
    yield* addThread("other");
    yield* addRequest("lead", "a", 9, { kind: "file-change" }, { prompt: "zebra" });
    yield* addRequest("other", "b", 8);
    assert.deepEqual(yield* ids({ query: "OTHER" }), ["b"]);
    assert.deepEqual(yield* ids({ query: "change files" }), ["a"]);
    assert.deepEqual(yield* ids({ query: "zebra" }), []);
    assert.deepEqual(yield* ids({ query: "%" }), []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("pages through everything once, also where many ended together", () =>
  Effect.gen(function* () {
    yield* addThread("lead");
    for (let index = 0; index < 120; index++)
      yield* addRequest("lead", `r${index}`, 5 + Math.floor(index / 40));
    const seen: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = yield* list(cursor ? { cursor } : {});
      seen.push(...page.approvals.map(({ requestId }) => String(requestId)));
      cursor = page.nextCursor;
    } while (cursor !== null);
    assert.equal(seen.length, 120);
    assert.equal(new Set(seen).size, 120);
  }).pipe(Effect.provide(layerTest)),
);
