import {
  Decision,
  DecisionError,
  type DecisionConfirmInput,
  type DecisionCorrectInput,
  type DecisionCreateInput,
  type DecisionDiscardInput,
  type DecisionExpiry,
  type DecisionId,
  type DecisionList,
  type DecisionListInput,
  type DecisionReplaceInput,
  type DecisionScope,
  type DecisionScopeKind,
  type DecisionScopeOption,
  type GroupId,
  type ProjectId,
  type ProviderThreadId,
  type ThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { DECISIONS_NONE_IN_FORCE, renderDecisions } from "./renderDecisions.ts";

export class Decisions extends Context.Service<
  Decisions,
  {
    /** An agent records a decision from an answered question; it waits for the user to confirm. */
    readonly create: (input: DecisionCreateInput) => Effect.Effect<Decision, DecisionError>;
    readonly confirm: (input: DecisionConfirmInput) => Effect.Effect<Decision, DecisionError>;
    readonly correct: (input: DecisionCorrectInput) => Effect.Effect<Decision, DecisionError>;
    readonly discard: (input: DecisionDiscardInput) => Effect.Effect<Decision, DecisionError>;
    readonly replace: (input: DecisionReplaceInput) => Effect.Effect<Decision, DecisionError>;
    /** The decisions a thread recorded, in every state, and the scopes the user can give them. */
    readonly list: (input: DecisionListInput) => Effect.Effect<DecisionList, DecisionError>;
    /** Confirmed, unexpired decisions whose scope reaches the thread. */
    readonly inForce: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<Decision>, DecisionError>;
    /**
     * The decisions block for a provider conversation, and whether it is due: never delivered,
     * a compaction since, or a different set in force than the one delivered.
     */
    readonly promptDelivery: (
      key: PromptDeliveryKey & { readonly threadId: ThreadId },
    ) => Effect.Effect<
      {
        readonly text: string;
        readonly due: boolean;
        readonly fingerprint: string;
        readonly compactionOrdinal: number;
      },
      DecisionError
    >;
    /** Record the set and compaction a provider accepted with a prompt. */
    readonly notePromptDelivery: (
      key: PromptDeliveryKey,
      delivered: { readonly fingerprint: string; readonly compactionOrdinal: number },
    ) => Effect.Effect<void, DecisionError>;
    /** A completed compact command clears what this native conversation was given. */
    readonly resetPromptDelivery: (key: PromptDeliveryKey) => Effect.Effect<void, DecisionError>;
  }
>()("weave/decisions/Decisions") {}

type PromptDeliveryKey = {
  readonly providerThreadId: ProviderThreadId;
  readonly nativeThreadId: string;
};

type Row = { readonly number: number; readonly payload_json: string };

const DecisionJson = Schema.fromJsonString(Decision);
const encode = Schema.encodeEffect(DecisionJson);
const decode = Schema.decodeEffect(DecisionJson);
const storage = (cause: unknown) => new DecisionError({ code: "storage", cause });
const failure = (code: DecisionError["code"]) => new DecisionError({ code });

const expiresAt = (expiry: DecisionExpiry) =>
  expiry.kind === "date" ? Date.parse(expiry.at) : null;
const scopeTarget = (scope: DecisionScope) =>
  scope.kind === "group" ? scope.groupId : scope.kind === "project" ? scope.projectId : null;
const sameScope = (a: DecisionScope, b: DecisionScope) =>
  a.kind === b.kind && scopeTarget(a) === scopeTarget(b);
const numberOf = (id: DecisionId) => Number(id.slice(2));

/** A confirmed decision past its date reads as expired; nothing rewrites it. */
const stateAt = (decision: Decision, nowMs: number): Decision => {
  const at = expiresAt(decision.expiry);
  return decision.state === "confirmed" && at !== null && at <= nowMs
    ? { ...decision, state: "expired" }
    : decision;
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const decodeRows = (rows: ReadonlyArray<Row>, nowMs: number) =>
    Effect.forEach(rows, (row) =>
      decode(row.payload_json).pipe(Effect.map((decision) => stateAt(decision, nowMs))),
    ).pipe(Effect.mapError(storage));

  const requireThread = Effect.fn("Decisions.requireThread")(function* (threadId: ThreadId) {
    const [thread] = yield* sql<{ project_id: ProjectId; title: string | null }>`
      SELECT thread.project_id, project.title FROM orchestration_v2_projection_threads AS thread
      LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
      WHERE thread.thread_id = ${threadId} AND thread.deleted_at IS NULL
    `.pipe(Effect.mapError(storage));
    if (thread === undefined) return yield* failure("not_found");
    return thread;
  });

  const scopeOptions = Effect.fn("Decisions.scopeOptions")(function* (threadId: ThreadId) {
    const thread = yield* requireThread(threadId);
    const groups = yield* sql<{ group_id: GroupId; name: string; thread_count: number }>`
      SELECT member.group_id, json_extract(grp.payload_json, '$.name') AS name,
        (SELECT count(DISTINCT other.thread_id) FROM orchestration_group_membership_projection AS other
          JOIN orchestration_v2_projection_threads AS live ON live.thread_id = other.thread_id
          WHERE other.group_id = member.group_id
            AND json_extract(other.payload_json, '$.relation') = 'member'
            AND live.deleted_at IS NULL AND live.archived_at IS NULL) AS thread_count
      FROM orchestration_group_membership_projection AS member
      JOIN orchestration_group_projection AS grp ON grp.group_id = member.group_id
      WHERE member.thread_id = ${threadId} AND json_extract(member.payload_json, '$.relation') = 'member'
      ORDER BY name
    `.pipe(Effect.mapError(storage));
    const [counts] = yield* sql<{ project: number; everywhere: number }>`
      SELECT
        count(*) FILTER (WHERE project_id = ${thread.project_id}) AS project,
        count(*) AS everywhere
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL
    `.pipe(Effect.mapError(storage));
    const options: Array<DecisionScopeOption> = [{ scope: { kind: "thread" }, threadCount: 1 }];
    for (const group of groups) {
      options.push({
        scope: { kind: "group", groupId: group.group_id, label: group.name },
        threadCount: group.thread_count,
      });
    }
    options.push(
      {
        scope: {
          kind: "project",
          projectId: thread.project_id,
          label: thread.title ?? "this project",
        },
        threadCount: counts?.project ?? 0,
      },
      { scope: { kind: "everywhere" }, threadCount: counts?.everywhere ?? 0 },
    );
    return options;
  });

  /** A scope the source thread can give its decision, with the server's current label. */
  const allowedScope = Effect.fn("Decisions.allowedScope")(function* (
    threadId: ThreadId,
    scope: DecisionScope,
  ) {
    const option = (yield* scopeOptions(threadId)).find((entry) => sameScope(entry.scope, scope));
    if (option === undefined) return yield* failure("scope");
    return option.scope;
  });

  const proposedScope = Effect.fn("Decisions.proposedScope")(function* (
    threadId: ThreadId,
    kind: DecisionScopeKind,
  ) {
    const matching = (yield* scopeOptions(threadId)).filter((entry) => entry.scope.kind === kind);
    if (matching.length !== 1) return yield* failure("scope");
    return matching[0]!.scope;
  });

  const requireFutureExpiry = Effect.fn("Decisions.requireFutureExpiry")(function* (
    expiry: DecisionExpiry,
    nowMs: number,
  ) {
    const at = expiresAt(expiry);
    if (at !== null && !(Number.isFinite(at) && at > nowMs)) return yield* failure("expiry");
  });

  const load = Effect.fn("Decisions.load")(function* (id: DecisionId, nowMs: number) {
    const rows = yield* sql<Row>`
      SELECT number, payload_json FROM decisions WHERE number = ${numberOf(id)}
    `.pipe(Effect.mapError(storage));
    const [decision] = yield* decodeRows(rows, nowMs);
    if (decision === undefined) return yield* failure("not_found");
    return decision;
  });

  const write = Effect.fn("Decisions.write")(function* (decision: Decision) {
    const payload = yield* encode(decision);
    yield* sql`
      UPDATE decisions SET state = ${decision.state}, scope_kind = ${decision.scope.kind},
        scope_target = ${scopeTarget(decision.scope)}, expires_at_ms = ${expiresAt(decision.expiry)},
        payload_json = ${payload}
      WHERE number = ${numberOf(decision.id)}
    `;
    return decision;
  }, Effect.mapError(storage));

  const insert = Effect.fn("Decisions.insert")(function* (
    fields: Omit<Decision, "id" | "createdAt" | "updatedAt">,
    now: string,
  ) {
    const [row] = yield* sql<{ number: number }>`
      INSERT INTO decisions (source_thread_id, state, scope_kind, payload_json)
      VALUES (${fields.source.threadId}, ${fields.state}, ${fields.scope.kind}, '{}')
      RETURNING number
    `.pipe(Effect.mapError(storage));
    return yield* write({
      ...fields,
      id: `D-${row!.number}`,
      createdAt: now,
      updatedAt: now,
    });
  });

  /** Mark what a newly confirmed decision replaces, when that one is still in force. */
  const retireReplaced = Effect.fn("Decisions.retireReplaced")(function* (
    decision: Decision,
    nowMs: number,
    now: string,
  ) {
    if (decision.replaces === undefined) return;
    const previous = yield* load(decision.replaces, nowMs);
    if (previous.state !== "confirmed" && previous.state !== "expired") return;
    yield* write({ ...previous, state: "replaced", replacedBy: decision.id, updatedAt: now });
  });

  const clock = Effect.map(DateTime.now, (now) => ({
    nowMs: DateTime.toEpochMillis(now),
    now: DateTime.formatIso(now),
  }));
  const transaction = <A, R>(effect: Effect.Effect<A, DecisionError, R>) =>
    sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: storage }));

  /** Settle an awaiting decision with the user's scope and expiry, and its own or new text. */
  const settle = Effect.fn("Decisions.settle")(
    function* (
      input: DecisionConfirmInput & { readonly text?: string },
      state: "confirmed" | "discarded",
    ) {
      const { nowMs, now } = yield* clock;
      const current = yield* load(input.id, nowMs);
      if (current.state !== "awaiting") return yield* failure("state");
      const scope =
        input.scope === undefined
          ? current.scope
          : yield* allowedScope(current.source.threadId, input.scope);
      const expiry = input.expiry ?? current.expiry;
      if (state === "confirmed") yield* requireFutureExpiry(expiry, nowMs);
      const settled = yield* write({
        ...current,
        ...(input.text === undefined ? {} : { text: input.text }),
        scope,
        expiry,
        state,
        updatedAt: now,
      });
      if (state === "confirmed") yield* retireReplaced(settled, nowMs, now);
      return settled;
    },
    (effect) => transaction(effect),
  );

  const inForce = Effect.fn("Decisions.inForce")(function* (threadId: ThreadId) {
    const thread = yield* requireThread(threadId);
    const { nowMs } = yield* clock;
    const rows = yield* sql<Row>`
      SELECT number, payload_json FROM decisions
      WHERE state = 'confirmed' AND (expires_at_ms IS NULL OR expires_at_ms > ${nowMs})
        AND (
          (scope_kind = 'thread' AND source_thread_id = ${threadId})
          OR (scope_kind = 'group' AND scope_target IN (
            SELECT group_id FROM orchestration_group_membership_projection
            WHERE thread_id = ${threadId} AND json_extract(payload_json, '$.relation') = 'member'))
          OR (scope_kind = 'project' AND scope_target = ${thread.project_id})
          OR scope_kind = 'everywhere'
        )
      ORDER BY number
    `.pipe(Effect.mapError(storage));
    return yield* decodeRows(rows, nowMs);
  });

  return Decisions.of({
    create: Effect.fn("Decisions.create")(
      function* (input) {
        const { nowMs, now } = yield* clock;
        const scope = yield* proposedScope(input.threadId, input.scope);
        yield* requireFutureExpiry(input.expiry, nowMs);
        if (
          input.replaces !== undefined &&
          !(yield* inForce(input.threadId)).some(({ id }) => id === input.replaces)
        )
          return yield* failure("state");
        return yield* insert(
          {
            text: input.text,
            ...(input.condition === undefined ? {} : { condition: input.condition }),
            scope,
            expiry: input.expiry,
            source: {
              threadId: input.threadId,
              ...(input.questionId === undefined ? {} : { questionId: input.questionId }),
            },
            state: "awaiting",
            ...(input.replaces === undefined ? {} : { replaces: input.replaces }),
          },
          now,
        );
      },
      (effect) => transaction(effect),
    ),
    confirm: Effect.fn("Decisions.confirm")((input) => settle(input, "confirmed")),
    correct: Effect.fn("Decisions.correct")((input) => settle(input, "confirmed")),
    discard: Effect.fn("Decisions.discard")((input) => settle(input, "discarded")),
    replace: Effect.fn("Decisions.replace")(
      function* (input) {
        const { nowMs, now } = yield* clock;
        const previous = yield* load(input.id, nowMs);
        if (previous.state !== "confirmed" && previous.state !== "expired")
          return yield* failure("state");
        const scope =
          input.scope === undefined
            ? previous.scope
            : yield* allowedScope(previous.source.threadId, input.scope);
        const expiry = input.expiry ?? { kind: "replaced" as const };
        yield* requireFutureExpiry(expiry, nowMs);
        const next = yield* insert(
          {
            text: input.text,
            scope,
            expiry,
            source: previous.source,
            state: "confirmed",
            replaces: previous.id,
          },
          now,
        );
        yield* retireReplaced(next, nowMs, now);
        return next;
      },
      (effect) => transaction(effect),
    ),
    list: Effect.fn("Decisions.list")(function* ({ threadId }) {
      const scopes = yield* scopeOptions(threadId);
      const { nowMs } = yield* clock;
      const rows = yield* sql<Row>`
        SELECT number, payload_json FROM decisions
        WHERE source_thread_id = ${threadId} ORDER BY number
      `.pipe(Effect.mapError(storage));
      const decisions = yield* decodeRows(rows, nowMs);
      const replacedNumbers = decisions.flatMap(({ replaces }) =>
        replaces === undefined ? [] : [numberOf(replaces)],
      );
      const replaced =
        replacedNumbers.length === 0
          ? []
          : yield* decodeRows(
              yield* sql<Row>`
                SELECT number, payload_json FROM decisions
                WHERE number IN ${sql.in(replacedNumbers)} ORDER BY number
              `.pipe(Effect.mapError(storage)),
              nowMs,
            );
      return { decisions, scopes, replaced };
    }),
    inForce,
    promptDelivery: Effect.fn("Decisions.promptDelivery")(function* ({
      threadId,
      providerThreadId,
      nativeThreadId,
    }) {
      const decisions = yield* inForce(threadId);
      const fingerprint = decisions.map(({ id, updatedAt }) => `${id}@${updatedAt}`).join(";");
      const [row] = yield* sql<{
        covered: number | null;
        fingerprint: string | null;
        latest: number;
      }>`
        SELECT delivered.compaction_ordinal AS covered, delivered.fingerprint,
          COALESCE((
            SELECT MAX(ordinal) FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${threadId} AND provider_thread_id = ${providerThreadId}
              AND type = 'compaction' AND status = 'completed'
          ), 0) AS latest
        FROM (SELECT 1) LEFT JOIN decision_prompt_deliveries AS delivered
          ON delivered.provider_thread_id = ${providerThreadId}
            AND delivered.native_thread_id = ${nativeThreadId}
      `.pipe(Effect.mapError(storage));
      const covered = row?.covered ?? null;
      const delivered = row?.fingerprint ?? null;
      const latest = row?.latest ?? 0;
      const text =
        fingerprint !== ""
          ? renderDecisions(decisions)
          : delivered !== null && delivered !== ""
            ? DECISIONS_NONE_IN_FORCE
            : "";
      return {
        text,
        fingerprint,
        compactionOrdinal: latest,
        due: text !== "" && (covered === null || latest > covered || delivered !== fingerprint),
      };
    }),
    notePromptDelivery: Effect.fn("Decisions.notePromptDelivery")(function* (
      { providerThreadId, nativeThreadId },
      { compactionOrdinal, fingerprint },
    ) {
      yield* sql`
        INSERT INTO decision_prompt_deliveries
          (provider_thread_id, native_thread_id, compaction_ordinal, fingerprint)
        VALUES (${providerThreadId}, ${nativeThreadId}, ${compactionOrdinal}, ${fingerprint})
        ON CONFLICT (provider_thread_id, native_thread_id) DO UPDATE SET
          compaction_ordinal = MAX(compaction_ordinal, excluded.compaction_ordinal),
          fingerprint = excluded.fingerprint
      `.pipe(Effect.mapError(storage));
    }),
    resetPromptDelivery: Effect.fn("Decisions.resetPromptDelivery")(function* ({
      providerThreadId,
      nativeThreadId,
    }) {
      yield* sql`
        DELETE FROM decision_prompt_deliveries
        WHERE provider_thread_id = ${providerThreadId} AND native_thread_id = ${nativeThreadId}
      `.pipe(Effect.mapError(storage));
    }),
  });
});

export const layer = Layer.effect(Decisions, make);
