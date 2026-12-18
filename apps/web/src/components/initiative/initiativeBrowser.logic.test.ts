import {
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { initiativeSections } from "./initiativeBrowser.logic";

it("distinguishes idle sessions from missing and offline session state", () => {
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
  const idle = {
    environmentId: workerEnvironmentId,
    id: thread.threadId,
    title: "Helper",
    archivedAt: null,
    updatedAt: at,
    runtime: null,
    waiting: [],
    waitingCounts: { question: 0, task: 0 },
    hasQueuedRun: false,
  };
  const visibleActivity = (shells: readonly (typeof idle)[], live: EnvironmentId[]) =>
    initiativeSections(
      environmentId,
      projection,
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
});
