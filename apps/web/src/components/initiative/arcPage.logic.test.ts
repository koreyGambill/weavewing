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
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import {
  closeOffer,
  emptyMessage,
  arcGone,
  missingMessage,
  initiativeProjects,
  initiativeThreadRows,
  relatedInitiatives,
  type InitiativeThreadShell,
  type ReadStates,
} from "./arcPage.logic";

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
  homeProject: { environmentId, projectId: home },
};

describe("initiative threads", () => {
  it("puts the most recent first and moves settled and unloaded threads apart", () => {
    const memberships = ["old", "lead", "recent", "settled", "archived", "missing"].map((id) =>
      member(initiativeId, id),
    );
    const { active, settled } = initiativeThreadRows({ memberships }, new Set([initiativeId]), [
      shell("old", 1),
      shell("lead", 2),
      shell("recent", 30),
      shell("settled", 40, { settledOverride: "settled" }),
      shell("archived", 50, { archivedAt: at(50) }),
    ]);
    expect(active.map((row) => row.member.thread.threadId)).toEqual(["recent", "lead", "old"]);
    expect(active[1]).toMatchObject({ activity: at(2) });
    expect(settled.map((row) => row.member.thread.threadId)).toEqual([
      "archived",
      "settled",
      "missing",
    ]);
    expect(settled.at(-1)).toMatchObject({ shell: undefined, activity: null });
  });

  it("lists a thread on several goals once, as working rather than watching", () => {
    const goalId = GroupId.make("00000000-0000-4000-8000-000000000003");
    const watching = { ...member(initiativeId, "both"), relation: "watches" as const };
    const { active } = initiativeThreadRows(
      { memberships: [watching, member(goalId, "both"), member(goalId, "helper")] },
      new Set([initiativeId, goalId]),
      [shell("both", 1), shell("helper", 2)],
    );
    expect(active.map(({ member }) => [member.thread.threadId, member.relation])).toEqual([
      ["helper", "member"],
      ["both", "member"],
    ]);
  });

  it("ignores memberships of other groups", () => {
    const rows = initiativeThreadRows(
      { memberships: [member(siblingId, "lead")] },
      new Set([initiativeId]),
      [shell("lead", 1)],
    );
    expect(rows).toEqual({ active: [], settled: [] });
  });
});

describe("arcs that cannot show", () => {
  const away = EnvironmentId.make("away");
  const computer = (phase: "connected" | "connecting" | "offline" | "reconnecting" | "error") => ({
    environmentId: away,
    label: "Workshop",
    entry: { enabled: true },
    connection: { phase },
  });
  const place = (id: EnvironmentId | null) =>
    ({ environmentId: id, groupId: initiativeId, view: { kind: "list" } }) as const;
  const readable = (result: ReadStates[number]["state"]): ReadStates => [
    { environmentId: away, state: result },
  ];

  it("says an arc's computer is offline, and loads while it is only starting", () => {
    const offline = "Workshop is offline. This arc shows once that computer is back.";
    expect(missingMessage(place(away), [], [computer("offline")], true)).toBe(offline);
    expect(missingMessage(place(away), [], [computer("reconnecting")], true)).toBe(offline);
    expect(missingMessage(place(away), [], [computer("error")], true)).toBe(
      "Workshop can't be reached. This arc shows once that computer is back.",
    );
    expect(missingMessage(place(away), [], [computer("connecting")], true)).toBe("Loading arc…");
    expect(missingMessage(place(null), [], [computer("offline")], true)).toBe("Loading arc…");
  });

  it("does not wait for a computer that was removed or turned off", () => {
    const gone = "This arc is on a computer that is no longer in this app.";
    expect(missingMessage(place(away), [], [], true)).toBe(gone);
    // Until every computer is listed, a missing one may still come.
    expect(missingMessage(place(away), [], [], false)).toBe("Loading arc…");
    const off = { ...computer("offline"), entry: { enabled: false } };
    expect(missingMessage(place(away), [], [off], true)).toBe(
      "Workshop is turned off in this app, so this arc can't be shown.",
    );
  });

  it("takes an arc for gone only once every computer it can be on has answered", () => {
    const answered = readable({
      kind: "readable",
      result: AsyncResult.success({ sequence: 0, groups: [], memberships: [] }),
    });
    const loading = readable({ kind: "readable", result: AsyncResult.initial(true) });
    const other = { ...computer("offline"), environmentId: EnvironmentId.make("other") };
    const gone = (
      id: EnvironmentId | null,
      connected: ReadStates,
      computers: Parameters<typeof arcGone>[2],
      listed = true,
    ) => arcGone(place(id), connected, computers, listed);
    expect(gone(away, answered, [computer("connected"), other])).toBe(true);
    expect(gone(away, loading, [computer("connected")])).toBe(false);
    expect(gone(away, readable({ kind: "denied" }), [computer("connected")])).toBe(false);
    for (const phase of ["connecting", "offline", "reconnecting", "error"] as const)
      expect(gone(away, [], [computer(phase)])).toBe(false);
    // Its computer was removed, once every computer is listed.
    expect(gone(away, [], [other])).toBe(true);
    expect(gone(away, [], [], false)).toBe(false);
    // It may be on the computer that is offline, unless that one is turned off.
    expect(gone(null, answered, [computer("connected"), other])).toBe(false);
    const off = { ...other, entry: { enabled: false } };
    expect(gone(null, answered, [computer("connected"), off])).toBe(true);
    // Turned on again, the computer shows it.
    expect(gone(other.environmentId, answered, [computer("connected"), off])).toBe(false);
  });

  it("waits for every computer in use when a link names none", () => {
    const answered = readable({
      kind: "readable",
      result: AsyncResult.success({ sequence: 0, groups: [], memberships: [] }),
    });
    const other = (phase: Parameters<typeof computer>[0], enabled = true) => ({
      ...computer(phase),
      environmentId: EnvironmentId.make("other"),
      entry: { enabled },
    });
    const says = (second: ReturnType<typeof other>, listed = true) =>
      missingMessage(place(null), answered, [computer("connected"), second], listed);
    expect(says(other("connecting"))).toBe("Loading arc…");
    expect(says(other("offline"))).toBe("Workshop is offline, and this arc may be on it.");
    expect(says(other("offline", false))).toBe("Arc not found.");
    expect(says(other("offline", false), false)).toBe("Loading arc…");
  });

  it("tells a missing right to read from a missing arc", () => {
    const denied = readable({ kind: "denied" });
    expect(missingMessage(place(away), denied, [computer("connected")], true)).toBe(
      "You need read access to view this arc.",
    );
    expect(emptyMessage(denied)).toBe("You need read access to view arcs.");
    const empty = readable({
      kind: "readable",
      result: AsyncResult.success({ sequence: 0, groups: [], memberships: [] }),
    });
    expect(missingMessage(place(away), empty, [computer("connected")], true)).toBe(
      "Arc not found.",
    );
    expect(emptyMessage(empty)).toBe("No arcs yet.");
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

  it("lets the goals decide for an arc without tickets", () => {
    const goals = [{ status: "done" }, { status: "dropped" }] as const;
    expect(closeOffer(null, goals, null)).toBeNull();
    expect(closeOffer([], [...goals, { status: null }], null)).toBeNull();
    const offer = closeOffer([], goals, null)!;
    expect(offer.count).toBe(0);
    expect(closeOffer([], goals, offer.signature)).toBeNull();
    expect(closeOffer([], [...goals, { status: "done" }], offer.signature)).not.toBeNull();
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
