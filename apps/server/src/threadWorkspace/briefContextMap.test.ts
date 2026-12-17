import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type ThreadWorkspace } from "@weave/contracts";
import { briefContextMap } from "./briefContextMap.ts";
import { emptyWorkspace } from "./ThreadWorkspace.ts";

const at = "2026-12-01T10:00:00.000Z";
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
  it("maps open work to its links, artifact versions and open questions", () => {
    const map = briefContextMap(workspace);
    expect(map.openWork.map((work) => [work.id, work.state, work.links])).toEqual([
      ["migrate", "open", ["ticket:BW-12", "artifact:retry-spec"]],
      ["review", "handed_off", ["thread:thread:lane-1", "artifact:deleted-plan", "ticket:BW-12"]],
    ]);
    expect(map.links).toEqual([
      { type: "artifact", target: "deleted-plan", status: "missing", citedBy: ["review"] },
      {
        type: "artifact",
        target: "retry-spec",
        status: "current",
        version: 3,
        title: "Retry spec (cap 3)",
        citedBy: ["migrate"],
      },
      { type: "thread", target: "thread:lane-1", status: "unverified", citedBy: ["review"] },
      { type: "ticket", target: "BW-12", status: "unverified", citedBy: ["migrate", "review"] },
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
    expect(map.openQuestions).toEqual([
      { id: "Q1", prompt: "Ship the retry change Friday?", state: "open" },
    ]);
    expect(map.omitted).toBeUndefined();
  });

  it("leaves out closed work, item details and artifact contents", () => {
    const text = JSON.stringify(briefContextMap(workspace));
    expect(text).not.toContain("BW-9");
    expect(text).not.toContain("Internal scratch notes");
    expect(text).not.toContain("Spec body");
    expect(text).not.toContain("Old question");
  });

  it("returns an empty map for a thread with no saved workspace", () => {
    const map = briefContextMap(emptyWorkspace(ThreadId.make("fresh")));
    expect(map).toMatchObject({ openWork: [], links: [], artifacts: [], openQuestions: [] });
    expect(map.basis).toContain("not checked");
  });

  it("is the same for the same saved revision and bounds long lists", () => {
    const long = {
      ...workspace,
      items: Array.from({ length: 35 }, (_, index) =>
        item(`task-${index}`, "x".repeat(300), [
          { type: "url", target: `https://example.com/${index}` },
        ]),
      ),
    };
    const map = briefContextMap(long);
    expect(briefContextMap(long)).toEqual(map);
    expect(map.openWork).toHaveLength(30);
    expect(map.openWork[0]!.text).toHaveLength(200);
    expect(map.links).toHaveLength(30);
    expect(map.omitted).toEqual({ openWork: 5, links: 5, artifacts: 0, openQuestions: 0 });
  });
});
