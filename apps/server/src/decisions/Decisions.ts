import {
  Decision,
  DecisionError,
  type DecisionAuthorInput,
  type DecisionConfirmInput,
  type DecisionCorrectInput,
  type DecisionCreateInput,
  type DecisionDiscardInput,
  DecisionCondition,
  DecisionExpiry,
  DecisionId,
  DecisionText,
  type DecisionList,
  type DecisionHistoryInput,
  type DecisionHistoryPage,
  type DecisionListInput,
  type DecisionOverview,
  type DecisionOverviewInput,
  type DecisionRescopeInput,
  type DecisionRestoreInput,
  type DecisionScope,
  type DecisionWidening,
  type DecisionWithdrawInput,
  type ProjectId,
  type ProviderThreadId,
  type ThreadId,
  type ThreadQuestion,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  currentUserMessage,
  deliveredUserMessage,
} from "../orchestration-v2/currentUserMessage.ts";
import { makeStoreReads, threadHome } from "../profiles/homes.ts";
import { ThreadRecord } from "../threadRecord/ThreadRecord.ts";
import { estimateTextTokens } from "@weave/provider-core/server/handoffBudget";

import {
  DECISIONS_NONE_IN_FORCE,
  DECISIONS_PROMPT_MAX_BYTES,
  renderDecisions,
  renderDecisionsBlock,
  renderDecisionsExpired,
  renderDecisionsWithdrawn,
} from "./renderDecisions.ts";
import {
  chooseScope,
  sameScope,
  type ScopeThread,
  readScopeThread,
  scopeOptionsQuery,
  scopeTarget,
} from "./scopeOptions.ts";

/** Why an answer cannot be recorded as the user's confirmed decision; its message tells the agent. */
export class DecisionAnswerRefusal extends Schema.TaggedError<DecisionAnswerRefusal>()(
  "DecisionAnswerRefusal",
  { message: Schema.String },
) {}

export class Decisions extends Context.Service<
  Decisions,
  {
    /** An agent records a decision from an answered question; it waits for the user to confirm. */
    readonly create: (input: DecisionCreateInput) => Effect.Effect<Decision, DecisionError>;
    readonly confirm: (input: DecisionConfirmInput) => Effect.Effect<Decision, DecisionError>;
    readonly correct: (input: DecisionCorrectInput) => Effect.Effect<Decision, DecisionError>;
    readonly discard: (input: DecisionDiscardInput) => Effect.Effect<Decision, DecisionError>;
    readonly withdraw: (input: DecisionWithdrawInput) => Effect.Effect<Decision, DecisionError>;
    /** Undo a withdraw: the decision applies again with its scope and expiry unchanged. */
    readonly restore: (input: DecisionRestoreInput) => Effect.Effect<Decision, DecisionError>;
    /**
     * Record the user's submitted answer to one of the thread's own questions as a decision in
     * force: the question, the labels of the options they chose and their whole note, as they
     * read them. Recording the same answer again returns the decision it made.
     */
    readonly recordAnswer: (input: {
      readonly threadId: ThreadId;
      readonly questionId: string;
      /** The question as the thread's workspace holds it now; undefined when it has none. */
      readonly question: ThreadQuestion | undefined;
    }) => Effect.Effect<Decision, DecisionError | DecisionAnswerRefusal>;
    /** The user's own decision, in force at once. */
    readonly author: (input: DecisionAuthorInput) => Effect.Effect<Decision, DecisionError>;
    /** Replace a decision in force with the same decision at another scope. */
    readonly rescope: (input: DecisionRescopeInput) => Effect.Effect<Decision, DecisionError>;
    /**
     * What applies to a thread now, with the decisions block a new thread in its project would
     * receive, rendered as its first turn renders it.
     */
    readonly overview: (
      input: DecisionOverviewInput,
    ) => Effect.Effect<DecisionOverview, DecisionError>;
    /** A page of what a thread recorded or received, newest first. */
    readonly history: (
      input: DecisionHistoryInput,
    ) => Effect.Effect<DecisionHistoryPage, DecisionError>;
    /** The decisions a thread recorded, in every state, and the scopes the user can give them. */
    readonly list: (input: DecisionListInput) => Effect.Effect<DecisionList, DecisionError>;
    /** Confirmed, unexpired decisions whose scope reaches the thread, from threads not deleted. */
    readonly inForce: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<Decision>, DecisionError>;
    /**
     * The decisions block for a provider conversation, and whether it is due: never delivered,
     * a compaction since, or a different set in force than the one delivered.
     */
    readonly promptDelivery: (
      key: PromptDeliveryKey & {
        readonly threadId: ThreadId;
        /** The thread's session can call decision_list, which a truncated block points to. */
        readonly canList: boolean;
      },
    ) => Effect.Effect<
      {
        readonly text: string;
        readonly due: boolean;
        readonly fingerprint: string;
        readonly compactionOrdinal: number;
        /**
         * The notices for decisions this conversation was given that have since reached their end
         * date unchanged or that the user withdrew; empty when none. They belong to this
         * conversation alone.
         */
        readonly ended: string;
      },
      DecisionError
    >;
    /** Record the set and compaction a provider accepted with a prompt. */
    readonly notePromptDelivery: (
      key: PromptDeliveryKey,
      delivered: { readonly fingerprint: string; readonly compactionOrdinal: number },
    ) => Effect.Effect<void, DecisionError>;
    /** A completed compact command makes the decisions due again in this native conversation. */
    readonly resetPromptDelivery: (key: PromptDeliveryKey) => Effect.Effect<void, DecisionError>;
    /** The source thread of each committed write that can change what awaits the user. */
    readonly changes: Stream.Stream<ThreadId>;
    /** How many decisions the thread proposed still await the user. */
    readonly awaitingCount: (threadId: ThreadId) => Effect.Effect<number, DecisionError>;
    /** Threads with a decision awaiting the user. */
    readonly awaitingThreads: Effect.Effect<ReadonlyArray<ThreadId>, DecisionError>;
  }
>()("weave/decisions/Decisions") {}

type PromptDeliveryKey = {
  readonly providerThreadId: ProviderThreadId;
  readonly nativeThreadId: string;
};

type Row = { readonly number: number; readonly payload_json: string };
type ThreadRow = ScopeThread;

const DecisionJson = Schema.fromJsonString(Decision);
const isDecisionId = Schema.is(DecisionId);
const sameExpiry = Schema.toEquivalence(DecisionExpiry);
/** The same rule, whatever its scope: wording, condition and end date. */
const sameRule = (a: Decision, b: Decision) =>
  a.text === b.text && a.condition === b.condition && sameExpiry(a.expiry, b.expiry);
const encode = Schema.encodeEffect(DecisionJson);
const decode = Schema.decodeEffect(DecisionJson);
const storage = (cause: unknown) => new DecisionError({ code: "storage", cause });
const failure = (code: DecisionError["code"]) => new DecisionError({ code });
const refuseRestore = (restore: NonNullable<DecisionError["restore"]>) =>
  new DecisionError({ code: "restore", restore });
const HISTORY_PAGE_SIZE = 50;
const isDecisionText = Schema.is(DecisionText);
const isDecisionCondition = Schema.is(DecisionCondition);
const refuseAnswer = (message: string) => new DecisionAnswerRefusal({ message });
/** How an agent proposes a rule the answer alone cannot confirm. */
export const proposeInstead =
  "To record a rule from it, pass `text`, with the user's words in `condition`, so the user confirms it.";

/** The wording of a decision recorded from a submitted answer, as the user saw and chose it. */
const answerWording = (question: ThreadQuestion) => {
  const labels = (question.answer?.chosenOptionIds ?? []).map(
    (id) => question.options.find((option) => option.id === id)?.label,
  );
  if (labels.length === 0 || labels.some((label) => label === undefined)) return undefined;
  const note = question.answer?.notes.trim() ?? "";
  return {
    text: `${question.prompt}\nChosen: ${labels.join("; ")}`,
    ...(note === "" ? {} : { condition: note }),
  };
};

/** Why an answer the user has not submitted on the question's card cannot be recorded as given. */
export const waitingForAnswer = (questionId: string) =>
  `${questionId} is waiting for the user's answer; a reopened question's earlier answer no longer stands.`;

/** Why a question holds no answer the user submitted, or undefined when it does. */
const unsubmitted = (question: ThreadQuestion) => {
  switch (question.state) {
    case "open":
    case "deferred":
      return waitingForAnswer(question.id);
    case "withdrawn":
    case "replaced":
      return `${question.id} was ${question.state}, so it has no answer to record.`;
    case "answered":
      if (question.answeredBy !== "user")
        return `${question.id}'s answer is the one you recorded, not one the user submitted.`;
      if (question.answer?.submittedAt == null || question.sentInMessageId === undefined)
        return `${question.id}'s answer was never sent.`;
      return undefined;
  }
};

const expiresAt = (expiry: DecisionExpiry) =>
  expiry.kind === "date" ? Date.parse(expiry.at) : null;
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
  const awaitingChanged = yield* PubSub.unbounded<ThreadId>();
  const announce = <E, R>(effect: Effect.Effect<Decision, E, R>) =>
    effect.pipe(
      Effect.tap((decision) => PubSub.publish(awaitingChanged, decision.source.threadId)),
    );
  const threadRecord = yield* ThreadRecord;

  const decodeRows = (rows: ReadonlyArray<Row>, nowMs: number) =>
    Effect.forEach(rows, (row) =>
      decode(row.payload_json).pipe(Effect.map((decision) => stateAt(decision, nowMs))),
    ).pipe(Effect.mapError(storage));

  const requireThread = Effect.fn("Decisions.requireThread")(function* (threadId: ThreadId) {
    const thread = yield* readScopeThread(sql, threadId).pipe(Effect.mapError(storage));
    if (thread === undefined) return yield* failure("not_found");
    return thread;
  });

  const scopeOptions = Effect.fn("Decisions.scopeOptions")(function* (threadId: ThreadId) {
    return yield* scopeOptionsFor(yield* requireThread(threadId));
  });

  const scopeOptionsFor = (thread: ThreadRow) =>
    scopeOptionsQuery(sql, thread).pipe(Effect.mapError(storage));

  /** A scope the source thread can give its decision, with the server's current label. */
  const allowedScope = Effect.fn("Decisions.allowedScope")(function* (
    threadId: ThreadId,
    scope: DecisionScope,
  ) {
    const option = (yield* scopeOptions(threadId)).find((entry) => sameScope(entry.scope, scope));
    if (option === undefined) return yield* failure("scope");
    return option.scope;
  });

  /**
   * A scope the source thread can give its decision. One reaching further than `from` must carry
   * the reach the user accepted, which still has to match.
   */
  const chosenScope = Effect.fn("Decisions.chosenScope")(function* (
    threadId: ThreadId,
    from: DecisionScope,
    scope: DecisionScope,
    widening: DecisionWidening | undefined,
  ) {
    const chosen = chooseScope(yield* scopeOptions(threadId), from, scope, widening);
    if (typeof chosen === "string") return yield* failure(chosen);
    return chosen;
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

  /**
   * Mark what a decision that just came into force replaces, even if it lapsed or was withdrawn,
   * so a replaced decision can never be put back in force.
   */
  const retireReplaced = Effect.fn("Decisions.retireReplaced")(function* (
    decision: Decision,
    nowMs: number,
    now: string,
  ) {
    if (decision.replaces === undefined) return;
    const previous = yield* load(decision.replaces, nowMs);
    if (
      previous.state !== "confirmed" &&
      previous.state !== "expired" &&
      previous.state !== "withdrawn"
    )
      return;
    yield* write({ ...previous, state: "replaced", replacedBy: decision.id, updatedAt: now });
  });

  const clock = Effect.map(DateTime.now, (now) => ({
    nowMs: DateTime.toEpochMillis(now),
    now: DateTime.formatIso(now),
  }));
  const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: storage }));

  /** Settle an awaiting decision with the user's scope and expiry, and its own or new text. */
  const settle = Effect.fn("Decisions.settle")(
    function* (
      input: DecisionConfirmInput,
      state: "confirmed" | "discarded",
      wording?: Pick<Decision, "text" | "condition">,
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
      const { condition: _agentCondition, ...agentFields } = current;
      const settled = yield* write({
        ...(wording === undefined ? current : { ...agentFields, ...wording }),
        scope,
        expiry,
        state,
        updatedAt: now,
      });
      if (state === "confirmed") yield* retireReplaced(settled, nowMs, now);
      return settled;
    },
    (effect) => transaction(effect).pipe(announce),
  );

  /**
   * Replace a decision in force with the user's new wording at the same scope and end date, so
   * history keeps the wording it had. `seen` is the decision as the user opened it.
   */
  const edit = Effect.fn("Decisions.edit")(
    function* (
      id: DecisionId,
      seen: NonNullable<DecisionCorrectInput["confirmed"]>,
      wording: Pick<Decision, "text" | "condition">,
    ) {
      const { nowMs, now } = yield* clock;
      const current = yield* load(id, nowMs);
      if (
        current.state !== "confirmed" ||
        current.source.threadId !== seen.threadId ||
        current.updatedAt !== seen.updatedAt
      )
        return yield* failure("state");
      yield* requireThread(current.source.threadId);
      const replacement = yield* insert(
        {
          ...wording,
          scope: current.scope,
          expiry: current.expiry,
          source: current.source,
          state: "confirmed",
          replaces: current.id,
        },
        now,
      );
      yield* retireReplaced(replacement, nowMs, now);
      return replacement;
    },
    (effect) => transaction(effect),
  );

  const inForce = Effect.fn("Decisions.inForce")(function* (threadId: ThreadId) {
    const thread = yield* requireThread(threadId);
    const { nowMs } = yield* clock;
    return yield* inForceFor(threadId, thread, nowMs);
  });

  const inForceFor = Effect.fn("Decisions.inForceFor")(function* (
    threadId: ThreadId,
    thread: ThreadRow,
    nowMs: number,
  ) {
    const home = yield* threadHome(sql, threadId).pipe(Effect.mapError(storage));
    const rows = yield* sql<Row>`
      SELECT number, payload_json FROM decisions
      WHERE state = 'confirmed' AND (expires_at_ms IS NULL OR expires_at_ms > ${nowMs})
        -- Every turn start reads this: look up each source instead of listing all threads.
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads AS source
          WHERE source.thread_id = decisions.source_thread_id AND source.deleted_at IS NULL
            -- One for a project holds in the profile it was made in, one for everywhere in all.
            AND (scope_kind <> 'project' OR NOT EXISTS (SELECT 1 FROM profiles)
              OR json_extract(source.payload_json, '$.homeProfileId') IS ${home ?? null}))
        AND (
          (scope_kind = 'thread' AND source_thread_id = ${threadId})
          OR (scope_kind = 'project' AND scope_target = ${thread.project_id})
          OR scope_kind = 'everywhere'
        )
      ORDER BY number
    `.pipe(Effect.mapError(storage));
    return yield* decodeRows(rows, nowMs);
  });

  /** The other threads `decisions` came from, as the view names them. */
  const sourcesOf = Effect.fn("Decisions.sourcesOf")(function* (
    threadId: ThreadId,
    decisions: ReadonlyArray<Decision>,
    recordSources: ReadonlyArray<ThreadId> = [],
  ) {
    const others = [
      ...new Set(
        [...decisions.map(({ source }) => source.threadId), ...recordSources].filter(
          (source) => source !== threadId,
        ),
      ),
    ];
    if (others.length === 0) return [];
    const rows = yield* sql<{ thread_id: ThreadId; title: string; archived_at: string | null }>`
      SELECT thread_id, title, archived_at FROM orchestration_v2_projection_threads
      WHERE thread_id IN ${sql.in(others)}
    `.pipe(Effect.mapError(storage));
    return rows.map((row) => ({
      threadId: row.thread_id,
      title: row.title,
      archived: row.archived_at !== null,
    }));
  });

  const store = Decisions.of({
    create: Effect.fn("Decisions.create")(
      function* (input) {
        const { nowMs, now } = yield* clock;
        yield* requireThread(input.threadId);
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
            scope: { kind: "thread" },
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
      (effect) => transaction(effect).pipe(announce),
    ),
    confirm: Effect.fn("Decisions.confirm")((input) => settle(input, "confirmed")),
    correct: Effect.fn("Decisions.correct")(({ text, condition, confirmed, ...choice }) => {
      const wording = { text, ...(condition === undefined ? {} : { condition }) };
      return confirmed === undefined
        ? settle(choice, "confirmed", wording)
        : edit(choice.id, confirmed, wording);
    }),
    discard: Effect.fn("Decisions.discard")((input) => settle(input, "discarded")),
    withdraw: Effect.fn("Decisions.withdraw")(
      function* (input) {
        const { nowMs, now } = yield* clock;
        const current = yield* load(input.id, nowMs);
        if (current.state !== "confirmed") return yield* failure("state");
        return yield* write({ ...current, state: "withdrawn", updatedAt: now });
      },
      (effect) => transaction(effect),
    ),
    restore: Effect.fn("Decisions.restore")(
      function* (input) {
        const { nowMs, now } = yield* clock;
        const current = yield* load(input.id, nowMs);
        if (current.state === "replaced") return yield* refuseRestore("replaced");
        if (current.state !== "withdrawn") return yield* refuseRestore("not_withdrawn");
        const at = expiresAt(current.expiry);
        if (at !== null && at <= nowMs) return yield* refuseRestore("expired");
        const source = yield* requireThread(current.source.threadId).pipe(
          Effect.mapError((error) =>
            error.code === "not_found" ? refuseRestore("source_deleted") : error,
          ),
        );
        const projects = [source.project_id, scopeTarget(current.scope) ?? source.project_id];
        const [deletedProject] = yield* sql<{ project_id: ProjectId }>`
          SELECT project_id FROM projection_projects
          WHERE project_id IN ${sql.in(projects)} AND deleted_at IS NOT NULL
        `.pipe(Effect.mapError(storage));
        if (deletedProject !== undefined) return yield* refuseRestore("source_deleted");
        const restored = yield* write({ ...current, state: "confirmed", updatedAt: now });
        yield* retireReplaced(restored, nowMs, now);
        return restored;
      },
      (effect) => transaction(effect),
    ),
    recordAnswer: Effect.fn("Decisions.recordAnswer")(
      function* ({ threadId, questionId, question }) {
        if (question === undefined)
          return yield* refuseAnswer(`This thread has no question ${questionId}.`);
        const reason = unsubmitted(question);
        if (reason !== undefined) return yield* refuseAnswer(`${reason} ${proposeInstead}`);
        const wording = answerWording(question);
        if (wording === undefined)
          return yield* refuseAnswer(
            `The user answered ${question.id} without choosing an option. ${proposeInstead}`,
          );
        if (
          !isDecisionText(wording.text) ||
          (wording.condition !== undefined && !isDecisionCondition(wording.condition))
        )
          return yield* refuseAnswer(
            `${question.id}'s question, choice or note is over 1,000 characters or holds invisible characters, so it cannot be recorded whole. ${proposeInstead}`,
          );
        const sent = yield* deliveredUserMessage(threadId, question.sentInMessageId!).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(storage),
        );
        if (sent === null)
          return yield* refuseAnswer(
            `The message carrying ${question.id}'s answer did not reach this thread's agent, or was rewound. ${proposeInstead}`,
          );
        const { nowMs, now } = yield* clock;
        yield* requireThread(threadId);
        const sourced = yield* decodeRows(
          yield* sql<Row>`
            SELECT number, payload_json FROM decisions
            WHERE source_thread_id = ${threadId}
              AND json_extract(payload_json, '$.source.questionId') = ${question.id}
            ORDER BY number
          `.pipe(Effect.mapError(storage)),
          nowMs,
        );
        // Replacements stored without the question's source still carry its rule forward.
        const earlier = [...sourced];
        for (const decision of sourced) {
          let rule = decision;
          for (
            let hop = 0;
            rule.state === "replaced" && rule.replacedBy !== undefined && hop < 16;
            hop++
          ) {
            const next = yield* load(rule.replacedBy, nowMs).pipe(
              Effect.catchIf(
                (error) => error.code === "not_found",
                () => Effect.undefined,
              ),
            );
            if (next === undefined) break;
            rule = next;
            if (!earlier.some(({ id }) => id === rule.id)) earlier.push(rule);
          }
        }
        const same = earlier.filter(
          (decision) => decision.text === wording.text && decision.condition === wording.condition,
        );
        const live = same.find(({ state }) => state === "confirmed" || state === "awaiting");
        if (live !== undefined) return live;
        if (same[0] !== undefined)
          return yield* refuseAnswer(
            `${same[0].id} already recorded this answer to ${question.id} and is ${same[0].state}; only the user can put a rule back in force.`,
          );
        const standing = earlier.find((decision) => decision.state === "confirmed");
        if (standing !== undefined)
          return yield* refuseAnswer(
            `${standing.id} is in force from an earlier answer to ${question.id}. To change it, pass \`text\` and \`replaces: "${standing.id}"\` so the user confirms the change.`,
          );
        // Only the turn the answer started may record it; a later message may have changed it.
        const current = yield* currentUserMessage(threadId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(storage),
        );
        if (current !== question.sentInMessageId)
          return yield* refuseAnswer(
            `${question.id}'s answer came in an earlier turn, and a later message may have changed it. ${proposeInstead}`,
          );
        return yield* insert(
          {
            ...wording,
            scope: { kind: "thread" },
            expiry: { kind: "replaced" },
            source: { threadId, questionId: question.id },
            state: "confirmed",
          },
          now,
        );
      },
      (effect) => transaction(effect).pipe(announce),
    ),
    author: Effect.fn("Decisions.author")(
      function* (input) {
        const { nowMs, now } = yield* clock;
        yield* requireThread(input.threadId);
        yield* requireFutureExpiry(input.expiry, nowMs);
        const scope = yield* chosenScope(
          input.threadId,
          { kind: "thread" },
          input.scope,
          input.widening,
        );
        return yield* insert(
          {
            text: input.text,
            ...(input.condition === undefined ? {} : { condition: input.condition }),
            scope,
            expiry: input.expiry,
            source: { threadId: input.threadId },
            state: "confirmed",
          },
          now,
        );
      },
      (effect) => transaction(effect),
    ),
    rescope: Effect.fn("Decisions.rescope")(
      function* (input) {
        const { nowMs, now } = yield* clock;
        const current = yield* load(input.id, nowMs);
        if (current.state !== "confirmed" || !sameScope(current.scope, input.from))
          return yield* failure("state");
        if (sameScope(current.scope, input.scope)) return yield* failure("scope");
        const scope = yield* chosenScope(
          current.source.threadId,
          current.scope,
          input.scope,
          input.widening,
        );
        const replacement = yield* insert(
          {
            text: current.text,
            ...(current.condition === undefined ? {} : { condition: current.condition }),
            scope,
            expiry: current.expiry,
            source: current.source,
            state: "confirmed",
            replaces: current.id,
          },
          now,
        );
        yield* retireReplaced(replacement, nowMs, now);
        return replacement;
      },
      (effect) => transaction(effect),
    ),
    overview: Effect.fn("Decisions.overview")(function* ({ threadId }) {
      const thread = yield* requireThread(threadId);
      const { nowMs } = yield* clock;
      const scopes = yield* scopeOptionsFor(thread);
      const inForceNow = yield* inForceFor(threadId, thread, nowMs);
      const awaiting = yield* sql<{ number: number }>`
        SELECT number FROM decisions
        WHERE source_thread_id = ${threadId} AND state = 'awaiting'
        ORDER BY number DESC
      `.pipe(Effect.mapError(storage));
      const block = renderDecisionsBlock(
        inForceNow.filter(({ scope }) => scope.kind !== "thread"),
        { canList: true },
      );
      const record = yield* threadRecord
        .overview(threadId)
        .pipe(
          Effect.mapError((error) =>
            error.code === "not_found" ? failure("not_found") : storage(error),
          ),
        );
      return {
        inForce: inForceNow,
        awaiting: awaiting.map(({ number }): DecisionId => `D-${number}`),
        scopes,
        sources: yield* sourcesOf(
          threadId,
          inForceNow,
          record.inForce.map((entry) => entry.threadId),
        ),
        record,
        newThread: {
          text: block.text,
          bytes: new TextEncoder().encode(block.text).byteLength,
          maxBytes: DECISIONS_PROMPT_MAX_BYTES,
          estimatedTokens: estimateTextTokens(block.text),
          shown: block.shown,
        },
      };
    }),
    history: Effect.fn("Decisions.history")(function* ({ threadId, before }) {
      const thread = yield* requireThread(threadId);
      const { nowMs } = yield* clock;
      // Walks decision numbers downward and stops at a page; decisions from other threads that
      // never took effect never reached this one.
      const rows = yield* sql<Row>`
        SELECT number, payload_json FROM decisions
        WHERE number < ${before ?? Number.MAX_SAFE_INTEGER}
          AND (
            source_thread_id = ${threadId}
            OR (
              state IN ('confirmed', 'withdrawn', 'replaced')
              AND (
                (scope_kind = 'project' AND scope_target = ${thread.project_id})
                OR scope_kind = 'everywhere'
              )
              AND source_thread_id IN (
                SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL)
            )
          )
        ORDER BY number DESC
        LIMIT ${HISTORY_PAGE_SIZE + 1}
      `.pipe(Effect.mapError(storage));
      const decisions = yield* decodeRows(rows.slice(0, HISTORY_PAGE_SIZE), nowMs);
      return {
        decisions,
        sources: yield* sourcesOf(threadId, decisions),
        next: rows.length > HISTORY_PAGE_SIZE ? rows[HISTORY_PAGE_SIZE - 1]!.number : null,
      };
    }),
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
      canList,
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
          ? renderDecisions(decisions, { canList })
          : delivered !== null && delivered !== ""
            ? DECISIONS_NONE_IN_FORCE
            : "";
      const current = new Set(fingerprint.split(";"));
      const { nowMs } = yield* clock;
      const ended: Array<DecisionId> = [];
      const withdrawn: Array<DecisionId> = [];
      for (const given of delivered === null || covered === null ? [] : delivered.split(";")) {
        const at = given.indexOf("@");
        const id = given.slice(0, at);
        if (given === "" || current.has(given) || at < 0 || !isDecisionId(id)) continue;
        const loadIfAny = (decisionId: DecisionId) =>
          load(decisionId, nowMs).pipe(
            Effect.catchIf(
              (error) => error.code === "not_found",
              () => Effect.undefined,
            ),
          );
        const decision = yield* loadIfAny(id);
        if (decision === undefined) continue;
        // A rescope replaces a decision with the same rule at another scope; follow those, so the
        // rule still ends once here. A replacement with other wording or dates is a new rule, and
        // a rule still in force elsewhere, or rescoped away from this thread, was not withdrawn.
        let rule = decision;
        for (
          let hop = 0;
          rule.state === "replaced" && rule.replacedBy !== undefined && hop < 16;
          hop++
        ) {
          const next = yield* loadIfAny(rule.replacedBy);
          if (next === undefined || !sameRule(next, decision)) break;
          rule = next;
        }
        if (rule.state === "expired") ended.push(id);
        if (rule.state === "withdrawn") withdrawn.push(id);
      }
      const notices = [
        renderDecisionsExpired(ended, { canList }),
        renderDecisionsWithdrawn(withdrawn, { canList }),
      ]
        .filter((part) => part !== "")
        .join("\n\n");
      return {
        text,
        fingerprint,
        compactionOrdinal: latest,
        due:
          (text !== "" || notices !== "") &&
          (covered === null || latest > covered || delivered !== fingerprint),
        ended: notices,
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
      // -1 covers no compaction, so the next turn delivers again; the set it was given stays
      // known, so decisions that ended meanwhile are still named once.
      yield* sql`
        UPDATE decision_prompt_deliveries SET compaction_ordinal = -1
        WHERE provider_thread_id = ${providerThreadId} AND native_thread_id = ${nativeThreadId}
      `.pipe(Effect.mapError(storage));
    }),
    changes: Stream.fromPubSub(awaitingChanged),
    awaitingCount: Effect.fn("Decisions.awaitingCount")(function* (threadId) {
      const [row] = yield* sql<{ count: number }>`
        SELECT count(*) AS count FROM decisions
        WHERE source_thread_id = ${threadId} AND state = 'awaiting'
      `.pipe(Effect.mapError(storage));
      return row?.count ?? 0;
    }),
    // Threads still showing a count are included, so a count whose decisions are gone clears.
    awaitingThreads: sql<{ thread_id: ThreadId }>`
      SELECT DISTINCT source_thread_id AS thread_id FROM decisions WHERE state = 'awaiting'
      UNION
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND json_extract(payload_json, '$.pendingDecisionCount') > 0
    `.pipe(
      Effect.map((rows) => rows.map((row) => row.thread_id)),
      Effect.mapError(storage),
      Effect.withSpan("Decisions.awaitingThreads"),
    ),
  });
  return makeStoreReads(sql, storage, () => failure("not_found")).declareStore(store, {
    forServer: [
      "awaitingThreads",
      "confirm",
      "correct",
      "discard",
      "withdraw",
      "restore",
      "rescope",
    ],
    ofNobody: ["changes", "notePromptDelivery", "resetPromptDelivery"],
  });
});

export const layer = Layer.effect(Decisions, make);
