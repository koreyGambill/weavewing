import { describe, expect, it } from "@effect/vitest";
import { GroupId, ThreadId, type ThreadWorkspace } from "@weave/contracts";
import { BRIEF_CONTEXT_MAP_MAX_BYTES, briefContextMap } from "./briefContextMap.ts";
import { emptyWorkspace } from "./ThreadWorkspace.ts";

const at = "2026-12-01T10:00:00.000Z";
const own = { includeQuestions: true };
const item = (
  id: string,
  text: string,
  links: ThreadWorkspace["items"][number]["links"],
  state: ThreadWorkspace["items"][number]["state"] = "open",
): ThreadWorkspace["items"][number] => ({
  id,
  text,
  state,
  owner: "agent",
  createdAt: at,
  doneAt: state === "done" ? at : null,
  details: "Internal scratch notes",
  parentId: null,
  links,
});
const version = (
  n: number,
  title: string,
): ThreadWorkspace["artifacts"][number]["versions"][number] => ({
  version: n,
  title,
  format: "markdown",
  content: `Spec body ${n}`,
  questions: [],
  answers: {},
  createdAt: at,
});
const workspace: ThreadWorkspace = {
  ...emptyWorkspace(ThreadId.make("demo")),
  items: [
    item("migrate", "Apply migration 0042 on staging", [
      { type: "ticket", target: "BW-12" },
      { type: "artifact", target: "retry-spec" },
    ]),
    item(
      "review",
      "Review the retry lane",
      [
        { type: "thread", target: "thread:lane-1" },
        { type: "artifact", target: "deleted-plan" },
        { type: "ticket", target: "BW-12" },
      ],
      "handed_off",
    ),
    item("old", "Draft the first plan", [{ type: "ticket", target: "BW-9" }], "done"),
  ],
  artifacts: [
    {
      id: "retry-spec",
      title: "Retry spec",
      format: "markdown",
      versions: [version(1, "Retry spec"), version(3, "Retry spec (cap 3)")],
    },
  ],
  questions: [
    {
      id: "Q1",
      prompt: "Ship the retry change Friday?",
      options: [],
      recommendedOptionIds: [],
      multiSelect: false,
      state: "open",
      createdAt: at,
      closedAt: null,
      answer: null,
      answeredBy: null,
      replacedBy: null,
    },
    {
      id: "Q2",
      prompt: "Old question",
      options: [],
      recommendedOptionIds: [],
      multiSelect: false,
      state: "answered",
      createdAt: at,
      closedAt: at,
      answer: null,
      answeredBy: "user",
      replacedBy: null,
    },
  ],
};

describe("briefContextMap", () => {
  it("indexes stored goal tickets after the last question closes", () => {
    const id = GroupId.make("00000000-0000-4000-8000-000000000001");
    const map = briefContextMap(
      { ...workspace, questions: [] },
      {
        includeQuestions: false,
        goals: [
          {
            id,
            kind: "goal",
            name: "Export",
            status: "paused",
            statusReason: "Waiting for QA",
            notes: "Old progress",
            trackerLinks: [{ target: "ticket", tracker: "example", key: "ACME-41" }],
          },
        ],
      },
    );
    expect(map.goals).toEqual([
      {
        id,
        name: "Export",
        status: "paused",
        detail: "Waiting for QA",
        tickets: [{ tracker: "example", key: "ACME-41" }],
      },
    ]);
  });

  it("omits waiting cards for paused and completed goals", () => {
    const id = GroupId.make("00000000-0000-4000-8000-000000000001");
    const saved = { ...workspace, questions: [{ ...workspace.questions[0]!, targetGroupId: id }] };
    for (const status of ["paused", "done", "dropped"] as const) {
      const map = briefContextMap(saved, {
        ...own,
        goals: [{ id, kind: "goal", name: "Export", status, notes: "", trackerLinks: [] }],
      });
      expect(map.openQuestions).toEqual([]);
    }
  });

  it("maps open work to its links, artifact versions and open questions", () => {
    const map = briefContextMap(workspace, own);
    expect(map.openWork.map((work) => [work.id, work.state, work.links])).toEqual([
      ["migrate", "open", ["ticket:BW-12", "artifact:retry-spec"]],
      ["review", "handed_off", ["thread:thread:lane-1", "artifact:deleted-plan", "ticket:BW-12"]],
    ]);
    expect(map.links).toEqual([
      { type: "ticket", target: "BW-12", status: "unverified", citedBy: ["migrate", "review"] },
      {
        type: "artifact",
        target: "retry-spec",
        status: "current",
        version: 3,
        title: "Retry spec (cap 3)",
        citedBy: ["migrate"],
      },
      { type: "thread", target: "thread:lane-1", status: "unverified", citedBy: ["review"] },
      { type: "artifact", target: "deleted-plan", status: "missing", citedBy: ["review"] },
    ]);
    expect(map.artifacts).toEqual([
      {
        id: "retry-spec",
        title: "Retry spec (cap 3)",
        format: "markdown",
        version: 3,
        updatedAt: at,
        unansweredQuestions: 0,
      },
    ]);
    expect(map.openQuestions).toEqual([{ id: "Q1", prompt: "Ship the retry change Friday?" }]);
    expect(map.omitted).toBeUndefined();
  });

  it("leaves out closed work, item details and artifact contents", () => {
    const text = JSON.stringify(briefContextMap(workspace, own));
    expect(text).not.toContain("BW-9");
    expect(text).not.toContain("Internal scratch notes");
    expect(text).not.toContain("Spec body");
    expect(text).not.toContain("Old question");
  });

  it("returns an empty map for a thread with no saved workspace", () => {
    const map = briefContextMap(emptyWorkspace(ThreadId.make("fresh")), own);
    expect(map).toMatchObject({ openWork: [], links: [], artifacts: [], openQuestions: [] });
    expect(map.basis).toContain("not checked");
  });

  it("is the same for the same saved revision", () => {
    expect(briefContextMap(workspace, own)).toEqual(briefContextMap(workspace, own));
  });

  it("stays within its byte budget with consistent references under a stress fixture", () => {
    const huge = "é".repeat(50_000);
    const items = Array.from({ length: 3_000 }, (_, index) =>
      item(
        index % 500 === 0 ? `long-${"i".repeat(600)}-${index}` : `task-${index}`,
        `${index} ${huge}`,
        Array.from({ length: 40 }, (_, link) =>
          link === 0
            ? { type: "url" as const, target: `https://example.com/${"p".repeat(2_000)}` }
            : link % 2 === 0
              ? { type: "ticket" as const, target: `BW-${link}` }
              : { type: "url" as const, target: `https://example.com/${index}/${link}` },
        ),
        index % 3 === 0 ? "handed_off" : "open",
      ),
    );
    const stress: ThreadWorkspace = {
      ...workspace,
      items,
      artifacts: Array.from({ length: 200 }, (_, index) => ({
        id: `artifact-${index}`,
        title: huge,
        format: "markdown",
        versions: [version(1, huge)],
      })),
      questions: Array.from({ length: 50 }, (_, index) => ({
        ...workspace.questions[0]!,
        id: `Q${index}`,
        prompt: huge,
        targetGroupId: undefined,
      })),
    };
    const map = briefContextMap(stress, own);
    expect(Buffer.byteLength(JSON.stringify(map))).toBeLessThanOrEqual(BRIEF_CONTEXT_MAP_MAX_BYTES);
    const ids = new Set(items.map((entry) => entry.id));
    const listed = new Set(map.openWork.map((work) => work.id));
    const linkKeys = new Set(map.links.map((link) => `${link.type}:${link.target}`));
    for (const work of map.openWork) {
      expect(ids.has(work.id)).toBe(true);
      for (const key of work.links) expect(linkKeys.has(key)).toBe(true);
    }
    for (const link of map.links) {
      for (const citer of link.citedBy) {
        expect(listed.has(citer)).toBe(true);
        expect(
          map.openWork
            .find((work) => work.id === citer)
            ?.links.includes(`${link.type}:${link.target}`),
        ).toBe(true);
      }
    }
    expect(map.openWork.length).toBeGreaterThan(0);
    expect(map.artifacts.length).toBeGreaterThan(0);
    expect(map.openQuestions.length).toBeGreaterThan(0);
    expect(map.omitted).toMatchObject({
      openWork: items.length - map.openWork.length,
      artifacts: 200 - map.artifacts.length,
      openQuestions: 50 - map.openQuestions.length,
      readWith: ["list_read", "artifact_list", "question_list"],
    });
    const distinct = new Set(
      items.flatMap((entry) => entry.links.map((l) => `${l.type}:${l.target}`)),
    );
    expect(map.omitted!.links).toBe(distinct.size - map.links.length);
    expect(JSON.stringify(map)).not.toContain("p".repeat(600));
  });

  it("leaves out an ID or link too long to list whole and counts it", () => {
    const longId = `task-${"x".repeat(600)}`;
    const longUrl = `https://example.com/${"y".repeat(600)}`;
    const map = briefContextMap(
      {
        ...workspace,
        items: [
          item(longId, "Unlistable", [{ type: "ticket", target: "BW-1" }]),
          item("busy", "Many sources", [
            { type: "url", target: longUrl },
            ...Array.from({ length: 11 }, (_, index) => ({
              type: "ticket" as const,
              target: `BW-${100 + index}`,
            })),
          ]),
        ],
      },
      own,
    );
    expect(map.openWork).toEqual([expect.objectContaining({ id: "busy", moreLinks: 4 })]);
    expect(map.openWork[0]!.links).toHaveLength(8);
    expect(JSON.stringify(map)).not.toContain("x".repeat(100));
    expect(JSON.stringify(map)).not.toContain("y".repeat(100));
    expect(map.omitted).toEqual({
      openWork: 1,
      links: 5,
      artifacts: 0,
      openQuestions: 0,
      readWith: ["list_read"],
    });
  });

  it("puts recent open work ahead of handed-off and stale work when it must leave some out", () => {
    const dated = (id: string, createdAt: string, state: "open" | "handed_off" = "open") => ({
      ...item(id, id, []),
      state,
      createdAt,
    });
    const items = [
      dated("handed", "2026-12-10T00:00:00.000Z", "handed_off"),
      ...Array.from({ length: 30 }, (_, index) =>
        dated(`stale-${index}`, `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`),
      ),
      {
        ...dated("reopened", "2025-06-01T00:00:00.000Z"),
        userChangedAt: "2026-12-12T00:00:00.000Z",
      },
      dated("recent", "2026-12-11T00:00:00.000Z"),
    ];
    const map = briefContextMap({ ...workspace, items }, own);
    expect(map.openWork.slice(0, 2).map((work) => work.id)).toEqual(["reopened", "recent"]);
    expect(map.openWork.map((work) => work.id)).not.toContain("handed");
    expect(map.openWork.map((work) => work.id)).not.toContain("stale-0");
    expect(map.omitted).toMatchObject({ openWork: 3, readWith: ["list_read"] });
  });

  it("lists the most recently edited artifacts first at their latest version", () => {
    const artifact = (id: string, versions: ReadonlyArray<[number, string]>) => ({
      id,
      title: id,
      format: "markdown" as const,
      versions: versions.map(([n, createdAt]) => ({ ...version(n, `${id} v${n}`), createdAt })),
    });
    const others = Array.from({ length: 25 }, (_, index) =>
      artifact(`note-${index}`, [
        [1, `2026-11-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`],
      ]),
    );
    // A write moves the edited artifact to the end; an older store may hold it in its first place.
    const edited = artifact("plan", [
      [1, "2026-01-01T00:00:00.000Z"],
      [2, "2026-12-15T00:00:00.000Z"],
    ]);
    for (const artifacts of [
      [...others, edited],
      [edited, ...others],
    ]) {
      const map = briefContextMap({ ...workspace, artifacts }, own);
      expect(map.artifacts[0]).toMatchObject({ id: "plan", version: 2, title: "plan v2" });
      expect(map.artifacts[1]!.id).toBe("note-24");
      expect(map.artifacts).toHaveLength(20);
      expect(map.omitted).toMatchObject({ artifacts: 6, readWith: ["artifact_list"] });
    }
  });

  it("lists only open questions, and none when reading another thread", () => {
    const questions = [
      {
        ...workspace.questions[0]!,
        id: "Q3",
        prompt: "Snoozed rollout?",
        state: "deferred" as const,
      },
      {
        ...workspace.questions[0]!,
        targetGroupId: GroupId.make("00000000-0000-4000-8000-000000000001"),
      },
    ];
    const ownMap = briefContextMap({ ...workspace, questions }, own);
    expect(ownMap.openQuestions).toEqual([
      {
        id: "Q1",
        prompt: "Ship the retry change Friday?",
        targetGroupId: questions[1]!.targetGroupId,
      },
    ]);
    expect(JSON.stringify(ownMap)).not.toContain("Snoozed rollout");
    const other = briefContextMap({ ...workspace, questions }, { includeQuestions: false });
    expect(other.openQuestions).toEqual([]);
    expect(other.omitted).toBeUndefined();
    expect(other.basis).toContain("require question access");
    expect(other.links).toEqual(briefContextMap(workspace, own).links);
  });
});
