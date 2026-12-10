import { EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { canHaveDelegates, projectSettleTargets } from "./delegateSettlement.logic";

const here = EnvironmentId.make("here");
const there = EnvironmentId.make("there");
const project = ProjectId.make("project");
const lead = { environmentId: here, id: ThreadId.make("lead"), projectId: project };

describe("canHaveDelegates", () => {
  it("is true for a lead and false for a subagent", () => {
    expect(
      canHaveDelegates({
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: lead.id },
      }),
    ).toBe(true);
    expect(
      canHaveDelegates({
        lineage: {
          parentThreadId: lead.id,
          relationshipToParent: "subagent",
          rootThreadId: lead.id,
        },
      }),
    ).toBe(false);
  });
});

describe("projectSettleTargets", () => {
  it("names each permitted project by any thread in it, with no delegate listed", () => {
    expect(
      projectSettleTargets(
        [
          { environmentId: here, projectId: project },
          { environmentId: there, projectId: project },
        ],
        [lead, { ...lead, environmentId: there, id: ThreadId.make("far") }],
        (environmentId) => environmentId === here,
      ),
    ).toEqual([{ environmentId: here, threadId: lead.id }]);
  });

  it("skips a project with no listed thread", () => {
    expect(
      projectSettleTargets([{ environmentId: there, projectId: project }], [lead], () => true),
    ).toEqual([]);
  });
});
