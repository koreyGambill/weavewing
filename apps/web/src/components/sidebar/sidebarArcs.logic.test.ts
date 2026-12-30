import {
  EnvironmentId,
  type GroupCommand,
  type GroupId,
  type GroupProjection,
  ProjectId,
  ThreadId,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  layoutSidebarArcs,
  planSidebarFiling,
  projectionsAfter,
  sidebarRowPlaces,
  moveSidebarEntries,
  placeShownEntries,
  resolveSidebarEntryDrop,
  type SidebarDropBlock,
  folderMarkNeeded,
  orderArcSymbols,
  sidebarArcDetails,
  sidebarArcSummary,
  sidebarFolderStatus,
  type SidebarArcThread,
  nextNeedingKey,
  replyFollowsQuestions,
  sidebarNeedKinds,
  sidebarThreadNeed,
} from "./sidebarArcs.logic";

const environmentId = EnvironmentId.make("env");
const at = (hour: number) => `2026-12-22T${String(hour).padStart(2, "0")}:00:00.000Z`;

function thread(id: string, created: number, extra: Partial<SidebarArcThread> = {}) {
  return {
    id: ThreadId.make(id),
    environmentId,
    projectId: ProjectId.make("project"),
    createdAt: at(created),
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    latestRun: null,
    latestUserAuthoredMessageAt: null,
    ...extra,
  } as SidebarArcThread;
}

function startedBy(parent: string): Partial<SidebarArcThread> {
  return {
    lineage: {
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make(parent),
    },
  } as Partial<SidebarArcThread>;
}

interface ArcInput {
  readonly id: string;
  readonly kind?: "group" | "initiative" | "goal";
  readonly lead?: string;
  readonly members?: readonly string[];
  readonly parentId?: string;
  readonly status?: string;
  readonly created?: number;
}

function projection(groups: readonly ArcInput[]) {
  return {
    sequence: 1,
    groups: groups.map((group, order) => ({
      id: group.id,
      name: group.id,
      kind: group.kind ?? "initiative",
      parentId: group.parentId ?? null,
      status: group.status ?? "active",
      leadThread: group.lead ? { environmentId, threadId: group.lead } : null,
      order,
      createdAt: at(group.created ?? order),
      homeProject: { environmentId },
    })),
    memberships: groups.flatMap((group) =>
      (group.members ?? []).map((threadId, order) => ({
        groupId: group.id,
        thread: { environmentId, threadId },
        relation: "member",
        order,
      })),
    ),
  } as unknown as GroupProjection;
}

function layout(
  groups: readonly ArcInput[],
  threads: readonly SidebarArcThread[],
  options: {
    order?: "recency" | "fixed";
    newThreads?: "top" | "bottom";
    manualOrder?: readonly string[];
    entryOrder?: readonly string[];
    heldOrder?: readonly string[];
    chosenArcs?: Readonly<Record<string, string>>;
    runStartsMove?: boolean;
    listedElsewhere?: readonly SidebarArcThread[];
    byArc?: boolean;
    projections?: Parameters<typeof layoutSidebarArcs>[0]["projections"];
    folders?: "hidden" | "with-threads" | "all";
  } = {},
) {
  const result = layoutSidebarArcs({
    projections: options.projections ?? [projection(groups)],
    threads,
    listedElsewhere: options.listedElsewhere ?? [],
    order: options.order ?? "fixed",
    newThreads: options.newThreads ?? "bottom",
    manualOrder: options.manualOrder ?? [],
    placesThreads: true,
    entryOrder: options.entryOrder ?? options.manualOrder ?? [],
    heldOrder: options.heldOrder ?? null,
    chosenArcs: options.chosenArcs ?? {},
    runStartsMove: options.runStartsMove ?? false,
    byArc: options.byArc ?? true,
    folders: options.folders ?? "with-threads",
  });
  const ids = (list: readonly SidebarArcThread[]) => list.map(({ id }) => id as string);
  return {
    result,
    loose: ids(result.loose),
    entries: result.entries.map((entry) =>
      entry.kind === "arc"
        ? [entry.id, ids(entry.threads)]
        : entry.kind === "thread"
          ? entry.thread.id
          : [
              entry.id,
              entry.entries.map((inner) =>
                inner.kind === "thread" ? inner.thread.id : [inner.id, ids(inner.threads)],
              ),
              ids(entry.threads),
            ],
    ),
  };
}

describe("which arc a thread appears under", () => {
  it("lists members in their own order, and the rest loose", () => {
    const { entries, loose } = layout(
      [{ id: "arc", lead: "lead", members: ["b", "a"] }],
      [thread("a", 1), thread("b", 2), thread("lead", 3), thread("other", 4)],
    );
    expect(entries).toEqual([["arc", ["b", "a", "lead"]]]);
    expect(loose).toEqual(["other"]);
  });

  it("lists an arc that has no lead", () => {
    const { result } = layout([{ id: "arc", members: ["a"] }], [thread("a", 1)]);
    expect(result.entries[0]).toMatchObject({ id: "arc", elsewhere: [] });
  });

  it("shows a thread once, and keeps a heading for its other arcs", () => {
    const { entries, result } = layout(
      [
        { id: "first", lead: "lead", members: ["helper"] },
        { id: "second", lead: "lead", members: ["helper"] },
      ],
      [thread("lead", 1), thread("helper", 2, startedBy("lead"))],
    );
    expect(entries).toEqual([
      ["first", ["helper", "lead"]],
      ["second", []],
    ]);
    expect(result.entries[1]).toMatchObject({ elsewhere: [{ id: "helper" }, { id: "lead" }] });
  });

  it("prefers an arc the thread leads, then the arc of the thread that started it", () => {
    const { entries } = layout(
      [
        { id: "shared", members: ["lead", "helper"] },
        { id: "led", lead: "lead", members: ["helper"] },
      ],
      [thread("lead", 1), thread("helper", 2, startedBy("lead"))],
    );
    expect(entries).toEqual([
      ["shared", []],
      ["led", ["helper", "lead"]],
    ]);
  });

  it("follows the user's choice, and ignores one for an arc the thread has left", () => {
    const groups = [
      { id: "led", lead: "lead", members: ["helper"] },
      { id: "chosen", members: ["lead", "helper"] },
    ];
    const threads = [thread("lead", 1), thread("helper", 2, startedBy("lead"))];
    const under = (arc: string) => layout(groups, threads, { chosenArcs: { "env:lead": arc } });
    // The thread it started follows it, as it does by default.
    expect(under("chosen").entries).toEqual([
      ["led", []],
      ["chosen", ["lead", "helper"]],
    ]);
    expect(under("gone").entries).toEqual([
      ["led", ["helper", "lead"]],
      ["chosen", []],
    ]);
  });

  it("keeps the heading of an arc whose lead is pinned", () => {
    const { result, entries } = layout(
      [{ id: "arc", lead: "lead", members: ["a"] }],
      [thread("a", 1)],
      {
        listedElsewhere: [thread("lead", 2)],
      },
    );
    expect(entries).toEqual([["arc", ["a"]]]);
    expect(result.entries[0]).toMatchObject({ elsewhere: [{ id: "lead" }] });
  });

  it("leaves out finished arcs and survives threads that started each other", () => {
    const { entries, loose } = layout(
      [
        { id: "done", status: "done", members: ["a"] },
        { id: "open", members: ["b", "c"] },
      ],
      [thread("a", 1), thread("b", 2, startedBy("c")), thread("c", 3, startedBy("b"))],
    );
    expect(entries).toEqual([["open", ["b", "c"]]]);
    expect(loose).toEqual(["a"]);
  });

  it("puts arcs and threads under the plain group that holds them", () => {
    const { entries, loose } = layout(
      [
        { id: "area", kind: "group", members: ["note"] },
        { id: "arc", parentId: "area", members: ["a"] },
      ],
      [thread("a", 1), thread("note", 2)],
    );
    expect(entries).toEqual([["area", [["arc", ["a"]]], ["note"]]]);
    expect(loose).toEqual([]);
  });
});

describe("which folder a thread is in", () => {
  const groups = [
    { id: "work", kind: "group" as const, members: ["note", "both"] },
    { id: "inner", kind: "group" as const, parentId: "work", members: ["deep"] },
    { id: "empty", kind: "group" as const },
    { id: "arc", parentId: "work", members: ["a"] },
    { id: "outside", members: ["both", "b"] },
  ];
  const threads = ["note", "both", "deep", "a", "b", "loose"].map((id, index) =>
    thread(id, index + 1),
  );
  const shown = (options: Parameters<typeof layout>[2]) => {
    const { entries, loose } = layout(groups, threads, options);
    return { entries, loose, all: JSON.stringify([entries, loose]) };
  };

  it("puts a thread in its own folder, or else the folder of its arc", () => {
    expect(shown({ byArc: false }).entries).toEqual([
      ["work", [["inner", ["deep"]]], ["note", "both", "a"]],
    ]);
    expect(shown({ byArc: false }).loose).toEqual(["b", "loose"]);
  });

  it("keeps each thread in that folder when the list groups by arc", () => {
    expect(shown({}).entries).toEqual([
      [
        "work",
        [
          ["inner", ["deep"]],
          ["arc", ["a"]],
        ],
        ["note", "both"],
      ],
      ["outside", ["b"]],
    ]);
  });

  it.each([true, false])(
    "lists every thread once, folders shown or hidden (by arc: %s)",
    (byArc) => {
      for (const folders of ["hidden", "with-threads"] as const) {
        const { all } = shown({ byArc, folders });
        for (const { id } of threads) expect(all.split(`"${id}"`)).toHaveLength(2);
      }
    },
  );

  it("shows a folder with nothing in it only when asked", () => {
    expect(shown({ folders: "all" }).entries).toContainEqual(["empty", [], []]);
    expect(shown({}).all).not.toContain("empty");
  });
});

describe("moving a thread to another folder", () => {
  const groups = [
    { id: "from", kind: "group" as const },
    { id: "to", kind: "group" as const, members: ["parent"] },
    { id: "elsewhere", kind: "group" as const, members: ["filed"] },
    { id: "chosen", parentId: "from", members: ["parent", "other"] },
  ];
  const fork = (id: string) =>
    thread(id, 5, {
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "fork",
        rootThreadId: ThreadId.make("parent"),
      },
    } as Partial<SidebarArcThread>);
  const threads = [thread("parent", 1), thread("other", 2), fork("fork"), fork("filed")];

  it("wins over an arc the user chose in the old folder", () => {
    const chosenArcs = { [`${environmentId}:parent`]: "chosen" };
    const { entries } = layout(groups, threads, { chosenArcs });
    expect(entries).toContainEqual(["to", [], ["parent", "fork"]]);
    expect(entries).toContainEqual(["from", [["chosen", ["other"]]], []]);
  });

  it("takes its forks along, except one filed on its own", () => {
    const { entries, loose } = layout(groups, threads);
    expect(entries).toContainEqual(["to", [], ["parent", "fork"]]);
    expect(entries).toContainEqual(["elsewhere", [], ["filed"]]);
    expect(loose).toEqual([]);
  });
});

describe("where a dragged thread's row lands", () => {
  const arranged: ArcInput[] = [
    { id: "a", kind: "group" },
    { id: "b", kind: "group", members: ["filed"] },
    { id: "in-a", parentId: "a", members: ["filed", "held"] },
    { id: "loose-arc", members: ["parent", "fork"] },
  ];
  const fork = thread("fork", 5, {
    lineage: {
      parentThreadId: ThreadId.make("parent"),
      relationshipToParent: "fork",
      rootThreadId: ThreadId.make("parent"),
    },
  } as Partial<SidebarArcThread>);
  const threads = [thread("filed", 1), thread("held", 2), thread("parent", 3), fork];
  const key = (id: string) => `${environmentId}:${id}`;
  const folderIds = ["a", "b", "c"];
  const plan = (ids: readonly string[], toId: string | null, groups = arranged) => {
    const projections = [projection(groups)];
    const result = planSidebarFiling({
      keys: ids.map(key),
      toId,
      threads,
      file: (keys, to) => ({
        environmentId,
        commands: keys.flatMap((candidate) => {
          const threadId = ThreadId.make(candidate.slice(key("").length));
          return folderIds.flatMap((id) => {
            const isIn = groups.some(
              (group) => group.id === id && group.members?.includes(threadId),
            );
            const groupId = id as GroupId;
            if (isIn === (id === to)) return [];
            return [{ type: isIn ? "membership.remove" : "membership.add", groupId, threadId }];
          });
        }) as GroupCommand[],
      }),
      placesAfter: (change) =>
        sidebarRowPlaces(
          layout(groups, threads, {
            projections: change === null ? projections : projectionsAfter(projections, change),
          }).result,
        ),
    });
    const moves = result?.change?.commands.map((command) =>
      "threadId" in command
        ? `${command.type} ${command.groupId} ${command.threadId}`
        : command.type,
    );
    return result && { moves: moves ?? null, folderId: result.folderId };
  };

  it("is the folder of its arc once it is out of its own", () => {
    expect(plan(["filed"], null)).toEqual({
      moves: ["membership.remove b filed"],
      folderId: "a",
    });
  });

  it("is where it was when only its arc puts it in the folder", () => {
    expect(plan(["held"], null)).toEqual({ moves: null, folderId: "a" });
  });

  it("takes along a fork that the arc would keep", () => {
    expect(plan(["parent"], "a")).toEqual({
      moves: ["membership.add a parent", "membership.add a fork"],
      folderId: "a",
    });
  });

  it("is nowhere when a fork's own arc would take it to another folder", () => {
    const parted = [
      { id: "a", kind: "group" as const },
      { id: "b", kind: "group" as const, members: ["parent", "fork"] },
      { id: "c", kind: "group" as const },
      { id: "in-a", parentId: "a", members: ["parent"] },
      { id: "in-c", parentId: "c", members: ["fork"] },
    ];
    expect(plan(["parent"], null, parted)).toBeNull();
  });

  it("is nowhere for threads that would part", () => {
    expect(plan(["filed", "parent"], null)).toBeNull();
  });
});

describe("threads placed among the arcs", () => {
  const groups = [
    { id: "folder", kind: "group" as const, members: ["in", "in2"] },
    { id: "arc", members: ["a"] },
    { id: "inner", parentId: "folder", members: ["b"] },
  ];
  const threads = ["in", "in2", "a", "b", "x", "y"].map((id, index) => thread(id, index + 1));
  const key = (id: string) => `${environmentId}:${id}`;

  it("lists them where the user put them, and the rest below", () => {
    const entryOrder = [key("x"), "folder", key("in"), "inner", "arc"];
    const { entries, loose } = layout(groups, threads, { entryOrder });
    expect(entries).toEqual(["x", ["folder", ["in", ["inner", ["b"]]], ["in2"]], ["arc", ["a"]]]);
    expect(loose).toEqual(["y"]);
  });

  it("keeps a thread's forks with it", () => {
    const fork = thread("fork", 7, {
      lineage: {
        parentThreadId: ThreadId.make("x"),
        relationshipToParent: "fork",
        rootThreadId: ThreadId.make("x"),
      },
    } as Partial<SidebarArcThread>);
    const { loose, result } = layout(groups, [...threads, fork], { entryOrder: [key("x")] });
    expect(loose).toEqual(["y"]);
    expect(result.entries[0]).toMatchObject({ thread: { id: "x" }, forks: [{ id: "fork" }] });
  });

  it("keeps them below in Recency, which has no hand order", () => {
    const { loose } = layout(groups, threads, { order: "recency", entryOrder: [key("x")] });
    expect(loose).toEqual(["y", "x"]);
  });
});

describe("where a drag lands", () => {
  const block = (
    id: string,
    kind: SidebarDropBlock["kind"],
    folderId: string | null,
    top: number,
    bottom: number,
    more: Partial<SidebarDropBlock> = {},
  ): SidebarDropBlock => ({
    id,
    kind,
    folderId,
    top,
    headingBottom: top + 20,
    bottom,
    entriesBottom: bottom,
    collapsed: false,
    ...more,
  });
  // A folder with two arcs and then its threads, an arc, and a closed folder.
  const blocks = [
    block("open", "area", null, 0, 200, { entriesBottom: 140 }),
    block("one", "arc", "open", 20, 80),
    block("two", "arc", "open", 80, 140),
    block("alone", "arc", null, 200, 260),
    block("shut", "area", null, 260, 280, { collapsed: true }),
    block("hidden", "arc", "shut", 280, 280),
  ];
  const land = (id: string, y: number, kind: SidebarDropBlock["kind"] = "arc") => {
    const drop = resolveSidebarEntryDrop(blocks, { id, kind }, y);
    return drop && [drop.folderId, drop.beside?.id, drop.beside?.side, drop.top];
  };

  it.each([
    { from: "alone", y: 2, lands: [null, "open", "before", 0] },
    { from: "alone", y: 15, lands: ["open", "one", "before", 20] },
    { from: "alone", y: 60, lands: ["open", "one", "after", 80] },
    { from: "alone", y: 170, lands: ["open", "two", "after", 140] },
    { from: "alone", y: 270, lands: ["shut", "hidden", "after", 280] },
    { from: "two", y: 250, lands: [null, "alone", "after", 260] },
    { from: "two", y: 900, lands: [null, "shut", "after", 280] },
  ])("puts $from at $y where the line shows it", ({ from, y, lands }) => {
    expect(land(from, y)).toEqual(lands);
  });

  it("does nothing where the entry already is", () => {
    expect(land("one", 60)).toBeNull();
    expect(land("two", 60)).toBeNull();
    expect(land("two", 170)).toBeNull();
    expect(land("hidden", 270)).toBeNull();
  });

  it("puts a folder that holds none into another, and beside the ones in it", () => {
    const nested = [
      ...blocks.slice(0, 3),
      block("inner", "area", "open", 140, 180),
      ...blocks.slice(3),
    ].map((item) => (item.id === "open" ? { ...item, entriesBottom: 180 } : item));
    const landing = (id: string, y: number) => {
      const drop = resolveSidebarEntryDrop(nested, { id, kind: "area", nests: true }, y);
      return drop && [drop.folderId, drop.beside?.id, drop.beside?.side];
    };
    expect(landing("shut", 15)).toEqual(["open", "one", "before"]);
    expect(landing("shut", 145)).toEqual(["open", "inner", "before"]);
    expect(landing("shut", 175)).toEqual(["open", "inner", "after"]);
    expect(landing("inner", 250)).toEqual([null, "alone", "after"]);
    expect(landing("open", 60)).toBeNull();
  });

  it("never puts a folder that holds one inside another", () => {
    expect(land("shut", 60, "area")).toEqual([null, "open", "before", 0]);
    expect(land("shut", 150, "area")).toEqual([null, "open", "after", 200]);
  });
});

describe("the order of arcs and loose threads", () => {
  const groups = [
    { id: "old", members: ["a"], created: 1 },
    { id: "new", members: ["b"], created: 5 },
  ];
  const order = (options: Parameters<typeof layout>[2], a: Partial<SidebarArcThread> = {}) =>
    layout(groups, [thread("a", 1, a), thread("b", 5)], options).entries.map((entry) => entry[0]);

  it("puts what has no place yet at the end the user chose", () => {
    expect(order({ newThreads: "bottom" })).toEqual(["old", "new"]);
    expect(order({ newThreads: "top" })).toEqual(["new", "old"]);
  });

  it("follows the hand order, with arcs not placed yet last", () => {
    expect(order({ manualOrder: ["new"] })).toEqual(["new", "old"]);
    expect(order({ manualOrder: ["new"], newThreads: "top" })).toEqual(["old", "new"]);
  });

  it.each([
    { moved: "c", beside: "a", side: "before", order: ["c", "a", "b"] },
    { moved: "a", beside: "b", side: "after", order: ["b", "a", "c"] },
    // Threads above the place join the hand order; the ones below it stay out.
    { moved: "a", beside: "x", side: "before", order: ["b", "c", "a"] },
    { moved: "a", beside: "y", side: "before", order: ["b", "c", "x", "a"] },
    { moved: "c", beside: "z", side: "after", order: ["a", "b", "x", "y", "z", "c"] },
  ] as const)("moves $moved $side $beside", ({ moved, beside, side, order }) => {
    const entries = ["a", "b", "c"];
    const level = { entries, below: ["x", "y", "z"] };
    expect(moveSidebarEntries(entries, [moved], { id: beside, side }, level)).toEqual(order);
  });

  it("gives shown entries a place without moving those a filter hides", () => {
    expect(placeShownEntries(["a", "hidden", "b"], ["b", "new"])).toEqual([
      "a",
      "hidden",
      "b",
      "new",
    ]);
    expect(placeShownEntries(["a", "b"], ["new", "a", "b"])).toEqual(["new", "a", "b"]);
    expect(placeShownEntries([], ["x", "y"])).toEqual(["x", "y"]);
  });

  it("raises an arc when the user writes, a run ends or a question opens", () => {
    const recency = { order: "recency" } as const;
    expect(order(recency)).toEqual(["new", "old"]);
    for (const event of [
      { latestUserAuthoredMessageAt: at(9) },
      { latestRun: { completedAt: at(9) } },
      {
        waiting: [
          { kind: "question", ref: "Q1", key: "q", title: "?", state: "open", since: at(9) },
        ],
      },
    ]) {
      expect(order(recency, event as Partial<SidebarArcThread>)).toEqual(["old", "new"]);
    }
  });

  it("does not move an arc for an agent's own steps", () => {
    const running = { latestRun: { requestedAt: at(9), startedAt: at(9), completedAt: null } };
    expect(order({ order: "recency" }, running as unknown as Partial<SidebarArcThread>)).toEqual([
      "new",
      "old",
    ]);
  });

  it("counts a run starting where the list asks for it", () => {
    const started = { latestRun: { requestedAt: at(9), startedAt: at(9), completedAt: null } };
    expect(
      order(
        { order: "recency", runStartsMove: true },
        started as unknown as Partial<SidebarArcThread>,
      ),
    ).toEqual(["old", "new"]);
  });

  it("holds the order on screen while the pointer is over the list", () => {
    const wrote = { latestUserAuthoredMessageAt: at(9) };
    expect(order({ order: "recency", heldOrder: ["new", "old"] }, wrote)).toEqual(["new", "old"]);
  });
});

describe("what an arc's heading says", () => {
  const none = {
    needsYou: 0,
    blocked: 0,
    working: 0,
    finished: 0,
    goals: { done: 0, total: 0 },
    paused: false,
    stopped: null,
  };

  it("puts what needs the user first and says nothing when there is nothing to say", () => {
    expect(sidebarArcSummary(none)).toEqual([]);
    expect(
      sidebarArcSummary({
        ...none,
        needsYou: 1,
        blocked: 1,
        working: 2,
        finished: 3,
        goals: { done: 3, total: 7 },
      }).map(({ text }) => text),
    ).toEqual(["1 needs you", "1 blocked", "2 working", "3 new replies", "3 of 7 goals done"]);
  });

  it("orders symbols by what to look at first, and marks a closed folder with that", () => {
    const symbols = [
      { thread: "lead", state: null, running: false },
      { thread: "halted", state: "paused", running: false },
      { thread: "busy", state: "working", running: true },
      { thread: "stuck", state: "blocked", running: true },
      { thread: "asks", state: "needs you", running: false },
      { thread: "ended", state: "new reply", running: false },
    ] as const;
    const ordered = orderArcSymbols(symbols);
    expect(ordered.map(({ thread }) => thread)).toEqual([
      "asks",
      "stuck",
      "busy",
      "ended",
      "halted",
      "lead",
    ]);
    expect(sidebarFolderStatus(symbols)).toBe("needs you");
    expect(sidebarFolderStatus(ordered.slice(1))).toBe("blocked");
    expect(sidebarFolderStatus(ordered.slice(4))).toBeNull();
  });

  it("marks a closed folder itself where a narrow list hides its only blocked symbol", () => {
    const behind = (count: number) => [
      ...Array.from({ length: count }, () => ({ state: "needs you" as const })),
      { state: "blocked" as const },
    ];
    expect(folderMarkNeeded(behind(2), "blocked")).toBeNull();
    expect(folderMarkNeeded(behind(3), "blocked")).toBe("narrow");
    expect(folderMarkNeeded(behind(5), "blocked")).toBe("narrow");
    expect(folderMarkNeeded(behind(6), "blocked")).toBe("always");
    expect(folderMarkNeeded([], "blocked")).toBe("always");
  });

  it("says why it asks for attention, and counts what the list leaves out", () => {
    const need = { tone: "ask", text: "Which cache?", more: 0 } as const;
    const goal = (id: string, status: "needs_you" | "blocked" | "active", statusReason?: string) =>
      ({ id, name: id, status, statusReason }) as never;
    const goals = [
      goal("Fee", "needs_you"),
      goal("Pay", "needs_you", "Pick a provider"),
      goal("Store", "blocked", "Waits for review"),
      goal("Rest", "active"),
    ];
    expect(sidebarArcDetails({ needs: [{ title: "Cache", need }], goals })).toEqual([
      "Cache: Which cache?",
      "Fee: needs you",
      "Pay: Pick a provider",
      "Store: Waits for review",
    ]);
    const three = { title: "Cache", need: { ...need, more: 2 } };
    expect(sidebarArcDetails({ needs: [three], goals: [] })).toEqual(["Cache: Which cache? (+2)"]);
    const many = Array.from({ length: 8 }, (_, index) => goal(`G${index}`, "needs_you"));
    expect(sidebarArcDetails({ needs: [], goals: many })).toHaveLength(6);
    expect(sidebarArcDetails({ needs: [], goals: many }).at(-1)).toBe("and 3 more");
  });
});

describe("what a row says it needs", () => {
  const question = (title: string, state = "open") => ({
    kind: "question",
    ref: "Q1",
    key: title,
    title,
    state,
  });
  const need = (extra: object, status: Parameters<typeof sidebarThreadNeed>[1] = "ready") =>
    sidebarThreadNeed(extra as Parameters<typeof sidebarThreadNeed>[0], status, true);

  it("uses the open question's title and counts the others", () => {
    expect(
      need({
        waiting: [question("Set aside", "deferred"), question("Pick a color")],
        waitingCounts: { question: 3, qa: 0, task: 0 },
      }),
    ).toEqual({ tone: "ask", text: "Pick a color", more: 2 });
  });

  it("says that a restart held the user's message, whatever the thread does", () => {
    for (const status of ["ready", "working"] as const) {
      expect(need({ heldByRestart: "not-sent" }, status)).toEqual({
        tone: "ask",
        text: "Not sent",
        more: 0,
      });
    }
  });

  it("shows a provider's first question and counts the others, but no secret card's words", () => {
    const asks = (request: object) =>
      need({ hasPendingUserInput: true, source: { pendingRuntimeRequest: request } }, "input");
    expect(asks({ kind: "user_input", action: "Which color fits?", moreQuestions: 2 })).toEqual({
      tone: "ask",
      text: "Which color fits?",
      more: 2,
    });
    expect(asks({ kind: "user_input" })).toMatchObject({
      text: "Waiting for your answer",
      more: 0,
    });
    expect(asks({ kind: "user_input", userOnly: true, action: "Paste the key" })).toMatchObject({
      text: "Waiting for your answer",
    });
  });

  it("tells apart what waits, an approval first, and counts the questions", () => {
    const kinds = (extra: object, status: Parameters<typeof sidebarNeedKinds>[1] = "ready") =>
      sidebarNeedKinds(extra as Parameters<typeof sidebarNeedKinds>[0], status, true).map(
        ({ kind, count }) => `${count} ${kind}`,
      );
    const waitingCounts = { question: 3, qa: 0, task: 0 };
    expect(kinds({ pendingSubagentRequest: "approval", waitingCounts }, "approval")).toEqual([
      "1 approval",
      "3 question",
    ]);
    const source = {
      pendingRuntimeRequest: { kind: "user_input", action: "A?", moreQuestions: 2 },
    };
    expect(kinds({ hasPendingUserInput: true, source, waitingCounts }, "input")).toEqual([
      "6 question",
    ]);
    expect(kinds({ waitingCounts }, "failed")).toEqual(["3 question", "1 error"]);
    expect(kinds({})).toEqual([]);
  });

  it("takes a reply for news once its run began after the last question", () => {
    const follows = (...asked: (string | undefined)[]) =>
      replyFollowsQuestions({
        latestRun: {
          startedAt: "2026-01-01T10:00:00.000Z",
          completedAt: "2026-01-01T11:00:00.000Z",
        },
        waiting: asked.map((since) => ({ ...question("Pick a color"), since })),
      } as never);
    expect(follows("2026-01-01T09:00:00.000Z")).toBe(true);
    // Asked during the run that then replied.
    expect(follows("2026-01-01T09:00:00.000Z", "2026-01-01T10:30:00.000Z")).toBe(false);
    expect(follows(undefined)).toBe(false);
    expect(follows()).toBe(false);
  });

  it("steps to the next thread in need, starting over, and to the open one last", () => {
    const keys = ["a", "b", "c", "d"];
    const next = (current: string | null, ...needing: string[]) =>
      nextNeedingKey(keys, current, (key) => needing.includes(key));
    expect(next("a", "a", "b", "d")).toBe("b");
    expect(next("b", "a", "b", "d")).toBe("d");
    expect(next("d", "a", "b", "d")).toBe("a");
    expect(next("b", "b")).toBe("b");
    expect(next(null, "c")).toBe("c");
    expect(next("elsewhere", "a", "c")).toBe("a");
    expect(next("a")).toBeNull();
  });

  it("says what to approve in the words of the approval's card", () => {
    const text = (kind: string, action?: string) =>
      need(
        { hasPendingApprovals: true, source: { pendingRuntimeRequest: { kind, action } } },
        "approval",
      )?.text;
    expect(text("command", "Check the links")).toBe("Approve: Check the links");
    expect(text("command")).toBe("Command approval");
    expect(text("dynamic_tool_call")).toBe("Needs approval");
    expect(
      need(
        { hasPendingApprovals: false, pendingSubagentRequest: "approval", source: {} },
        "approval",
      )?.text,
    ).toBe("Subagent needs approval");
  });

  it("puts an approval ahead of questions, and says nothing for a quiet thread", () => {
    expect(
      need(
        {
          hasPendingApprovals: true,
          waiting: [question("Pick")],
          waitingCounts: { question: 1, qa: 0, task: 0 },
        },
        "approval",
      ),
    ).toMatchObject({ tone: "approve" });
    expect(need({})).toBeNull();
    expect(need({ runtime: { status: "failed" } }, "failed")).toMatchObject({ tone: "fail" });
  });
});

it("keeps the threads of a copied computer out of the arcs whose ids it copied", () => {
  const copy = EnvironmentId.make("copy");
  const original = projection([
    { id: "folder", kind: "group" },
    { id: "arc", parentId: "folder", members: ["a"] },
  ]);
  const copied = {
    ...original,
    groups: original.groups.map((group) => ({ ...group, homeProject: { environmentId: copy } })),
    memberships: original.memberships.map((link) => ({
      ...link,
      thread: { ...link.thread, environmentId: copy },
    })),
  } as unknown as GroupProjection;
  // An arc can also hold a thread of another computer, which stays where it is.
  const guest = { ...thread("guest", 3), environmentId: copy };
  const shared = {
    ...original,
    memberships: [
      ...original.memberships,
      { ...original.memberships[0], thread: { environmentId: copy, threadId: guest.id } },
    ],
  } as unknown as GroupProjection;
  const threads = [thread("a", 1), { ...thread("a", 2), environmentId: copy }, guest];
  const { result } = layout([], threads, { projections: [shared, copied] });
  const listed = result.entries.flatMap((entry) =>
    entry.kind !== "area"
      ? []
      : entry.entries.flatMap((arc) =>
          arc.kind !== "arc"
            ? []
            : [
                [
                  arc.group.id,
                  arc.group.homeProject.environmentId,
                  arc.threads.map((each) => `${each.environmentId}:${each.id}`),
                ],
              ],
        ),
  );
  expect(listed).toHaveLength(2);
  expect(listed).toContainEqual(["arc", "env", ["env:a", "copy:guest"]]);
  expect(listed).toContainEqual(["arc", "copy", ["copy:a"]]);
  expect(result.loose).toEqual([]);
});
