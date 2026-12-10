import { GroupId, ProjectId, type DecisionScopeOption } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { decisionExpiryFromChoice, decisionWidenWarning } from "./decisionCard.logic";

const thread: DecisionScopeOption = { scope: { kind: "thread" }, threadCount: 1 };
const group: DecisionScopeOption = {
  scope: {
    kind: "group",
    groupId: GroupId.make("11111111-1111-4111-8111-111111111111"),
    label: "Faster CI runs",
  },
  threadCount: 5,
};
const project: DecisionScopeOption = {
  scope: { kind: "project", projectId: ProjectId.make("project"), label: "weavewing" },
  threadCount: 18,
};

describe("decisionWidenWarning", () => {
  it("asks once more only when the scope reaches further, counting the new threads", () => {
    expect(decisionWidenWarning(group, project)).toBe(
      "13 more threads will receive this once you confirm it. Widen anyway?",
    );
    expect(decisionWidenWarning(thread, group)).toMatch(/^4 more threads/);
    expect(decisionWidenWarning(project, group)).toBeNull();
    expect(decisionWidenWarning(group, group)).toBeNull();
    expect(decisionWidenWarning(group, { scope: { kind: "everywhere" }, threadCount: 5 })).toBe(
      "Other threads will receive this once you confirm it. Widen anyway?",
    );
  });
});

describe("decisionExpiryFromChoice", () => {
  it("counts a preset from now and keeps until replaced open-ended", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z");
    expect(decisionExpiryFromChoice("replaced", now)).toEqual({ kind: "replaced" });
    expect(decisionExpiryFromChoice("week", now)).toEqual({
      kind: "date",
      at: "2026-12-16T12:00:00.000Z",
    });
  });
});
