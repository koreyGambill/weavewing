import { ProjectId, type DecisionScopeOption } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { decisionExpiryFromChoice, decisionWidenWarning } from "./decisionCard.logic";

const thread: DecisionScopeOption = { scope: { kind: "thread" }, threadCount: 1 };
const project: DecisionScopeOption = {
  scope: { kind: "project", projectId: ProjectId.make("project"), label: "weavewing" },
  threadCount: 18,
};

describe("decisionWidenWarning", () => {
  it("asks once more only when the scope reaches further, counting the new threads", () => {
    expect(decisionWidenWarning(thread, project)).toBe(
      "17 more threads, and threads created later, will receive this once you confirm it. Widen anyway?",
    );
    expect(decisionWidenWarning(project, thread)).toBeNull();
    expect(decisionWidenWarning(project, project)).toBeNull();
    expect(decisionWidenWarning(project, { scope: { kind: "everywhere" }, threadCount: 5 })).toBe(
      "Other threads, including ones created later, will receive this once you confirm it. Widen anyway?",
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
