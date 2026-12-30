import { EnvironmentId, type GroupProjection, ProjectId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { layoutSidebarArcs, sidebarAreasOf, type SidebarArcThread } from "./sidebarArcs.logic";
import { sortSidebarByRecency } from "./sortSidebar.logic";

const environmentId = EnvironmentId.make("env");
const at = (hour: number) => `2026-12-22T${String(hour).padStart(2, "0")}:00:00.000Z`;
const key = (id: string) => `env:${id}`;

/** A thread the user last wrote to at an hour. */
const thread = (id: string, wrote: number, forkOf: string | null = null) =>
  ({
    id: ThreadId.make(id),
    environmentId,
    projectId: ProjectId.make("project"),
    createdAt: at(0),
    lineage: {
      parentThreadId: forkOf,
      relationshipToParent: forkOf === null ? null : "fork",
      rootThreadId: ThreadId.make(forkOf ?? id),
    },
    latestRun: null,
    latestUserAuthoredMessageAt: at(wrote),
  }) as unknown as SidebarArcThread;

const heading = (id: string, kind: "group" | "initiative", members: readonly string[]) => ({
  id,
  kind,
  members,
});

function setup(input: {
  headings?: ReadonlyArray<ReturnType<typeof heading>>;
  threads: readonly SidebarArcThread[];
  threadOrder: readonly string[];
  entryOrder?: readonly string[];
}) {
  const { headings = [], threads, threadOrder, entryOrder = [] } = input;
  const projection = {
    sequence: 1,
    groups: headings.map(({ id, kind }, order) => ({
      id,
      name: id,
      kind,
      parentId: null,
      status: "active",
      leadThread: null,
      order,
      createdAt: at(0),
      homeProject: { environmentId },
    })),
    memberships: headings.flatMap(({ id, members }) =>
      members.map((threadId, order) => ({
        groupId: id,
        thread: { environmentId, threadId },
        relation: "member",
        order,
      })),
    ),
  } as unknown as GroupProjection;
  const layout = {
    projections: [projection],
    threads,
    listedElsewhere: [],
    order: "fixed" as const,
    byArc: true,
    folders: "all" as const,
    newThreads: "top" as const,
    manualOrder: threadOrder,
    entryOrder,
    placesThreads: true,
    runStartsMove: false,
    chosenArcs: {},
    heldOrder: null,
  };
  /** What the list shows, top to bottom, with the threads of each heading after it. */
  const show = (next: Partial<Parameters<typeof layoutSidebarArcs>[0]>) => {
    const { entries, loose } = layoutSidebarArcs({ ...layout, ...next });
    const folders = new Map(sidebarAreasOf(entries).map((folder) => [folder.id, folder.threads]));
    return [
      ...entries.map((entry) =>
        entry.kind === "thread"
          ? [entry.thread, ...entry.forks].map(({ id }) => id).join(" ")
          : `${entry.id}: ${(entry.kind === "arc" ? entry.threads : folders.get(entry.id)!)
              .map(({ id }) => id)
              .join(" ")}`,
      ),
      `below: ${loose.map(({ id }) => id).join(" ")}`,
    ];
  };
  return {
    layout,
    show,
    sort: (
      scope: "threads" | "everything",
      sectionOf: Parameters<typeof sortSidebarByRecency>[0]["sectionOf"] = null,
    ) => {
      const sorted = sortSidebarByRecency({ layout, sectionOf, threadOrder, scope });
      return {
        ...sorted,
        shown: show({ manualOrder: sorted.threadOrder, entryOrder: sorted.entryOrder }),
      };
    },
  };
}

const list = () =>
  setup({
    headings: [
      heading("quiet", "group", ["a", "b"]),
      heading("busy", "initiative", ["c", "d"]),
      heading("empty", "group", []),
    ],
    threads: [
      thread("a", 1),
      thread("b", 2),
      thread("c", 8),
      thread("d", 9),
      thread("x", 3),
      thread("y", 5),
      thread("z", 4),
    ],
    threadOrder: ["a", "b", "c", "d", "x", "y", "z"].map(key),
    entryOrder: ["quiet", key("x"), "busy", "empty"],
  });

describe("sorting only threads", () => {
  it("keeps every heading in place, and sorts the threads outside them among their own places", () => {
    const { show, sort } = list();
    expect(show({})).toEqual(["quiet: a b", "x", "busy: c d", "empty: ", "below: y z"]);
    expect(sort("threads").shown).toEqual([
      "quiet: b a",
      "y",
      "busy: d c",
      "empty: ",
      "below: z x",
    ]);
  });

  it("says whose hand place each thread outside the headings has", () => {
    const { placeOf } = list().sort("threads");
    // By hand it is x, then y and z below the headings; by recency y, z, x.
    expect(["y", "z", "x"].map((id) => placeOf.get(key(id)))).toEqual(["x", "y", "z"].map(key));
  });

  it("keeps a heading whose place follows its first thread", () => {
    const { sort } = setup({
      threads: [thread("a", 1), thread("b", 5), thread("c", 9), thread("d", 3)],
      threadOrder: ["a", "b", "c", "d"].map(key),
    });
    const computer: Record<string, string> = { a: "desk", b: "laptop", c: "laptop", d: "desk" };
    const sectionOf = ({ id }: SidebarArcThread) => ({ key: computer[id]!, label: computer[id]! });
    expect(sort("threads", sectionOf).shown).toEqual(["below: d a c b"]);
    expect(sort("everything", sectionOf).shown).toEqual(["below: c b d a"]);
  });

  it("moves a thread with its forks, by the latest of them", () => {
    const { sort } = setup({
      threads: [thread("a", 1), thread("fork", 9, "a"), thread("b", 5)],
      threadOrder: ["b", "a", "fork"].map(key),
      entryOrder: [key("b")],
    });
    expect(sort("threads").shown).toEqual(["a fork", "below: b"]);
  });

  it("leaves a thread that is put away at its place", () => {
    const { sort } = setup({
      threads: [thread("a", 1), thread("b", 2)],
      threadOrder: [key("a"), key("snoozed"), key("b")],
    });
    expect(sort("threads").threadOrder).toEqual([key("b"), key("snoozed"), key("a")]);
  });
});

it("sorts everything to what Recency shows, and only once", () => {
  const { show, sort } = list();
  const recency = show({ order: "recency" });
  const { shown, threadOrder, entryOrder } = sort("everything");
  const headings = (rows: readonly string[]) => rows.map((row) => row.split(":")[0]);
  expect(headings(shown)).toEqual(headings(recency));
  expect(shown).toEqual(["busy: d c", "quiet: b a", "empty: ", "below: y z x"]);
  // A later message moves nothing.
  const threads = list().layout.threads.map((each) => (each.id === "a" ? thread("a", 20) : each));
  expect(show({ threads, manualOrder: threadOrder, entryOrder })).toEqual(shown);
});
