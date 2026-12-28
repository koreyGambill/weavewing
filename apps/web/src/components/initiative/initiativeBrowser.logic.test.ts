import {
  EnvironmentId,
  GoalCheckId,
  GoalDecisionId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
  type ThreadPullRequestLink,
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
    return filterInitiatives(sections, false, "all", query, () => ({ lines: [], own: [] })).length;
  };
  for (const query of ["helper", "sidebar", "space", "overlay", "tablet", "vacation"]) {
    expect(matching(query), query).toBe(1);
    expect(matching(query, true), query).toBe(0);
  }
});

it("names what a search found when the goal's row does not show it, the strongest reason first", () => {
  const { environmentId, projection, goal, at, idle } = fixture();
  const check = {
    id: GoalCheckId.make("00000000-0000-4000-8000-000000000005"),
    title: "Phone tests",
    kind: "test",
    status: "passed",
    summary: `Every screen opens. ${"The run took a while. ".repeat(4)}Dialog 812 closes too.`,
    revision: "4be1c9d",
    recordedAt: at,
    recordedBy: { kind: "user" },
    version: 1,
    withdrawn: false,
  } as const;
  const pullRequest: ThreadPullRequestLink = {
    host: "github.com",
    repository: "acme/shop",
    number: 812,
    url: "https://github.com/acme/shop/pull/812",
    source: "manual",
    linkedAt: at,
    snapshot: {
      state: "merged",
      title: "Round prices once",
      headBranch: "prices",
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: at,
    },
    stack: null,
  };
  const sections = initiativeSections(
    environmentId,
    {
      ...projection,
      groups: [
        projection.groups[0]!,
        { ...goal, notes: "Waits for   the\nkeyboard team", checks: [check] },
      ],
    },
    [{ ...idle, pullRequests: [pullRequest] }],
    { live: new Set([environmentId]), questionsOn: [environmentId] },
    null,
    undefined,
  );
  const reason = (query: string) => {
    const [found] = filterInitiatives(sections, false, "all", query, () => ({
      lines: [],
      own: [],
    }));
    return found && (found.reasons.get(goal.id)?.line ?? null);
  };
  expect(reason("nowhere")).toBeUndefined();
  // Seen in the row itself, also when something else holds the word too.
  expect(reason("keyboard")).toBeNull();
  expect(reason("improve search")).toBeNull();
  for (const query of ["#812", "acme/shop#812", "pull/812", "round prices", "812"])
    expect(reason(query), query).toBe("Pull request #812: Round prices once");
  expect(reason("phone")).toBe("Check: Phone tests");
  expect(reason("4be1c")).toBe("Check: Phone tests, revision 4be1c9d");
  expect(reason("dialog 812")).toBe("Check: Phone tests, …a while. Dialog 812 closes too.");
  expect(reason("waits for the")).toBe("Note: Waits for the keyboard team");
  expect(reason("helper")).toBe("Thread: Helper");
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
