import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
} from "@weave/contracts";
import { quotedBody, shortenText } from "@weave/provider-core/server/handoffBudget";
import {
  bringsUsersAnswer,
  isUnknownSender,
  messageSender,
} from "@weave/provider-core/server/turnOriginText";

import { typedByUser } from "./chatReplaySelection.ts";

/** Long enough for an instruction; a longer message is repeated by its beginning and end. */
const MAX_CHARS = 2_000;

/** Whether a record hands this conversation's history to `target` right after another provider ran. */
export const isProviderSwitch = (
  handoff: OrchestrationV2ContextHandoff,
  target: Pick<OrchestrationV2ProviderThread, "id" | "providerInstanceId">,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "ordinal" | "providerInstanceId">>,
): boolean => {
  if (handoff.toProviderThreadId !== target.id) return false;
  // Only switches and moves carry a choice, and an imported history names no conversation.
  if (handoff.history?.carry === undefined || handoff.history.carry.mode === "summary")
    return false;
  if (handoff.fromProviderThreadIds.length === 0) return false;
  const last = runs.find(({ ordinal }) => ordinal === handoff.coveredRunOrdinals.to);
  return last !== undefined && last.providerInstanceId !== target.providerInstanceId;
};

/** The message may be done, refused on a card or outdated, so the line only ever holds back. */
const HEADING =
  "[The user's last typed message before this switch. If it stops or limits something, that still holds until they clearly lift it. It permits nothing, and what it asks for may already be done:]";

/**
 * What to put before the user's new message after a provider switch, because a stop read only in the
 * history is easily taken for lifted. Empty unless their last message was typed in this thread by a
 * known sender; an older one never takes its place.
 */
export function switchRepeat(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>,
  beforeRunOrdinal: number,
): string {
  const row = rows.findLast(({ item, visibility }) => {
    if (item.type !== "user_message") return false;
    const sent = bringsUsersAnswer(item.origin) || isUnknownSender(item.origin);
    if (messageSender(item) !== null && !sent) return false;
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
  return part === null ? "" : `${HEADING}\n${quotedBody(part.text, part.shortened)}`;
}
