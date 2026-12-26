import {
  EnvironmentId,
  GoalDecisionId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { filterInitiatives, initiativeSections } from "./initiativeBrowser.logic";

function fixture() {
  const at = "2026-01-01T00:00:00.000Z";
  const environmentId = EnvironmentId.make("local");
  const workerEnvironmentId = EnvironmentId.make("worker");
  const thread = { environmentId: workerEnvironmentId, threadId: ThreadId.make("helper") };
  const initiative: Group = {
    id: GroupId.make("00000000-0000-4000-8000-000000000001"),
    kind: "initiative",
    name: "Improve search",
    parentId: null,
    homeProject: { environmentId, projectId: ProjectId.make("project") },
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: "active",
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  };
  const goal: Group = {
    ...initiative,
    id: GroupId.make("00000000-0000-4000-8000-000000000002"),
    kind: "goal",
    name: "Support keyboard navigation",
    parentId: initiative.id,
  };
  const projection: GroupProjection = {
    sequence: 1,
    groups: [initiative, goal],
    memberships: [
      {
        id: GroupMembershipId.make("00000000-0000-4000-8000-000000000003"),
        groupId: goal.id,
        thread,
        relation: "member",
        order: 0,
        addedBy: { kind: "user" },
        createdAt: at,
        updatedAt: at,
      },
    ],
  };
  const idle = makeThreadFixture({
    environmentId: workerEnvironmentId,
    id: thread.threadId,
    title: "Helper",
  });
  return { idle, environmentId, workerEnvironmentId, projection, at, goal };
}

it("searches visible choices, reasons and offline members but excludes watchers and withdrawn choices", () => {
  const { environmentId, projection, goal, at, idle } = fixture();
  const choice = {
    id: GoalDecisionId.make("00000000-0000-4000-8000-000000000004"),
    kind: "design",
    choice: "Sidebar",
    rationale: "Space",
    alternative: "Overlay",
    reconsiderWhen: "Tablet support",
    recordedAt: at,
    recordedBy: { kind: "user" },
    decidedBy: "user",
    version: 1,
    withdrawn: false,
  } as const;
  const matching = (query: string, hidden = false) => {
    const groups: Group[] = [
      projection.groups[0]!,
      {
        ...goal,
        status: hidden ? "active" : "paused",
        statusReason: "Vacation",
        decisions: [{ ...choice, withdrawn: hidden }],
      },
    ];
    const memberships = projection.memberships.map((link) =>
      hidden ? { ...link, relation: "watches" as const } : link,
    );
    const sections = initiativeSections(
      environmentId,
      { ...projection, groups, memberships },
      [idle],
      { live: new Set([environmentId]), questionsOn: [environmentId] },
      null,
      undefined,
    );
    return filterInitiatives(sections, false, "all", query).length;
  };
  for (const query of ["helper", "sidebar", "space", "overlay", "tablet", "vacation"]) {
    expect(matching(query), query).toBe(1);
    expect(matching(query, true), query).toBe(0);
  }
});

it("distinguishes idle sessions from missing and offline session state", () => {
  const { idle, environmentId, workerEnvironmentId, projection } = fixture();
  const visibleActivity = (
    shells: readonly (typeof idle)[],
    live: EnvironmentId[],
    shown = projection,
  ) =>
    initiativeSections(
      environmentId,
      shown,
      shells,
      {
        live: new Set(live),
        questionsOn: live,
      },
      null,
      undefined,
    )[0]?.activity;

  expect(visibleActivity([idle], [environmentId, workerEnvironmentId])).toBe("Idle");
  expect(visibleActivity([], [environmentId, workerEnvironmentId])).toBe("Activity unconfirmed");
  expect(visibleActivity([idle], [environmentId])).toBe("Activity offline");

  // Its helper is still linked once the goal is done, so nothing may say that no thread is.
  const finished = {
    ...projection,
    groups: projection.groups.map((group) =>
      group.kind === "goal" ? { ...group, status: "done" as const } : group,
    ),
  };
  expect(visibleActivity([idle], [environmentId, workerEnvironmentId], finished)).toBeNull();
  expect(visibleActivity([idle], [], finished)).toBe("Activity offline");
});
