import { OrchestratorMcpFailure, type ThreadId } from "@weave/contracts";
import {
  everyMessage,
  numberedTurnOrigins,
  turnInputMessageIds,
} from "@weave/shared/messageReactions";
import * as Effect from "effect/Effect";

import { readContinuedRuns } from "../orchestration-v2/continuedRuns.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
} from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { unavailable } from "./threadAccess.ts";

/** Resolves a turn-local origin number before a send crosses an environment boundary. */
export const resolveThreadReplyTo = Effect.fn("Mcp.resolveThreadReplyTo")(function* (
  threads: ThreadManagement.ThreadManagementService["Service"],
  threadId: ThreadId | undefined,
  replyTo: number | undefined,
) {
  if (replyTo === undefined) return undefined;
  const unknown = new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `Unknown replyTo ${replyTo}: use a numbered <weave_origin> n from the current turn.`,
  });
  if (threadId === undefined) return yield* unknown;
  const read = <K extends ProjectionRecordField>(
    fields: ReadonlyArray<K>,
    filter: ProjectionRecordFilter,
  ) => threads.getThreadRecords(threadId, fields, filter).pipe(Effect.mapError(unavailable));
  const projection = yield* read(["runs"], { runStatuses: ThreadManagement.ACTIVE_RUN_STATUSES });
  const run = ThreadManagement.latestActiveRun(projection);
  if (run === undefined) return yield* unknown;
  const earlier = yield* readContinuedRuns(run, read);
  const ids = turnInputMessageIds(run, earlier);
  if (ids === undefined) return yield* unknown;
  const records = yield* read(["messages"], { messageIds: ids });
  const byId = new Map(records.messages.map((message) => [message.id, message]));
  const messages = everyMessage(ids, (id) => byId.get(id));
  if (messages === undefined) return yield* unknown;
  const match = numberedTurnOrigins(messages).find(({ index }) => index === replyTo);
  if (match === undefined) return yield* unknown;
  return match.message.id;
});
