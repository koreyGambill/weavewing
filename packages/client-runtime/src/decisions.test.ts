import { ProjectId, ThreadId, type Decision, type DecisionScopeOption } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  currentDecision,
  decisionExpiryFromChoice,
  decisionWidenWarning,
  isOverride,
} from "./decisions.ts";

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

describe("currentDecision", () => {
  const decision = (id: string, fields: Partial<Decision> = {}): Decision => ({
    id,
    text: id,
    scope: { kind: "thread" },
    expiry: { kind: "replaced" },
    source: { threadId: ThreadId.make("thread-1") },
    state: "confirmed",
    createdAt: "2026-12-09T12:00:00.000Z",
    updatedAt: "2026-12-09T12:00:00.000Z",
    ...fields,
  });

  it("follows every replacement to the decision in force", () => {
    const first = decision("D-1", { state: "replaced", replacedBy: "D-2" });
    const decisions = [
      first,
      decision("D-2", { state: "replaced", replacedBy: "D-3" }),
      decision("D-3"),
    ];
    expect(currentDecision(first, decisions).id).toBe("D-3");
    expect(currentDecision(decisions[2]!, decisions).id).toBe("D-3");
  });

  it("stops at a replacement it cannot list and at a cycle", () => {
    const first = decision("D-1", { state: "replaced", replacedBy: "D-2" });
    expect(currentDecision(first, [first]).id).toBe("D-1");
    const looped = decision("D-2", { state: "replaced", replacedBy: "D-1" });
    expect(currentDecision(first, [first, looped]).id).toBe("D-2");
  });
});

describe("isOverride", () => {
  it("counts only guidance with an end date as an override", () => {
    expect(isOverride({ expiry: { kind: "date", at: "2026-12-20T00:00:00.000Z" } })).toBe(true);
    expect(isOverride({ expiry: { kind: "replaced" } })).toBe(false);
    expect(isOverride({ until: "2026-12-20T00:00:00.000Z" })).toBe(true);
    expect(isOverride({})).toBe(false);
  });
});
