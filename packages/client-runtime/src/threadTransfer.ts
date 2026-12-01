import type { PeerLinkSummary, ThreadHandoffResult } from "@t3tools/contracts";

/**
 * Why a handoff to `link` would carry only the conversation, when the link alone says so. The
 * destination can still refuse the files for its own reasons; `conversationOnlyReason` reads those.
 */
export function linkConversationOnlyReason(
  link: Pick<PeerLinkSummary, "access" | "label">,
): string | null {
  return link.access === "full-access"
    ? null
    : `The link to ${link.label} is not paired with full access, which carrying files needs.`;
}

/** The reason a handoff was refused because its files cannot travel, or null for other failures. */
export function conversationOnlyReason(cause: unknown): string | null {
  return typeof cause === "object" &&
    cause !== null &&
    "conversationOnly" in cause &&
    typeof cause.conversationOnly === "string"
    ? cause.conversationOnly
    : null;
}

/** What a finished handoff moved and where, in one or two sentences. */
export function handoffResultSummary(result: ThreadHandoffResult, label: string): string {
  const workspace = result.workspace ?? null;
  const moved =
    workspace === null
      ? `The conversation is on ${label}.`
      : workspace.worktreePath === null
        ? `The conversation is on ${label}, without a checkout.`
        : `The conversation and branch ${workspace.branch} are on ${label}.`;
  const evidence =
    result.evidence === undefined
      ? ""
      : ` ${result.evidence.merged} evidence ${result.evidence.merged === 1 ? "file" : "files"} copied${result.evidence.skipped.length === 0 ? "" : `, ${result.evidence.skipped.length} kept as ${label} had them`}.`;
  const source = result.sourceArchived
    ? " The source thread is archived."
    : " The source thread is still open.";
  return `${moved}${evidence}${source}${result.notice === undefined ? "" : ` ${result.notice}`}`;
}
