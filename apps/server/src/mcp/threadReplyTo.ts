import { OrchestratorMcpFailure, type ThreadId } from "@weave/contracts";
import { numberedTurnOrigins, turnInputMessageIds } from "@weave/shared/messageReactions";
import * as Effect from "effect/Effect";

import { readContinuedRuns } from "../orchestration-v2/continuedRuns.ts";
import type { ProjectionRecordFilter } from "../orchestration-v2/ProjectionStore.ts";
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
  const readRuns = (filter: Pick<ProjectionRecordFilter, "runIds" | "runStatuses">) =>
    threads.getThreadRecords(threadId, ["runs"], filter).pipe(Effect.mapError(unavailable));
  const projection = yield* readRuns({ runStatuses: ThreadManagement.ACTIVE_RUN_STATUSES });
  const run = ThreadManagement.latestActiveRun(projection);
  if (run === undefined) return yield* unknown;
  const earlier = yield* readContinuedRuns(run, (runIds) =>
    readRuns({ runIds }).pipe(Effect.map(({ runs }) => runs)),
  );
  const ids = turnInputMessageIds(run, earlier);
  if (ids === undefined) return yield* unknown;
  const { messages } = yield* threads
    .getThreadRecords(threadId, ["messages"], { messageIds: ids })
    .pipe(Effect.mapError(unavailable));
  const byId = new Map(messages.map((message) => [message.id, message]));
  const match = numberedTurnOrigins(
    ids.flatMap((id) => {
      const message = byId.get(id);
      return message === undefined ? [] : [message];
    }),
  ).find(({ index }) => index === replyTo);
  if (match === undefined) return yield* unknown;
  return match.message.id;
});
