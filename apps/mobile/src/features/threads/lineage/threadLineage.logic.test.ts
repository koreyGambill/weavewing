import { RunId, ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeRawThreadShell } from "../../../test-fixtures";
import {
  deriveThreadLineage,
  lineageRowDetail,
  threadLineageEqual,
  type ThreadLineage,
} from "./threadLineage.logic";

const ROOT = ThreadId.make("root");
const CURRENT = ThreadId.make("current");

function thread(
  id: string,
  options: {
    readonly parent?: string;
    readonly relationship?: "fork" | "subagent" | null;
    readonly sideChat?: boolean;
    readonly contextArchive?: boolean;
    readonly createdAt?: string;
  } & Omit<Partial<OrchestrationV2ThreadShell>, "createdAt" | "lineage"> = {},
): OrchestrationV2ThreadShell {
  const { parent, relationship, sideChat, contextArchive, createdAt, ...rest } = options;
  return makeRawThreadShell({
    id: ThreadId.make(id),
    title: id,
    createdAt: DateTime.makeUnsafe(createdAt ?? "2026-01-01T00:00:00.000Z"),
    lineage: {
      rootThreadId: ROOT,
      parentThreadId: parent === undefined ? null : ThreadId.make(parent),
      relationshipToParent:
        parent === undefined ? null : relationship === undefined ? "fork" : relationship,
      ...(sideChat ? { sideChat: true } : {}),
      ...(contextArchive ? { contextArchive: { fromRunOrdinal: 1, throughRunOrdinal: 3 } } : {}),
    },
    ...rest,
  });
}

const ids = (lineage: ThreadLineage) =>
  lineage.groups.map((group) => [group.id, group.threads.map((row) => row.id)]);
const notHidden = () => false;

describe("deriveThreadLineage", () => {
  it("groups the parent, side chats, forks and the parent's other branches", () => {
    const lineage = deriveThreadLineage({
      threadId: CURRENT,
      isHidden: notHidden,
      threads: [
        thread("root"),
        thread("current", { parent: "root" }),
        thread("sibling-fork", { parent: "root" }),
        thread("sibling-side", { parent: "root", sideChat: true }),
        thread("child-fork", { parent: "current" }),
        thread("child-side", { parent: "current", sideChat: true }),
        thread("grandchild", { parent: "child-fork" }),
      ],
    });
    expect(lineage.parentThreadId).toBe(ROOT);
    expect(lineage.parent?.id).toBe(ROOT);
    expect(lineage.parentRelation).toBe("fork");
    expect(ids(lineage)).toEqual([
      ["side-chats", ["child-side"]],
      ["forks", ["child-fork"]],
      ["siblings", ["sibling-fork", "sibling-side"]],
    ]);
  });

  it("leaves subagents and context archives to their own surfaces", () => {
    const lineage = deriveThreadLineage({
      threadId: CURRENT,
      isHidden: notHidden,
      threads: [
        thread("current"),
        thread("agent", { parent: "current", relationship: "subagent" }),
        thread("archive", { parent: "current", contextArchive: true }),
        thread("plain-child", { parent: "current", relationship: null }),
      ],
    });
    expect(lineage.groups).toEqual([]);
  });

  it("orders each group newest first, then by ID, with undated rows last", () => {
    const undated = thread("a-undated", { parent: "current" });
    const lineage = deriveThreadLineage({
      threadId: CURRENT,
      isHidden: notHidden,
      threads: [
        thread("current"),
        { ...undated, createdAt: null as unknown as DateTime.Utc },
        thread("old", { parent: "current", createdAt: "2026-01-01T00:00:00.000Z" }),
        thread("new-b", { parent: "current", createdAt: "2026-02-01T00:00:00.000Z" }),
        thread("new-a", { parent: "current", createdAt: "2026-02-01T00:00:00.000Z" }),
      ],
    });
    expect(ids(lineage)).toEqual([["forks", ["new-a", "new-b", "old", "a-undated"]]]);
  });

  it("keeps the first copy of a duplicated thread, as the shell row wins over a family copy", () => {
    const shellCopy = thread("child", { parent: "current", title: "Shell title" });
    const lineage = deriveThreadLineage({
      threadId: CURRENT,
      isHidden: notHidden,
      threads: [
        thread("current"),
        shellCopy,
        thread("child", { parent: "current", title: "Stale family title" }),
      ],
    });
    expect(lineage.groups[0]?.threads).toEqual([shellCopy]);
  });

  it("takes the parent from a run fork's source thread", () => {
    const lineage = deriveThreadLineage({
      threadId: CURRENT,
      isHidden: notHidden,
      threads: [
        thread("current", {
          parent: "root",
          forkedFrom: { type: "run", threadId: ThreadId.make("source"), runId: RunId.make("run") },
        }),
        thread("source"),
      ],
    });
    expect(lineage.parentThreadId).toBe(ThreadId.make("source"));
    expect(lineage.parent?.id).toBe(ThreadId.make("source"));
  });

  it("labels the parent by how this thread started", () => {
    const relation = (current: OrchestrationV2ThreadShell) =>
      deriveThreadLineage({ threadId: CURRENT, isHidden: notHidden, threads: [current] })
        .parentRelation;
    expect(relation(thread("current", { parent: "root", sideChat: true }))).toBe("side-chat");
    expect(relation(thread("current", { parent: "root", relationship: "subagent" }))).toBe(
      "subagent",
    );
    expect(relation(thread("current", { parent: "root", contextArchive: true }))).toBe("context");
  });

  it("names a parent this device has no row for, so the sheet can say it is unavailable", () => {
    const lineage = deriveThreadLineage({
      threadId: CURRENT,
      isHidden: notHidden,
      threads: [thread("current", { parent: "root" })],
    });
    expect(lineage.parentThreadId).toBe(ROOT);
    expect(lineage.parent).toBeNull();
  });

  it("still lists branches when the thread's own row is not loaded", () => {
    const lineage = deriveThreadLineage({
      threadId: CURRENT,
      isHidden: notHidden,
      threads: [thread("child", { parent: "current" })],
    });
    expect(lineage.parentThreadId).toBeNull();
    expect(ids(lineage)).toEqual([["forks", ["child"]]]);
  });

  it("leaves out hidden branches, and a hidden parent with its other branches", () => {
    const threads = [
      thread("root"),
      thread("current", { parent: "root" }),
      thread("sibling", { parent: "root" }),
      thread("hidden-child", { parent: "current" }),
      thread("child", { parent: "current" }),
    ];
    const hidingChild = deriveThreadLineage({
      threadId: CURRENT,
      threads,
      isHidden: (id) => id === ThreadId.make("hidden-child"),
    });
    expect(ids(hidingChild)).toEqual([
      ["forks", ["child"]],
      ["siblings", ["sibling"]],
    ]);
    const hidingParent = deriveThreadLineage({
      threadId: CURRENT,
      threads,
      isHidden: (id) => id === ROOT,
    });
    expect(hidingParent.parentThreadId).toBeNull();
    expect(ids(hidingParent)).toEqual([["forks", ["child", "hidden-child"]]]);
  });
});

describe("lineageRowDetail", () => {
  it("adds what the thread is doing after its relationship", () => {
    const base = thread("row");
    expect(lineageRowDetail({ thread: base, relation: "Fork" })).toBe("Fork");
    expect(
      lineageRowDetail({ thread: { ...base, activityRunStatus: "running" }, relation: "Fork" }),
    ).toBe("Fork · Working");
    expect(
      lineageRowDetail({
        thread: {
          ...base,
          activityRunStatus: "waiting",
          pendingRuntimeRequest: {} as OrchestrationV2ThreadShell["pendingRuntimeRequest"],
        },
        relation: "Side chat",
      }),
    ).toBe("Side chat · Needs input");
    expect(
      lineageRowDetail({
        thread: { ...base, archivedAt: DateTime.makeUnsafe("2026-03-01T00:00:00.000Z") },
        relation: "Fork",
      }),
    ).toBe("Fork · Archived");
  });
});

describe("threadLineageEqual", () => {
  it("treats rebuilt lineages with the same rows as equal and a changed row as different", () => {
    const threads = [thread("current"), thread("child", { parent: "current" })];
    const first = deriveThreadLineage({ threadId: CURRENT, threads, isHidden: notHidden });
    const again = deriveThreadLineage({ threadId: CURRENT, threads, isHidden: notHidden });
    expect(threadLineageEqual(first, again)).toBe(true);
    const renamed = deriveThreadLineage({
      threadId: CURRENT,
      threads: [threads[0]!, thread("child", { parent: "current", title: "Renamed" })],
      isHidden: notHidden,
    });
    expect(threadLineageEqual(first, renamed)).toBe(false);
  });
});
