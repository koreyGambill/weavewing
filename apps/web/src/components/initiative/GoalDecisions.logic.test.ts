import { GoalDecisionId, GroupId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { recordGoalDecision } from "./GoalDecisions.logic";

const groupId = GroupId.make("00000000-0000-4000-8000-000000000001");
const id = GoalDecisionId.make("00000000-0000-4000-8000-000000000002");
const decision = {
  kind: "design",
  decidedBy: "user",
  choice: "  Keep decisions on the goal ",
  rationale: " Keep the reasoning next to the outcome. ",
  alternative: " ",
  reconsiderWhen: " When people need cross-goal search ",
} as const;

describe("recordGoalDecision", () => {
  it("keeps the version the draft was based on and refuses to send it against a newer record", () => {
    expect(recordGoalDecision(groupId, { id, version: 2 }, 3, decision)).toBeNull();
    expect(recordGoalDecision(groupId, { id, version: 2 }, 2, decision)).toEqual({
      type: "group.record-decision",
      groupId,
      decisionId: id,
      expectedVersion: 2,
      decision: {
        kind: "design",
        decidedBy: "user",
        choice: "Keep decisions on the goal",
        rationale: "Keep the reasoning next to the outcome.",
        reconsiderWhen: "When people need cross-goal search",
      },
    });
  });

  it("creates at version zero and requires a choice and reason", () => {
    expect(recordGoalDecision(groupId, { id, version: 0 }, 0, decision)?.expectedVersion).toBe(0);
    expect(
      recordGoalDecision(groupId, { id, version: 0 }, 0, { ...decision, rationale: " " }),
    ).toBeNull();
  });
});
