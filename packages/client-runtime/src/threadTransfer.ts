import type {
  OrchestrationV2ContextCarry,
  PeerLinkSummary,
  ThreadHandoffResult,
} from "@t3tools/contracts";

import { contextCarryLabel } from "./handoff.ts";

/**
 * Why a handoff to `link` would carry only the conversation, when this side can tell before
 * asking: the source machine runs a version that cannot send files, or the link is not paired
 * with full access. The destination can still refuse the files; `conversationOnlyReason` reads why.
 */
export function linkConversationOnlyReason(
  link: Pick<PeerLinkSummary, "access" | "label">,
  source: { readonly carriesFiles: boolean },
): string | null {
  if (!source.carriesFiles) {
    return "This machine runs a version that cannot send a thread's files.";
  }
  return link.access === "full-access"
    ? null
    : `The link to ${link.label} is not paired with full access, which carrying files needs.`;
}

/**
 * When a reachable destination's advertised capabilities mean the selected context carry will
 * degrade on arrival, explains what the destination will actually do before confirmation.
 */
export function linkContextCarryNote(
  link: Pick<PeerLinkSummary, "label" | "capabilities">,
  carry: OrchestrationV2ContextCarry,
): string | null {
  const capabilities = link.capabilities;
  if (capabilities === undefined) return null;
  if (carry.mode !== "whole" && capabilities.contextCarryMoves !== true) {
    return `${link.label} runs an older version and cannot apply ${contextCarryLabel(carry)} on arrival; it will leave the provider session here and use its default carry.`;
  }
  if (carry.mode === "summary" && capabilities.contextCarrySummary !== true) {
    return `${link.label} does not support Summary carry; it will leave the provider session here and carry the whole saved conversation as text instead.`;
  }
  return null;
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
  const scratch =
    result.scratch === undefined
      ? ""
      : ` ${result.scratch.merged} scratch ${result.scratch.merged === 1 ? "file" : "files"} copied${result.scratch.skipped.length === 0 ? "" : `, ${result.scratch.skipped.length} kept as ${label} had them`}.`;
  const session =
    result.nativeSession === undefined
      ? ""
      : result.nativeSession === null
        ? " The provider session stayed here, so the thread continues from the conversation."
        : " Its next turn resumes the provider session there.";
  const source = result.sourceArchived
    ? " The source thread is archived."
    : " The source thread is still open.";
  return `${moved}${evidence}${scratch}${session}${source}${result.notice === undefined ? "" : ` ${result.notice}`}`;
}
