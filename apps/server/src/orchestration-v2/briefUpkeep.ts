import type { OrchestrationV2ProviderTurn, ProviderTurnId, ThreadBrief } from "@weave/contracts";
import * as DateTime from "effect/DateTime";

/** Share of the compaction point at which a brief saved earlier in the window is worth refreshing. */
export const BRIEF_UPKEEP_SHARE = 0.75;

export interface BriefUpkeepDue {
  /** Context used, as a percent of the point the provider compacts at. */
  readonly percent: number;
  readonly missing: boolean;
}

const usageShare = (turn: OrchestrationV2ProviderTurn, compactAt: number | undefined) => {
  const usage = turn.tokenUsage;
  if (usage === undefined) return null;
  const limit = Math.min(usage.maxTokens || Infinity, compactAt ?? Infinity);
  return Number.isFinite(limit) ? usage.usedTokens / limit : null;
};

/**
 * Whether an ordinary turn should ask the agent to refresh the brief before compaction: usage in
 * the window since the latest compaction crossed {@link BRIEF_UPKEEP_SHARE}, the brief predates the
 * crossing, and no completed prompted turn since carried the request.
 */
export function briefUpkeepDue(input: {
  /** The provider conversation's own turns. */
  readonly turns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  /** When each completed compaction of the conversation finished. */
  readonly compactedAt: ReadonlyArray<number>;
  /** The token count the provider compacts at, when it reports one. */
  readonly compactAt: number | undefined;
  readonly brief: Pick<ThreadBrief, "updatedAt"> | null;
  /** Turns that answered an ordinary user prompt, the turns this request rides. */
  readonly promptedTurnIds: ReadonlySet<ProviderTurnId>;
}): BriefUpkeepDue | null {
  const windowStart = Math.max(-Infinity, ...input.compactedAt);
  // The turn that compacted reported usage from before it, so the window starts after it.
  const window = input.turns
    .filter(
      (turn) => turn.startedAt !== null && DateTime.toEpochMillis(turn.startedAt) > windowStart,
    )
    .toSorted((left, right) => left.ordinal - right.ordinal);
  const crossing = window.find(
    (turn) => (usageShare(turn, input.compactAt) ?? 0) >= BRIEF_UPKEEP_SHARE,
  );
  if (crossing?.startedAt == null) return null;
  const crossedAt = DateTime.toEpochMillis(crossing.startedAt);
  if (input.brief !== null && Date.parse(input.brief.updatedAt) >= crossedAt) return null;
  const carried = window.some(
    (turn) =>
      turn.ordinal > crossing.ordinal &&
      turn.status === "completed" &&
      input.promptedTurnIds.has(turn.id),
  );
  if (carried) return null;
  const latest = Math.max(...window.map((turn) => usageShare(turn, input.compactAt) ?? 0));
  return { percent: Math.min(100, Math.round(latest * 100)), missing: input.brief === null };
}

/** The request an ordinary turn carries when {@link briefUpkeepDue} says the brief needs work. */
export const briefUpkeepNote = (due: BriefUpkeepDue): string =>
  [
    "<weave_brief_upkeep>",
    `Context is ${due.percent}% of the way to automatic compaction, and this thread's brief ${due.missing ? "does not exist yet" : "was last saved before context grew this large"}. Before you end this turn, refresh it: thread_brief_read, then thread_brief_write with the brief's revision as expectedRevision (0 if none). Write the current state, not a log: apply the user's corrections, list commitments still outstanding, keep what shipped separate from what is actually installed or deployed, and delete statements that are no longer true. Point to tickets for requirements and to the checklist for open steps instead of copying them. Then carry on with the user's message.`,
    "</weave_brief_upkeep>",
  ].join("\n");
