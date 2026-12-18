import type { GoalDecision, GoalDecisionInput, GroupCommand, GroupId } from "@weave/contracts";

export function recordGoalDecision(
  groupId: GroupId,
  base: Pick<GoalDecision, "id" | "version">,
  latestVersion: number,
  draft: GoalDecisionInput,
): Extract<GroupCommand, { type: "group.record-decision" }> | null {
  const choice = draft.choice.trim();
  const rationale = draft.rationale.trim();
  if (base.version !== latestVersion || !choice || !rationale) return null;
  const alternative = draft.alternative?.trim();
  const reconsiderWhen = draft.reconsiderWhen?.trim();
  return {
    type: "group.record-decision",
    groupId,
    decisionId: base.id,
    expectedVersion: base.version,
    decision: {
      kind: draft.kind,
      decidedBy: draft.decidedBy,
      choice,
      rationale,
      ...(alternative ? { alternative } : {}),
      ...(reconsiderWhen ? { reconsiderWhen } : {}),
      ...(draft.source ? { source: draft.source } : {}),
    },
  };
}
