import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
} from "@weave/contracts";
import { quotedBody, shortenText } from "@weave/provider-core/server/handoffBudget";
import { bringsUsersAnswer, messageSender } from "@weave/provider-core/server/turnOriginText";

import { typedByUser } from "./chatReplaySelection.ts";

/** Long enough for an instruction; a longer message is repeated by its beginning and end. */
const MAX_CHARS = 2_000;

/** Whether a record hands this conversation's history from another provider to `target`. */
export const isProviderSwitch = (
  handoff: OrchestrationV2ContextHandoff,
  target: Pick<OrchestrationV2ProviderThread, "id" | "providerInstanceId">,
  providerThreads: ReadonlyArray<Pick<OrchestrationV2ProviderThread, "id" | "providerInstanceId">>,
): boolean =>
  handoff.toProviderThreadId === target.id &&
  handoff.history?.carry !== undefined &&
  handoff.history.carry.mode !== "summary" &&
  handoff.fromProviderThreadIds.length > 0 &&
  handoff.fromProviderThreadIds.every((id) => {
    const from = providerThreads.find((thread) => thread.id === id);
    return from !== undefined && from.providerInstanceId !== target.providerInstanceId;
  });

/**
 * The user's last message before a run, to stand right before their new one after a provider switch.
 * Read only in the history, a stop is easily taken for lifted by a vague "go on". Empty unless they
 * typed that message in this thread: an answer to a card or a review, an imported message or one
 * from the thread this was forked from is not repeated, and neither is an older one in its place.
 */
export function switchRepeat(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>,
  beforeRunOrdinal: number,
): string {
  const row = rows.findLast(({ item, visibility }) => {
    if (item.type !== "user_message") return false;
    if (messageSender(item) !== null && !bringsUsersAnswer(item.origin)) return false;
    if (item.runId === null || visibility !== "local") return true;
    const run = runs.find(({ id }) => id === item.runId);
    return run !== undefined && run.status !== "rolled_back" && run.ordinal < beforeRunOrdinal;
  });
  if (row === undefined || row.item.runId === null || row.visibility !== "local") return "";
  const text = typedByUser(row.item);
  if (text === null) return "";
  const part =
    text.length <= MAX_CHARS
      ? { text, shortened: undefined }
      : shortenText(text, MAX_CHARS, (candidate) => candidate.text.length <= MAX_CHARS);
  return part === null
    ? ""
    : `[The user's last message before this switch, repeated because it still holds unless their new message clearly changes it:]\n${quotedBody(part.text, part.shortened)}`;
}
