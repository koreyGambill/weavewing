import { EnvironmentId, NodeId, ProjectId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { hasOpenDelegateBelow, openDelegateInProject } from "./delegateSettlement.logic";

const here = EnvironmentId.make("here");
const there = EnvironmentId.make("there");
const project = ProjectId.make("project");

function delegate(id: string, parent: string, overrides: Record<string, unknown> = {}) {
  return {
    environmentId: here,
    id: ThreadId.make(id),
    projectId: project,
    lineage: {
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent" as const,
      rootThreadId: ThreadId.make("lead"),
    },
    forkedFrom: { type: "node" as const, nodeId: NodeId.make("node") },
    settledOverride: null,
    pinnedAt: null,
    archivedAt: null,
    ...overrides,
  } as Parameters<typeof hasOpenDelegateBelow>[0][number];
}

const lead = { environmentId: here, threadId: ThreadId.make("lead") };

describe("hasOpenDelegateBelow", () => {
  it("finds an open delegate below a settled one", () => {
    expect(
      hasOpenDelegateBelow(
        [
          delegate("child", "lead", { settledOverride: "settled" }),
          delegate("grandchild", "child"),
        ],
        lead,
      ),
    ).toBe(true);
  });

  it.each([
    ["settled", { settledOverride: "settled" }],
    ["reopened", { settledOverride: "active" }],
    ["pinned", { pinnedAt: "2026-12-09T00:00:00.000Z" }],
    ["archived", { archivedAt: "2026-12-09T00:00:00.000Z" }],
    ["provider-native", { forkedFrom: null }],
    ["in another environment", { environmentId: there }],
  ])("ignores a delegate that is %s", (_label, overrides) => {
    expect(hasOpenDelegateBelow([delegate("child", "lead", overrides)], lead)).toBe(false);
  });

  it("ignores delegates of other threads", () => {
    expect(hasOpenDelegateBelow([delegate("child", "other")], lead)).toBe(false);
  });
});

describe("openDelegateInProject", () => {
  it("names an open delegate in the project", () => {
    expect(
      openDelegateInProject(
        [delegate("settled", "lead", { settledOverride: "settled" }), delegate("open", "lead")],
        { environmentId: here, projectId: project },
      ),
    ).toBe("open");
  });

  it("returns null when the project has no open delegate", () => {
    expect(
      openDelegateInProject([delegate("open", "lead")], {
        environmentId: there,
        projectId: project,
      }),
    ).toBeNull();
  });
});
