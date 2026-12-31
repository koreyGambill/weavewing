import {
  OrchestrationV2TurnItemJson,
  type OrchestrationV2ProjectedTurnItem,
  OrchestrationV2SearchThreadInput,
  type OrchestrationV2SearchThreadResult,
  type OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import {
  searchableMessageSegments,
  searchablePlanSegments,
  threadFindRuleOut,
} from "@weave/shared/threadFindText";
import { countThreadSearchOccurrences } from "@weave/shared/threadSearch";
import { sentContextSearchSegments } from "@weave/shared/sentContext";
import {
  htmlRenderFromToolItem,
  mcpAppFromToolItem,
  trackedAnswerFromToolItem,
} from "@weave/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as RcRef from "effect/RcRef";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as SqlClient from "effect/sql/SqlClient";
import {
  ProjectionStoreReadError,
  ProjectionStoreThreadNotFoundError,
  type ProjectionStoreV2Error,
} from "./ProjectionStore.ts";

interface FindRow {
  readonly position: number;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
  readonly sourceThreadId: ThreadId;
  readonly sourceItemId: TurnItemId;
}
interface WorkRow extends FindRow {
  readonly runId: OrchestrationV2TurnItem["runId"];
  readonly type: string;
  readonly settled: boolean;
}
interface WorkText {
  readonly text: string;
  readonly failed: boolean;
}
const WORK_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "reasoning",
  "todo_list",
]);
/** Steps a timeline shows even when its tool calls are hidden. */
const NON_TOOL_WORK: ReadonlySet<string> = new Set(["reasoning", "todo_list"]);
/**
 * Characters of messages, and as many of settled steps, kept while find is warm: more than the
 * longest threads hold. Without them each new word reads and renders the whole thread again.
 */
const KEPT_TEXT_LIMIT = 33_554_432;
/** Characters looked through without rendering before others get their turn. */
const LOOK_BATCH = 500_000;
/** Small enough that other reads on the same connection get their turn in between. */
const WORK_BATCH = 500;
interface FindPayload extends FindRow {
  readonly payload: string;
  readonly entryId: string;
  readonly runId: OrchestrationV2TurnItem["runId"];
  readonly type: OrchestrationV2TurnItem["type"];
  readonly emptyText: boolean;
}
interface FindDocument extends FindRow {
  readonly entryId: string;
  readonly runId: OrchestrationV2TurnItem["runId"];
  readonly count: number;
  readonly work?: true;
}
interface RenderedDocument extends Omit<FindDocument, "count"> {
  readonly segments: readonly string[];
  readonly sourceLength: number;
}
type CompletedScans = Map<
  string,
  {
    sequence: number;
    documents: readonly FindDocument[];
    sourceThreadIds: readonly ThreadId[];
  }
>;
// Segments may retain slices of their source text, so the budget includes both.
interface RenderedSnapshot {
  current:
    | {
        key: string;
        sequence: number;
        /** A message no word has asked for yet stays as it was read. */
        documents: readonly (RenderedDocument | FindPayload)[];
        workRows: () => readonly WorkRow[];
        sourceThreadIds: readonly ThreadId[];
      }
    | undefined;
}
interface TextKey {
  readonly text: string;
  readonly role: "user" | "assistant" | "plan";
  readonly streaming: boolean;
  readonly hasContext: boolean;
  readonly cwd: string | undefined;
  readonly skills: NonNullable<OrchestrationV2SearchThreadInput["skills"]>;
}

function textKey(
  item: OrchestrationV2TurnItem,
  cwd: string | undefined,
  skills: TextKey["skills"],
): TextKey {
  return {
    text:
      item.type === "proposed_plan"
        ? item.markdown
        : item.type === "user_message" || item.type === "assistant_message"
          ? item.text
          : item.type === "dynamic_tool" &&
              trackedAnswerFromToolItem(item) !== undefined &&
              typeof item.input === "object" &&
              item.input !== null &&
              "answer" in item.input &&
              typeof item.input.answer === "string"
            ? item.input.answer
            : "",
    role:
      item.type === "proposed_plan" ? "plan" : item.type === "user_message" ? "user" : "assistant",
    streaming: item.type === "assistant_message" && item.streaming,
    hasContext: item.type === "user_message" && item.context !== undefined,
    cwd,
    skills,
  };
}

const decodeSource = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ text: Schema.String, context: Schema.optional(Schema.Unknown) }),
  ),
);

/** The text of a message that shows nothing besides it; undefined for any other item. */
function plainText({ type, payload }: FindPayload): string | undefined {
  if (type !== "user_message" && type !== "assistant_message") return undefined;
  const source = Option.getOrUndefined(decodeSource(payload));
  return source?.context === undefined ? source?.text : undefined;
}

function parseText(key: TextKey): readonly string[] {
  return key.role === "plan"
    ? searchablePlanSegments(key.text, key.cwd)
    : (searchableMessageSegments(
        {
          role: key.role,
          text: key.text,
          streaming: key.streaming,
          context: key.hasContext ? { version: 1, records: [] } : undefined,
        },
        key.cwd,
        key.skills,
      ) ?? []);
}

/**
 * Rendered texts of the threads searched last. An entry is found by the message's own text, so it
 * never goes stale. The limit counts characters, as a few messages can be longer than all others.
 */
function makeKeptTexts(limit: number) {
  const kept = new Map<string, { how: string; segments: readonly string[]; size: number }>();
  let size = 0;
  const drop = (text: string) => {
    size -= kept.get(text)?.size ?? 0;
    kept.delete(text);
  };
  return {
    render(key: TextKey): readonly string[] {
      const { text, skills, ...rest } = key;
      const how = JSON.stringify([rest, skills]);
      const known = kept.get(text);
      const segments = known?.how === how ? known.segments : parseText(key);
      // Set anew, so that the first entry is the one not searched for longest.
      drop(text);
      const entry = {
        how,
        segments,
        size: segments.reduce((sum, segment) => sum + segment.length, text.length),
      };
      kept.set(text, entry);
      size += entry.size;
      for (const oldest of kept.keys()) {
        if (size <= limit) break;
        drop(oldest);
      }
      return segments;
    },
  };
}

function documentFor(row: OrchestrationV2ProjectedTurnItem, count: number): FindDocument {
  return {
    position: row.position,
    visibility: row.visibility,
    sourceThreadId: row.sourceThreadId,
    sourceItemId: row.sourceItemId,
    entryId:
      row.item.type === "user_message" || row.item.type === "assistant_message"
        ? row.item.messageId
        : row.item.id,
    runId: row.item.runId,
    count,
  };
}

const keptSize = (row: RenderedDocument | FindPayload) =>
  "segments" in row
    ? row.segments.reduce((sum, text) => sum + text.length, row.sourceLength)
    : row.payload.length;

function countSegments(segments: readonly string[], query: string) {
  return segments.reduce((sum, text) => sum + countThreadSearchOccurrences(text, query), 0);
}

type Selection = Pick<OrchestrationV2SearchThreadInput, "index" | "start" | "offset">;

/**
 * Messages are counted before work, so a search that starts at no match goes to a message whenever
 * one matches. One rule for every count keeps a repeated search on the same result.
 */
function selectMatch(documents: readonly FindDocument[], input: Selection) {
  const startsAtMatch = documents.some(
    (doc) => doc.entryId === input.start?.entryId && doc.count > input.start.occurrence,
  );
  if (input.index === undefined && !input.offset && !startsAtMatch) {
    const messages = documents.filter((doc) => !doc.work);
    const { document, occurrence } = selectIn(messages, input);
    if (document) return selectIn(documents, { start: { entryId: document.entryId, occurrence } });
  }
  return selectIn(documents, input);
}

function selectIn(documents: readonly FindDocument[], input: Selection) {
  const totalMatches = documents.reduce((sum, doc) => sum + doc.count, 0);
  let requestedIndex = input.index ?? 0;
  if (input.index === undefined && input.start) {
    const startIndex = documents.findIndex((doc) => doc.entryId === input.start?.entryId);
    if (startIndex >= 0) {
      requestedIndex =
        documents.slice(0, startIndex).reduce((sum, doc) => sum + doc.count, 0) +
        Math.min(input.start.occurrence, documents[startIndex]!.count);
      if (requestedIndex >= totalMatches) requestedIndex = 0;
    }
  }
  const activeIndex =
    input.index === undefined && totalMatches > 0
      ? (((requestedIndex + (input.offset ?? 0)) % totalMatches) + totalMatches) % totalMatches
      : Math.min(requestedIndex, Math.max(0, totalMatches - 1));
  let occurrence = activeIndex;
  for (const document of documents) {
    if (occurrence < document.count) return { totalMatches, activeIndex, document, occurrence };
    occurrence -= document.count;
  }
  return { totalMatches, activeIndex, document: null, occurrence: 0 };
}

function resultForSelection(
  selected: ReturnType<typeof selectMatch>,
  documents: readonly FindDocument[],
  snapshotSequence: number,
): OrchestrationV2SearchThreadResult {
  let startIndex = 0;
  const entries = documents.flatMap(({ entryId, runId, count }) => {
    const entry = { entryId, runId, count, startIndex };
    startIndex += count;
    return count > 0 ? [entry] : [];
  });
  const selectedEntry = entries.findIndex((entry) => entry.entryId === selected.document?.entryId);
  const navigation =
    entries.length <= 17
      ? entries
      : Array.from(
          { length: 17 },
          (_, i) => entries[(selectedEntry + i - 8 + entries.length) % entries.length]!,
        );
  return {
    snapshotSequence,
    totalMatches: selected.totalMatches,
    activeIndex: selected.activeIndex,
    navigation,
    match:
      selected.document === null
        ? null
        : {
            entryId: selected.document.entryId,
            runId: selected.document.runId,
            occurrence: selected.occurrence,
          },
  };
}

export const makeThreadFind = Effect.fn("makeThreadFind")(function* (
  readIndex: (threadId: ThreadId) => Effect.Effect<
    readonly (Omit<FindRow, "position"> & {
      readonly item: Pick<OrchestrationV2TurnItem, "type" | "runId" | "status">;
    })[],
    ProjectionStoreV2Error
  >,
) {
  const sql = yield* SqlClient.SqlClient;
  const encodeCacheKey = Schema.encodeEffect(
    Schema.fromJsonString(
      Schema.Struct({
        threadId: ThreadId,
        cwd: Schema.optional(Schema.String),
        query: Schema.optional(Schema.String),
        work: OrchestrationV2SearchThreadInput.fields.work,
        skills: OrchestrationV2SearchThreadInput.fields.skills,
      }),
    ),
  );
  const encodeThreadIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ThreadId)));
  const encodeSources = Schema.encodeEffect(
    Schema.fromJsonString(Schema.Array(Schema.Struct({ threadId: ThreadId, id: TurnItemId }))),
  );
  const decodeItem = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
  const isSnapshotError = Schema.is(
    Schema.Union([ProjectionStoreReadError, ProjectionStoreThreadNotFoundError]),
  );
  const load = Effect.fn("ThreadFind.load")(function* (
    threadId: ThreadId,
    rows: readonly FindRow[],
  ) {
    if (rows.length === 0) return [];
    const sources = yield* encodeSources(
      rows.map((row) => ({ threadId: row.sourceThreadId, id: row.sourceItemId })),
    ).pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })));
    const payloads = yield* sql<{
      thread_id: string;
      turn_item_id: string;
      payload_json: string;
      entry_id: string;
      run_id: OrchestrationV2TurnItem["runId"];
      item_type: OrchestrationV2TurnItem["type"];
      empty_text: number | null;
    }>`
      SELECT item.thread_id, item.turn_item_id, item.payload_json,
        COALESCE(json_extract(item.payload_json, '$.messageId'), item.turn_item_id) AS entry_id,
        json_extract(item.payload_json, '$.runId') AS run_id,
        json_extract(item.payload_json, '$.type') AS item_type,
        json_extract(item.payload_json, '$.text') = '' AS empty_text
      FROM orchestration_v2_projection_turn_items AS item
      JOIN json_each(${sources}) AS wanted
        ON item.thread_id = json_extract(wanted.value, '$.threadId')
          AND item.turn_item_id = json_extract(wanted.value, '$.id')
    `.pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })));
    const byThread = new Map<string, Map<string, (typeof payloads)[number]>>();
    for (const row of payloads) {
      let items = byThread.get(row.thread_id);
      if (!items) byThread.set(row.thread_id, (items = new Map()));
      items.set(row.turn_item_id, row);
    }
    return yield* Effect.forEach(rows, (row) => {
      const payload = byThread.get(row.sourceThreadId)?.get(row.sourceItemId);
      return payload === undefined
        ? Effect.fail(new ProjectionStoreReadError({ threadId }))
        : Effect.succeed({
            ...row,
            payload: payload.payload_json,
            entryId: payload.entry_id,
            runId: payload.run_id,
            type: payload.item_type,
            emptyText: payload.empty_text === 1,
          });
    });
  });
  // Tool output stays unread. Rows show one line, so a long text is matched by its beginning.
  const loadWorkTexts = Effect.fn("ThreadFind.loadWorkTexts")(function* (rows: readonly WorkRow[]) {
    const ids = yield* encodeSources(
      rows.map((row) => ({ threadId: row.sourceThreadId, id: row.sourceItemId })),
    );
    return yield* sql<{ id: TurnItemId; text: string | null; failed: number }>`
        SELECT item.turn_item_id AS id, substr(CASE item.type
          WHEN 'command_execution' THEN json_extract(item.payload_json, '$.input')
          WHEN 'reasoning' THEN json_extract(item.payload_json, '$.text')
          WHEN 'file_search' THEN json_extract(item.payload_json, '$.pattern')
          WHEN 'web_search' THEN json_extract(item.payload_json, '$.patterns')
          WHEN 'file_change' THEN concat_ws(char(10), json_extract(item.payload_json, '$.fileName'),
            (SELECT group_concat(json_extract(value, '$.path'), char(10))
              FROM json_each(item.payload_json, '$.changes')))
          WHEN 'todo_list' THEN (SELECT group_concat(json_extract(value, '$.text'), char(10))
            FROM json_each(item.payload_json, '$.steps'))
          ELSE concat_ws(char(10), json_extract(item.payload_json, '$.input.file_path'),
            json_extract(item.payload_json, '$.input.path'),
            json_extract(item.payload_json, '$.input.pattern'),
            json_extract(item.payload_json, '$.input.query'))
        END || char(10) || coalesce(json_extract(item.payload_json, '$.title'), ''), 1, 2000) AS text,
          item.status = 'failed' OR coalesce(json_extract(item.payload_json, '$.exitCode'), 0) <> 0
            OR json_extract(item.payload_json, '$.outputIndicatesFailure') IS 1 AS failed
        FROM orchestration_v2_projection_turn_items AS item
        JOIN json_each(${ids}) AS wanted
          ON item.thread_id = json_extract(wanted.value, '$.threadId')
            AND item.turn_item_id = json_extract(wanted.value, '$.id')
      `;
  }, NodeSqliteClient.readOnly);
  // Each search borrows this for its whole stream, and all of it is dropped once Find is idle.
  const findCaches = yield* RcRef.make({
    acquire: Effect.all({
      texts: Effect.sync(() => makeKeptTexts(KEPT_TEXT_LIMIT)),
      scans: Effect.sync((): CompletedScans => new Map()),
      rendered: Effect.sync((): RenderedSnapshot => ({ current: undefined })),
      workTexts: Effect.sync(() => ({ byId: new Map<TurnItemId, WorkText>(), size: 0 })),
    }),
    idleTimeToLive: "1 minute",
  });
  const readRevision = Effect.fn("ThreadFind.readRevision")(function* (
    threadIds: readonly ThreadId[],
  ) {
    const sources = yield* encodeThreadIds(threadIds);
    const revision = yield* sql<{ sequence: number }>`
      WITH RECURSIVE source_threads(thread_id) AS (
        SELECT value FROM json_each(${sources})
        UNION
        SELECT json_extract(t.payload_json, '$.forkedFrom.threadId')
        FROM orchestration_v2_projection_threads t
        JOIN source_threads s ON s.thread_id = t.thread_id
        WHERE json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
      )
      SELECT COALESCE(MAX(sequence), 0) AS sequence FROM orchestration_events
      -- The planner otherwise walks every V2 event backwards from the newest,
      -- which takes seconds for a thread that has been idle a long time.
      INDEXED BY idx_orch_events_stream_sequence
      WHERE application_event_version = 2 AND aggregate_kind = 'thread'
        AND stream_id IN (SELECT thread_id FROM source_threads)
    `;
    return revision[0]?.sequence ?? 0;
  });
  const snapshot = Effect.fn("ThreadFind.snapshot")(
    function* (
      input: OrchestrationV2SearchThreadInput,
      scans: CompletedScans,
      renderedSnapshot: RenderedSnapshot,
    ) {
      const { threadId } = input;
      const active = yield* sql<{ cwd: string | null }>`
      SELECT COALESCE(json_extract(t.payload_json, '$.worktreePath'), p.workspace_root) AS cwd
      FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.thread_id = ${threadId} AND t.deleted_at IS NULL AND p.deleted_at IS NULL
    `;
      if (!active[0]) return yield* new ProjectionStoreThreadNotFoundError({ threadId });
      const cwd = active[0].cwd ?? undefined;
      const cacheKey = yield* encodeCacheKey({
        threadId,
        cwd,
        query: input.query,
        ...(input.work === undefined ? {} : { work: input.work }),
        skills: input.skills ?? [],
      });
      const cached = scans.get(cacheKey);
      if (cached && cached.sequence === (yield* readRevision(cached.sourceThreadIds))) {
        const selected = selectMatch(cached.documents, input);
        scans.delete(cacheKey);
        scans.set(cacheKey, cached);
        return { result: resultForSelection(selected, cached.documents, cached.sequence) };
      }
      const documentKey = yield* encodeCacheKey({
        threadId,
        cwd,
        skills: input.skills ?? [],
      });
      const rendered = renderedSnapshot.current;
      if (
        rendered?.key === documentKey &&
        rendered.sequence === (yield* readRevision(rendered.sourceThreadIds))
      ) {
        return {
          rendered: rendered.documents,
          workRows: rendered.workRows,
          cwd,
          sequence: rendered.sequence,
          cacheKey,
          documentKey,
          sourceThreadIds: rendered.sourceThreadIds,
        };
      }
      const index = yield* readIndex(threadId);
      const sourceThreadIds = [...new Set([threadId, ...index.map((row) => row.sourceThreadId)])];
      const sequence = yield* readRevision(sourceThreadIds);
      const encodedThreadIds = yield* encodeThreadIds(sourceThreadIds);
      const answerRows = yield* sql<{ thread_id: string; turn_item_id: string }>`
        SELECT thread_id, turn_item_id FROM orchestration_v2_projection_turn_items
        WHERE thread_id IN (SELECT value FROM json_each(${encodedThreadIds}))
          AND type = 'dynamic_tool'
          AND substr(json_extract(payload_json, '$.toolName'), -11) = 'answer_give'
      `;
      const answerIds = new Set(
        answerRows.map((row) => JSON.stringify([row.thread_id, row.turn_item_id])),
      );
      const candidates = index
        .map((row, position) => ({ ...row, position }))
        .filter(
          (row) =>
            answerIds.has(JSON.stringify([row.sourceThreadId, row.sourceItemId])) ||
            ["user_message", "assistant_message", "proposed_plan", "user_input_request"].includes(
              row.item.type,
            ),
        );
      // Built on first use: a long thread's list would hold up its first message match.
      let steps: readonly WorkRow[] | undefined;
      const workRows = () =>
        (steps ??= index.flatMap(({ item, ...row }, position): WorkRow[] =>
          WORK_TYPES.has(item.type) &&
          // The timeline shows no row for a step that ended without a result.
          ["completed", "failed", "running"].includes(item.status) &&
          !answerIds.has(JSON.stringify([row.sourceThreadId, row.sourceItemId]))
            ? [
                {
                  ...row,
                  position,
                  runId: item.runId,
                  type: item.type,
                  settled: item.status !== "running",
                },
              ]
            : [],
        ));
      const loadAll = Effect.fnUntraced(function* (rows: readonly FindRow[]) {
        const loaded: FindPayload[] = [];
        for (let start = 0; start < rows.length; start += 128) {
          loaded.push(...(yield* load(threadId, rows.slice(start, start + 128))));
        }
        return loaded;
      });
      const payloads = yield* loadAll(candidates);
      // Only runs with an empty reply can hide its fallback, so other tool payloads stay unread.
      const emptyReplyRunIds = new Set(
        payloads.flatMap((row) =>
          row.type === "assistant_message" && row.emptyText && row.runId !== null
            ? [row.runId]
            : [],
        ),
      );
      const toolPayloads = yield* loadAll(
        index
          .map((row, position) => ({ ...row, position }))
          .filter(
            (row) =>
              row.item.type === "dynamic_tool" &&
              row.item.runId !== null &&
              emptyReplyRunIds.has(row.item.runId),
          ),
      );
      return {
        payloads,
        toolPayloads,
        workRows,
        cwd,
        sequence,
        cacheKey,
        documentKey,
        sourceThreadIds,
      };
    },
    (effect) => sql.withTransaction(effect).pipe(NodeSqliteClient.readOnly),
    (effect, input) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isSnapshotError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId: input.threadId, cause }),
        ),
      ),
  );
  const searchThreadStream = (input: OrchestrationV2SearchThreadInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const {
          scans,
          rendered: renderedSnapshot,
          workTexts,
          texts: keptTexts,
        } = yield* RcRef.get(findCaches);
        // Release SQLite before decoding and parsing. Both frames describe one snapshot.
        const data = yield* snapshot(input, scans, renderedSnapshot);
        if (data.result) return Stream.succeed(data.result);
        const { cwd, sequence, cacheKey, documentKey, sourceThreadIds, workRows } = data;
        const payloads = data.payloads ?? [];
        const toolPayloads = data.toolPayloads ?? [];
        const decode = (row: FindPayload) =>
          decodeItem(row.payload).pipe(
            Effect.map((item) => ({ ...row, item })),
            Effect.mapError(
              (cause) => new ProjectionStoreReadError({ threadId: input.threadId, cause }),
            ),
          );
        // Answers rendered inside question cards must not appear as separate matches.
        const foldedAnswerRunIds = new Map<string, OrchestrationV2TurnItem["runId"]>();
        for (const payload of payloads) {
          if (payload.type !== "user_input_request") continue;
          const { item } = yield* decode(payload);
          if (item.type === "user_input_request" && item.questionAnswer)
            foldedAnswerRunIds.set(`async-answer:${item.questionAnswer.requestId}`, item.runId);
        }
        // The timeline hides an empty reply's fallback when its run shows an HTML render or MCP app.
        const embeddedResultRunIds = new Set<OrchestrationV2TurnItem["runId"]>();
        for (const payload of toolPayloads) {
          const { item } = yield* decode(payload);
          if (
            item.type === "dynamic_tool" &&
            ((item.status === "completed" && htmlRenderFromToolItem(item)) ||
              mcpAppFromToolItem(item))
          )
            embeddedResultRunIds.add(item.runId);
        }
        const rows =
          data.rendered ??
          payloads.filter(
            (row) =>
              row.type !== "user_input_request" &&
              !(row.type === "user_message" && foldedAnswerRunIds.get(row.entryId) === row.runId),
          );
        const isRuledOut = threadFindRuleOut(input.query, cwd, input.skills ?? []);
        let looked = 0;
        const documents = new Map<number, FindDocument>();
        const kept = new Map<number, RenderedDocument | FindPayload>();
        const count = Effect.fnUntraced(function* (row: FindPayload | RenderedDocument) {
          const cached = documents.get(row.position);
          if (cached) return cached;
          let rendered: RenderedDocument;
          if ("segments" in row) {
            rendered = row;
          } else {
            const text = plainText(row);
            if (text !== undefined && isRuledOut(text)) {
              const { payload: _payload, type: _type, emptyText: _emptyText, ...place } = row;
              const document: FindDocument = { ...place, count: 0 };
              documents.set(row.position, document);
              kept.set(row.position, row);
              looked += text.length;
              if (looked > LOOK_BATCH) {
                looked = 0;
                yield* Effect.yieldNow;
              }
              return document;
            }
            const decoded = yield* decode(row);
            const key = textKey(decoded.item, cwd, input.skills ?? []);
            const textSegments =
              decoded.item.type === "assistant_message" &&
              decoded.item.text === "" &&
              embeddedResultRunIds.has(decoded.item.runId)
                ? []
                : keptTexts.render(key);
            // The timeline renders what each reference sent below the message text, in this order.
            const segments =
              decoded.item.type === "user_message"
                ? [...textSegments, ...sentContextSearchSegments(decoded.item)]
                : textSegments;
            rendered = { ...documentFor(decoded, 0), segments, sourceLength: key.text.length };
          }
          const { segments, sourceLength: _sourceLength, ...place } = rendered;
          const document: FindDocument = { ...place, count: countSegments(segments, input.query) };
          documents.set(row.position, document);
          kept.set(row.position, rendered);
          yield* Effect.yieldNow;
          return document;
        });
        const countMessages = Effect.gen(function* () {
          for (const row of rows) yield* count(row);
          const ordered = rows.map((row) => kept.get(row.position)!);
          renderedSnapshot.current =
            ordered.reduce((size, row) => size + keptSize(row), 0) <= KEPT_TEXT_LIMIT
              ? { key: documentKey, sequence, documents: ordered, workRows, sourceThreadIds }
              : undefined;
          return rows.map((row) => documents.get(row.position)!);
        });
        const countWork = Effect.gen(function* () {
          const steps = workRows().filter(
            ({ type }) =>
              input.work === "showAll" ||
              input.work === "hideSuccessful" ||
              NON_TOOL_WORK.has(type),
          );
          const texts = new Map<TurnItemId, WorkText>();
          const missing = new Map<TurnItemId, WorkRow>();
          for (const row of steps) {
            // A running step's text can still grow, so it is read by every search.
            const kept = row.settled ? workTexts.byId.get(row.sourceItemId) : undefined;
            if (kept) texts.set(row.sourceItemId, kept);
            else missing.set(row.sourceItemId, row);
          }
          const unread = [...missing.values()];
          for (let start = 0; start < unread.length; start += WORK_BATCH) {
            for (const row of yield* loadWorkTexts(unread.slice(start, start + WORK_BATCH))) {
              const loaded = { text: row.text ?? "", failed: row.failed === 1 };
              texts.set(row.id, loaded);
              if (!missing.get(row.id)?.settled || workTexts.byId.has(row.id)) continue;
              if (workTexts.size + loaded.text.length > KEPT_TEXT_LIMIT) {
                workTexts.byId.clear();
                workTexts.size = 0;
              }
              workTexts.byId.set(row.id, loaded);
              workTexts.size += loaded.text.length;
            }
          }
          return steps.flatMap(({ settled, type, ...row }): FindDocument[] => {
            const step = texts.get(row.sourceItemId);
            const hidden =
              input.work === "hideSuccessful" &&
              settled &&
              !step?.failed &&
              !NON_TOOL_WORK.has(type);
            return !hidden && countThreadSearchOccurrences(step?.text ?? "", input.query) > 0
              ? [{ ...row, entryId: row.sourceItemId, count: 1, work: true }]
              : [];
          });
        }).pipe(
          Effect.mapError(
            (cause) => new ProjectionStoreReadError({ threadId: input.threadId, cause }),
          ),
        );
        const finish = Effect.fnUntraced(function* (messages: readonly FindDocument[]) {
          const ordered = input.work
            ? [...messages, ...(yield* countWork)].sort((a, b) => a.position - b.position)
            : messages;
          scans.delete(cacheKey);
          scans.set(cacheKey, { sequence, documents: ordered, sourceThreadIds });
          if (scans.size > 8) {
            const oldest = scans.keys().next().value;
            if (oldest !== undefined) scans.delete(oldest);
          }
          return resultForSelection(selectMatch(ordered, input), ordered, sequence);
        });
        const finishAll = Stream.fromEffect(Effect.flatMap(countMessages, (all) => finish(all)));
        // A start inside the work can only be placed once the work is counted.
        const startsInWork =
          input.work !== undefined &&
          input.start !== undefined &&
          workRows().some((row) => row.sourceItemId === input.start?.entryId);
        if (input.index !== undefined || (input.offset ?? 0) !== 0 || startsInWork)
          return finishAll;
        const messagesThenWork = Stream.unwrap(
          Effect.map(countMessages, (messages) => {
            const selected = selectMatch(messages, input);
            const found = resultForSelection(selected, messages, sequence);
            return Stream.concat(
              Stream.succeed({ ...found, complete: false, searchingWork: true }),
              Stream.fromEffect(finish(messages)),
            );
          }),
        );
        const rest = input.work ? messagesThenWork : finishAll;
        const anchor = Math.max(
          0,
          rows.findIndex((row) => row.entryId === input.start?.entryId),
        );
        for (let step = 0; step <= rows.length; step++) {
          const index = (anchor + step) % rows.length;
          const row = rows[index];
          if (!row) break;
          const document = yield* count(row);
          const occurrence =
            step === 0 && row.entryId === input.start?.entryId
              ? Math.min(input.start.occurrence, document.count)
              : 0;
          if (occurrence >= document.count) continue;
          const first: OrchestrationV2SearchThreadResult = {
            complete: false,
            snapshotSequence: sequence,
            totalMatches: 1,
            activeIndex: 0,
            match: { entryId: document.entryId, runId: document.runId, occurrence },
          };
          return Stream.concat(Stream.succeed(first), rest);
        }
        return rest;
      }),
    );
  return {
    searchThreadStream,
    searchThread: (input: OrchestrationV2SearchThreadInput) =>
      searchThreadStream(input).pipe(
        Stream.runCollect,
        Effect.map((results) => results[results.length - 1]!),
      ),
  };
});
