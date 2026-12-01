import type { OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type LineageParentRelation = "fork" | "side-chat" | "subagent" | "context";
type LineageBranchKind = "fork" | "side-chat";
export type LineageGroupId = "side-chats" | "forks" | "siblings";
export type ThreadLineageOrigin = Pick<OrchestrationV2ThreadShell, "lineage" | "forkedFrom">;

interface LineageGroup {
  readonly id: LineageGroupId;
  readonly title: string;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
}

export interface ThreadLineage {
  /** Null when the thread has no parent, or its own row is not loaded. */
  readonly parentThreadId: ThreadId | null;
  /** The parent's row, or null when this device has none for it. */
  readonly parent: OrchestrationV2ThreadShell | null;
  readonly parentRelation: LineageParentRelation | null;
  /** Non-empty groups in display order. */
  readonly groups: ReadonlyArray<LineageGroup>;
}

/** A fork from a run names its source thread there; anything else uses its lineage parent. */
function lineageParentThreadId(thread: ThreadLineageOrigin): ThreadId | null {
  return thread.forkedFrom?.type === "run"
    ? thread.forkedFrom.threadId
    : thread.lineage.parentThreadId;
}

function parentRelation(thread: ThreadLineageOrigin): LineageParentRelation {
  if (thread.lineage.relationshipToParent === "subagent") return "subagent";
  if (thread.lineage.contextArchive !== undefined) return "context";
  if (thread.lineage.sideChat === true) return "side-chat";
  return "fork";
}

/**
 * Subagents belong to the Agents sheet, and context archives already show inline in the feed as
 * earlier conversation, so only side chats and forks count as branches here.
 */
function lineageBranchKind(thread: OrchestrationV2ThreadShell): LineageBranchKind | null {
  if (thread.lineage.relationshipToParent === "subagent") return null;
  if (thread.lineage.contextArchive !== undefined) return null;
  if (thread.lineage.sideChat === true) return "side-chat";
  return thread.lineage.relationshipToParent === "fork" ? "fork" : null;
}

function createdAtMillis(thread: OrchestrationV2ThreadShell): number | null {
  const createdAt: unknown = thread.createdAt;
  if (!DateTime.isDateTime(createdAt)) return null;
  const millis = DateTime.toEpochMillis(createdAt);
  return Number.isFinite(millis) ? millis : null;
}

/** Newest created first; rows without a usable time go last; ties break by ID. */
function newestFirst(left: OrchestrationV2ThreadShell, right: OrchestrationV2ThreadShell): number {
  const leftAt = createdAtMillis(left);
  const rightAt = createdAtMillis(right);
  if (leftAt !== rightAt) {
    if (leftAt === null) return 1;
    if (rightAt === null) return -1;
    return rightAt - leftAt;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * The thread's parent, its side chats and forks, and its parent's other branches, from one
 * environment's rows. Rows come ordered most authoritative first, so the first copy of an ID wins.
 */
export function deriveThreadLineage(input: {
  readonly threadId: ThreadId;
  readonly selectedThread?: ThreadLineageOrigin | undefined;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly isHidden: (threadId: ThreadId) => boolean;
}): ThreadLineage {
  const byId = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of input.threads) {
    if (!byId.has(thread.id)) byId.set(thread.id, thread);
  }
  const current = byId.get(input.threadId) ?? input.selectedThread ?? null;
  const parentThreadId = current === null ? null : lineageParentThreadId(current);
  const parentHidden = parentThreadId !== null && input.isHidden(parentThreadId);

  const sideChats: OrchestrationV2ThreadShell[] = [];
  const forks: OrchestrationV2ThreadShell[] = [];
  const siblings: OrchestrationV2ThreadShell[] = [];
  for (const thread of byId.values()) {
    if (thread.id === input.threadId || input.isHidden(thread.id)) continue;
    const kind = lineageBranchKind(thread);
    if (kind === null) continue;
    const parentId = lineageParentThreadId(thread);
    if (parentId === input.threadId) {
      (kind === "side-chat" ? sideChats : forks).push(thread);
    } else if (parentId !== null && parentId === parentThreadId && !parentHidden) {
      siblings.push(thread);
    }
  }

  const groups: LineageGroup[] = [];
  const add = (id: LineageGroupId, title: string, threads: OrchestrationV2ThreadShell[]) => {
    if (threads.length > 0) groups.push({ id, title, threads: threads.sort(newestFirst) });
  };
  add("side-chats", "Side chats", sideChats);
  add("forks", "Forks", forks);
  add("siblings", "Other branches", siblings);

  if (parentHidden) return { parentThreadId: null, parent: null, parentRelation: null, groups };
  return {
    parentThreadId,
    parent: parentThreadId === null ? null : (byId.get(parentThreadId) ?? null),
    parentRelation: current === null || parentThreadId === null ? null : parentRelation(current),
    groups,
  };
}

/** Same parent and the same row objects in the same groups, so a sheet can skip a re-render. */
export function threadLineageEqual(left: ThreadLineage, right: ThreadLineage): boolean {
  return (
    left.parentThreadId === right.parentThreadId &&
    left.parent === right.parent &&
    left.parentRelation === right.parentRelation &&
    left.groups.length === right.groups.length &&
    left.groups.every((group, index) => {
      const other = right.groups[index];
      return (
        other !== undefined &&
        group.id === other.id &&
        group.threads.length === other.threads.length &&
        group.threads.every((thread, row) => thread === other.threads[row])
      );
    })
  );
}

export const PARENT_RELATION_LABELS: Record<LineageParentRelation, string> = {
  fork: "Forked from",
  "side-chat": "Side chat of",
  subagent: "Agent of",
  context: "Earlier context of",
};

/** The second line of a row: what the thread is to this one, then what it is doing. */
export function lineageRowDetail(input: {
  readonly thread: OrchestrationV2ThreadShell;
  readonly relation: string;
}): string {
  const { thread } = input;
  const parts = [input.relation];
  if (thread.archivedAt !== null) parts.push("Archived");
  else if (thread.pendingRuntimeRequest !== null) parts.push("Needs input");
  else if (thread.activityRunStatus != null) parts.push("Working");
  return parts.join(" · ");
}
