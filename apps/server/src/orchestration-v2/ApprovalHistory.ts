import {
  type AnsweredApproval,
  APPROVAL_KIND_LABEL,
  ApprovalHistoryError,
  type ApprovalHistoryInput,
  type ApprovalHistoryPage,
  type ApprovalOutcome,
  ProviderRequestKind,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { agentHome, makeStoreReads } from "../profiles/homes.ts";
import { approvalAction, approvalReason } from "./approvalAction.ts";

const PAGE_ROWS = 50;

export class ApprovalHistory extends Context.Service<
  ApprovalHistory,
  {
    /**
     * Approvals that no longer wait, the last ended first, from threads that are not deleted. It
     * never returns a full command. An agent gets those of its own profile, and its tool drops the
     * threads that agent may not read.
     */
    readonly list: (
      input: ApprovalHistoryInput,
    ) => Effect.Effect<ApprovalHistoryPage, ApprovalHistoryError>;
  }
>()("weave/orchestration-v2/ApprovalHistory") {}

type Row = Pick<AnsweredApproval, "requestId" | "threadId" | "threadTitle" | "kind" | "askedAt"> & {
  readonly endedAt: string;
  readonly nodeId: string;
  readonly status: string;
  readonly decision: string | null;
  readonly discussed: number | null;
  readonly repeat: number | null;
  readonly allowedBy: string | null;
  readonly runtimeMode: AnsweredApproval["runtimeMode"] | null;
  readonly leadId: AnsweredApproval["threadId"] | null;
  readonly leadTitle: string | null;
};

function outcomeOf(
  row: Pick<Row, "status" | "decision" | "discussed" | "repeat">,
): ApprovalOutcome {
  if (row.status === "expired") return "expired";
  if (row.status === "cancelled") return "cancelled";
  if (row.discussed) return "discussed";
  switch (row.decision) {
    case "accept":
      // "Always allow this command" travels as an approval that repeats.
      return row.repeat ? "approved-always" : "approved";
    case "acceptForSession":
      return "approved-session";
    case "acceptAlways":
      return "approved-always";
    case "decline":
      return "refused";
    case "cancel":
      return "cancelled";
    default:
      return "answered";
  }
}

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  /** The thread and every helper below it. */
  const family = Effect.fnUntraced(function* (threadId: string) {
    const members = yield* sql<{ readonly id: string; readonly parentId: string | null }>`
      SELECT thread_id AS id, json_extract(payload_json, '$.lineage.parentThreadId') AS "parentId"
      FROM orchestration_v2_projection_threads
      WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END = (
          SELECT json_extract(payload_json, '$.lineage.rootThreadId')
          FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
        )
        AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'`;
    const ids = new Set([threadId]);
    // A set's loop also visits what is added on the way, so helpers of helpers come too.
    for (const id of ids)
      for (const member of members) if (member.parentId === id) ids.add(member.id);
    return [...ids];
  });

  const list = Effect.fn("ApprovalHistory.list")(
    function* (input: ApprovalHistoryInput) {
      const threads = input.threadId === undefined ? null : yield* family(input.threadId);
      const caller = yield* agentHome(sql);
      const readable = (thread: "t" | "lead") =>
        caller === undefined
          ? sql`1 = 1`
          : sql`(NOT EXISTS (SELECT 1 FROM profiles) OR json_extract(${sql.literal(thread)}.payload_json,
              '$.homeProfileId') IS ${caller.homeProfileId ?? null})`;
      const query = input.query?.trim().toLowerCase() ?? "";
      const kinds = ProviderRequestKind.literals.filter((kind) =>
        APPROVAL_KIND_LABEL[kind].toLowerCase().includes(query),
      );
      const cut = input.cursor?.indexOf("|") ?? -1;
      const before = input.cursor?.slice(0, cut);
      const beforeId = input.cursor?.slice(cut + 1);
      const ended = sql.literal("COALESCE(r.resolved_at, r.created_at)");
      const rows = yield* sql<Row>`
        SELECT r.runtime_request_id AS "requestId", r.thread_id AS "threadId", t.title AS "threadTitle",
          r.node_id AS "nodeId", r.kind, r.status, r.created_at AS "askedAt", ${ended} AS "endedAt",
          json_extract(r.payload_json, '$.decision') AS decision,
          json_extract(r.payload_json, '$.discussed') AS discussed,
          json_extract(r.payload_json, '$.repeat') AS "repeat",
          json_extract(r.payload_json, '$.allowedBy') AS "allowedBy",
          json_extract(r.payload_json, '$.runtimeMode') AS "runtimeMode",
          lead.thread_id AS "leadId", lead.title AS "leadTitle"
        FROM orchestration_v2_projection_runtime_requests r
        JOIN orchestration_v2_projection_threads t
          ON t.thread_id = r.thread_id AND t.deleted_at IS NULL
        LEFT JOIN orchestration_v2_projection_threads lead
          ON lead.thread_id = json_extract(t.payload_json, '$.lineage.parentThreadId')
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
          AND lead.deleted_at IS NULL AND ${readable("lead")}
        WHERE r.status <> 'pending' AND ${readable("t")} AND ${sql.in("r.kind", ProviderRequestKind.literals)}
          ${threads === null ? sql`` : sql`AND ${sql.in("r.thread_id", threads)}`}
          ${
            query === ""
              ? sql``
              : sql`AND (lower(t.title) LIKE ${likePattern(query)} ESCAPE '\\'
                OR lower(lead.title) LIKE ${likePattern(query)} ESCAPE '\\'
                ${kinds.length === 0 ? sql`` : sql`OR ${sql.in("r.kind", kinds)}`})`
          }
          ${
            before === undefined
              ? sql``
              : sql`AND (${ended} < ${before} OR (${ended} = ${before} AND r.runtime_request_id < ${beforeId}))`
          }
        ORDER BY ${ended} DESC, r.runtime_request_id DESC
        LIMIT ${PAGE_ROWS + 1}`;
      const page = rows.slice(0, PAGE_ROWS);
      const items =
        page.length === 0
          ? []
          : yield* sql<{
              readonly requestId: string;
              readonly runId: AnsweredApproval["runId"];
              readonly itemId: AnsweredApproval["itemId"];
              readonly prompt: string | null;
              readonly reason: string | null;
            }>`
              SELECT json_extract(payload_json, '$.requestId') AS "requestId", run_id AS "runId",
                turn_item_id AS "itemId",
                json_extract(payload_json, '$.prompt') AS prompt,
                COALESCE(json_extract(payload_json, '$.reason'), json_extract(payload_json, '$.purpose')) AS reason
              FROM orchestration_v2_projection_turn_items
              WHERE ${sql.in(
                "node_id",
                page.map((row) => row.nodeId),
              )} AND type = 'approval_request'`;
      const asked = new Map(items.map((item) => [item.requestId, item]));
      const last = page.at(-1);
      return {
        approvals: page.map((row): AnsweredApproval => {
          const item = asked.get(row.requestId);
          const asking = approvalAction(item?.prompt ?? null);
          const reason = approvalReason(item?.reason ?? null, item?.prompt ?? null);
          return {
            requestId: row.requestId,
            threadId: row.threadId,
            threadTitle: row.threadTitle,
            ...(row.leadId === null
              ? {}
              : { lead: { threadId: row.leadId, title: row.leadTitle ?? "" } }),
            runId: item?.runId ?? null,
            itemId: item?.itemId ?? null,
            kind: row.kind,
            ...(asking === undefined ? {} : { action: asking.action }),
            ...(asking?.more ? { more: true } : {}),
            outcome: outcomeOf(row),
            ...(row.allowedBy === null ? {} : { allowedEarlier: true }),
            askedAt: row.askedAt,
            endedAt: row.endedAt,
            ...(reason === undefined ? {} : { reason }),
            ...(row.runtimeMode === null ? {} : { runtimeMode: row.runtimeMode }),
          };
        }),
        nextCursor:
          rows.length > PAGE_ROWS && last !== undefined
            ? `${last.endedAt}|${last.requestId}`
            : null,
      };
    },
    Effect.mapError((cause) => new ApprovalHistoryError({ cause })),
  );

  const failed = (cause: unknown) => new ApprovalHistoryError({ cause });
  const store = ApprovalHistory.of({ list });
  return makeStoreReads(sql, failed).declareStore(store, {
    checksItself: { "leaves out hidden threads": ["list"] },
  });
});

export const layer = Layer.effect(ApprovalHistory, make);
