import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type { MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { renderAssistantCitationsAsText } from "@t3tools/shared/assistantCitations";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import type { ThreadFeedRow } from "./pending-thread-feed";

export const INLINE_SIDE_CHAT_RAIL_COLORS = [
  "border-adaptive-sky-600-400",
  "border-adaptive-emerald-600-400",
  "border-adaptive-amber-700-400",
] as const;

export function inlineSideChatRailColor(depth: number): string {
  const index = Math.max(0, Math.floor(depth) - 1) % INLINE_SIDE_CHAT_RAIL_COLORS.length;
  return INLINE_SIDE_CHAT_RAIL_COLORS[index]!;
}

export type SideChatAttentionKind = "approval" | "input" | null;

export function resolveSideChatAttention(
  sideChat: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest"
  >,
): SideChatAttentionKind {
  if (sideChat.hasPendingApprovals || sideChat.pendingSubagentRequest === "approval") {
    return "approval";
  }
  if (sideChat.hasPendingUserInput || sideChat.pendingSubagentRequest !== null) {
    return "input";
  }
  return null;
}

export interface InlineSideChatBranch {
  readonly id: ThreadId;
  readonly lineage: EnvironmentThreadShell["lineage"];
  readonly forkedFrom: EnvironmentThreadShell["forkedFrom"];
}

export interface InlineSideChatSourceMessage {
  readonly id: MessageId;
  readonly role: "user" | "assistant";
  readonly runId: RunId | null;
  readonly streaming: boolean;
  readonly hasVisibleContent?: boolean;
}

export interface InlineSideChatPlacement<T extends InlineSideChatBranch> {
  readonly byMessageId: ReadonlyMap<MessageId, ReadonlyArray<T>>;
  readonly unplaced: ReadonlyArray<T>;
  readonly contextArchives: ReadonlyArray<T>;
}

export function isNonArchiveSideChat(sideChat: Pick<EnvironmentThreadShell, "lineage">): boolean {
  return sideChat.lineage.contextArchive === undefined;
}

export function hasVisibleMessageContent(
  renderedText: string,
  attachments: ReadonlyArray<unknown> | undefined,
): boolean {
  return renderedText.trim().length > 0 || (attachments?.length ?? 0) > 0;
}

/**
 * Extracts assistant messages that render in the feed so side chats only attach
 * to messages actually present in the loaded history page.
 */
export function collectInlineSideChatSourceMessages(
  feed: ReadonlyArray<ThreadFeedEntry>,
): ReadonlyArray<InlineSideChatSourceMessage> {
  const messages: InlineSideChatSourceMessage[] = [];
  for (const entry of feed) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role !== "assistant") continue;
    const renderedText = renderAssistantCitationsAsText(
      resolveUserMessagePresentation(message).text,
    );
    const hasVisibleContent = hasVisibleMessageContent(renderedText, message.attachments);
    messages.push({
      id: message.id,
      role: message.role,
      runId: message.runId,
      streaming: message.streaming,
      hasVisibleContent,
    });
  }
  return messages;
}

/**
 * Groups non-`contextArchive` side chats onto their source assistant message via
 * `lineage.sideChatAnchor?.messageId`, falls back to the assistant reply for
 * `forkedFrom.runId`, and keeps unplaced side chats reachable when their source
 * message isn't loaded or no anchor or run matches.
 */
export function placeInlineSideChats<T extends InlineSideChatBranch>(
  sideChats: ReadonlyArray<T>,
  messages: ReadonlyArray<InlineSideChatSourceMessage>,
): InlineSideChatPlacement<T> {
  const byMessageId = new Map<MessageId, Array<T>>();
  const unplaced: Array<T> = [];
  const contextArchives: Array<T> = [];
  const candidates: Array<T> = [];
  for (const child of sideChats) {
    if (isNonArchiveSideChat(child)) candidates.push(child);
    else contextArchives.push(child);
  }
  if (candidates.length === 0) {
    return { byMessageId, unplaced, contextArchives };
  }

  const loadedAssistantMessageIds = new Set<MessageId>();
  const assistantRepliesByRun = new Map<RunId, MessageId>();
  for (const message of messages) {
    if (message.role !== "assistant" || message.hasVisibleContent === false) continue;
    loadedAssistantMessageIds.add(message.id);
    if (message.runId !== null && !message.streaming) {
      assistantRepliesByRun.set(message.runId, message.id);
    }
  }

  for (const child of candidates) {
    const anchorMessageId = child.lineage.sideChatAnchor?.messageId;
    const sourceMessageId =
      anchorMessageId !== undefined
        ? loadedAssistantMessageIds.has(anchorMessageId)
          ? anchorMessageId
          : undefined
        : child.forkedFrom?.type === "run"
          ? assistantRepliesByRun.get(child.forkedFrom.runId)
          : undefined;
    if (sourceMessageId === undefined) {
      unplaced.push(child);
      continue;
    }
    const existing = byMessageId.get(sourceMessageId);
    if (existing) existing.push(child);
    else byMessageId.set(sourceMessageId, [child]);
  }

  return { byMessageId, unplaced, contextArchives };
}

/**
 * Collects side chats placed on assistant messages that aren't currently rendered
 * in the presented feed (for example, hidden by a collapsed turn fold or zen mode).
 */
export function collectUnrenderedPlacedSideChats<T>(
  byMessageId: ReadonlyMap<MessageId, ReadonlyArray<T>> | undefined,
  presentedFeed: ReadonlyArray<ThreadFeedRow>,
): ReadonlyArray<T> {
  if (!byMessageId || byMessageId.size === 0) return [];
  const renderedMessageIds = new Set<MessageId>();
  for (const entry of presentedFeed) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      renderedMessageIds.add(entry.message.id);
    }
  }
  const hidden: Array<T> = [];
  for (const [messageId, chats] of byMessageId) {
    if (!renderedMessageIds.has(messageId)) {
      hidden.push(...chats);
    }
  }
  return hidden;
}

export function canRefreshSideChatContext(input: {
  readonly canOperate: boolean;
  readonly supportsRefresh: boolean;
  readonly armed: boolean;
}): boolean {
  return input.canOperate && (input.supportsRefresh || input.armed);
}
