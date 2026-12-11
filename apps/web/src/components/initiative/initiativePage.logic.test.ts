import {
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  GroupTrackerLinkId,
  ProjectId,
  ThreadId,
  type Group,
  type GroupMembership,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { WaitingToolRow } from "../questions/waitingTool.logic";
import {
  closeOffer,
  initiativeProjects,
  initiativeQuestions,
  initiativeThreadRows,
  relatedInitiatives,
  type InitiativeThreadShell,
} from "./initiativePage.logic";

const environmentId = EnvironmentId.make("env");
const home = ProjectId.make("home");
const other = ProjectId.make("other");
const initiativeId = GroupId.make("00000000-0000-4000-8000-000000000001");
const siblingId = GroupId.make("00000000-0000-4000-8000-000000000002");
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 9, 0, minutes)).toISOString();

const shell = (
  id: string,
  minutes: number,
  extra: Partial<InitiativeThreadShell> = {},
): InitiativeThreadShell => ({
  environmentId,
  id: ThreadId.make(id),
  projectId: home,
  title: id,
  archivedAt: null,
  settledOverride: null,
  latestUserMessageAt: at(minutes),
  latestRun: null,
  updatedAt: at(0),
  ...extra,
});

let order = 0;
const member = (groupId: GroupId, threadId: string): GroupMembership => ({
  id: GroupMembershipId.make(`00000000-0000-4000-8000-${String(++order).padStart(12, "0")}`),
  groupId,
  thread: { environmentId, threadId: ThreadId.make(threadId) },
  relation: "member",
  order,
  addedBy: { kind: "user" },
  createdAt: at(0),
  updatedAt: at(0),
});

const initiative = {
  id: initiativeId,
  leadThread: { environmentId, threadId: ThreadId.make("lead") },
  homeProject: { environmentId, projectId: home },
};

describe("initiative threads", () => {
  it("puts the lead first, then the most recent, and moves settled and unloaded threads apart", () => {
    const memberships = ["old", "lead", "recent", "settled", "archived", "missing"].map((id) =>
      member(initiativeId, id),
    );
    const { active, settled } = initiativeThreadRows({ memberships }, initiative, [
      shell("old", 1),
      shell("lead", 2),
      shell("recent", 30),
      shell("settled", 40, { settledOverride: "settled" }),
      shell("archived", 50, { archivedAt: at(50) }),
    ]);
    expect(active.map((row) => row.member.thread.threadId)).toEqual(["lead", "recent", "old"]);
    expect(active[0]).toMatchObject({ lead: true, activity: at(2) });
    expect(settled.map((row) => row.member.thread.threadId)).toEqual([
      "archived",
      "settled",
      "missing",
    ]);
    expect(settled.at(-1)).toMatchObject({ shell: undefined, activity: null });
  });

  it("ignores memberships of other groups", () => {
    const rows = initiativeThreadRows({ memberships: [member(siblingId, "lead")] }, initiative, [
      shell("lead", 1),
    ]);
    expect(rows).toEqual({ active: [], settled: [] });
  });
});

describe("initiative questions", () => {
  const question = (threadId: string): WaitingToolRow => ({
    key: threadId,
    tab: "questions",
    thread: { environmentId, threadId: ThreadId.make(threadId) },
    threadKey: `${environmentId}:${threadId}`,
    threadTitle: threadId,
    projectId: home,
    ref: "Q1",
    itemKey: "q",
    title: `Question from ${threadId}`,
    since: null,
    blocksThread: false,
  });

  it("keeps only questions from the initiative's threads and its lead", () => {
    const rows = initiativeQuestions(
      [question("helper"), question("stranger"), question("lead")],
      { memberships: [member(initiativeId, "helper")] },
      initiative,
    );
    expect(rows.map((row) => row.thread.threadId)).toEqual(["helper", "lead"]);
  });
});

describe("initiative projects", () => {
  it("lists the home project first and each other project once", () => {
    expect(
      initiativeProjects(initiative, [
        shell("a", 1, { projectId: other }),
        undefined,
        shell("b", 1),
        shell("c", 1, { projectId: other }),
      ]),
    ).toEqual([
      { environmentId, projectId: home },
      { environmentId, projectId: other },
    ]);
  });
});

describe("related initiatives", () => {
  it("lists other initiatives that share threads, most shared first, and skips plain groups", () => {
    const group = (id: string, name: string, kind: Group["kind"]): Group => ({
      id: GroupId.make(id),
      name,
      kind,
      parentId: null,
      order: 0,
      homeProject: initiative.homeProject,
      notes: "",
      notesEditedAt: null,
      status: kind === "initiative" ? "active" : null,
      statusChangedAt: null,
      leadThread: null,
      briefRef: null,
      trackerLinks: [],
      createdAt: at(0),
      updatedAt: at(0),
    });
    const one = "00000000-0000-4000-8000-00000000000a";
    const two = "00000000-0000-4000-8000-00000000000b";
    const plain = "00000000-0000-4000-8000-00000000000c";
    const related = relatedInitiatives(
      {
        groups: [
          group(initiativeId, "Self", "initiative"),
          group(one, "One shared", "initiative"),
          group(two, "Two shared", "initiative"),
          group(plain, "Plain group", "group"),
        ],
        memberships: [
          member(initiativeId, "a"),
          member(initiativeId, "b"),
          member(GroupId.make(one), "a"),
          member(GroupId.make(two), "a"),
          member(GroupId.make(two), "b"),
          member(GroupId.make(plain), "a"),
        ],
      },
      initiative,
    );
    expect(related.map(({ group, shared }) => [group.name, shared])).toEqual([
      ["Two shared", 2],
      ["One shared", 1],
    ]);
  });
});

describe("close offer", () => {
  const first = GroupTrackerLinkId.make("00000000-0000-4000-8000-00000000000a");
  const second = GroupTrackerLinkId.make("00000000-0000-4000-8000-00000000000b");

  it("offers to close only when every linked ticket is known done", () => {
    expect(closeOffer(null, [], null)).toBeNull();
    expect(closeOffer([], [], null)).toBeNull();
    expect(
      closeOffer(
        [
          { linkId: first, done: true },
          { linkId: second, done: false },
        ],
        [],
        null,
      ),
    ).toBeNull();
    expect(
      closeOffer(
        [
          { linkId: first, done: true },
          { linkId: second, done: null },
        ],
        [],
        null,
      ),
    ).toBeNull();
    expect(
      closeOffer(
        [
          { linkId: second, done: true },
          { linkId: first, done: true },
        ],
        [],
        null,
      ),
    ).toEqual({ count: 2, signature: `${first},${second}` });
  });

  it("waits until every goal is done or dropped", () => {
    const done = [{ linkId: first, done: true }];
    expect(closeOffer(done, [{ status: "done" }, { status: null }], null)).toBeNull();
    expect(closeOffer(done, [{ status: "done" }, { status: "dropped" }], null)?.count).toBe(1);
  });

  it("stays dismissed until the linked tickets change", () => {
    const done = [{ linkId: first, done: true }];
    const offer = closeOffer(done, [], null)!;
    expect(closeOffer(done, [], offer.signature)).toBeNull();
    expect(closeOffer([...done, { linkId: second, done: true }], [], offer.signature)?.count).toBe(
      2,
    );
  });
});
