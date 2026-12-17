import {
  ProjectId,
  RunId,
  ThreadId,
  type ThreadRecordEntry,
  type ThreadRecordOverrideActivity,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  dismissedThrough,
  latestRunEnd,
  moreInHistoryLabel,
  overrideActivityRefreshWindowMs,
  overrideReceipt,
  overrideReceipts,
  rememberDismissal,
} from "./overrideActivity.ts";

const threadId = ThreadId.make("thread-1");
const otherThread = ThreadId.make("thread-2");
const lead = ThreadId.make("lead");
const worker = ThreadId.make("worker");
const now = Date.parse("2026-12-16T12:00:00.000Z");
const entry = (fields: Partial<ThreadRecordEntry> = {}): ThreadRecordEntry => ({
  kind: "instruction",
  label: "Skip the e2e suite",
  text: "Skip the e2e suite while staging is down.",
  appliesTo: "Landing checks",
  until: "2026-12-17T12:00:00.000Z",
  id: "00000000-0000-4000-8000-000000000001",
  threadId,
  revision: 1,
  position: 1,
  author: "agent",
  writtenAt: "2026-12-16T11:00:00.000Z",
  state: "active",
  overrideChange: { action: "applied", reason: "Staging is down" },
  ...fields,
});
const unchanged = (fields: Partial<ThreadRecordEntry> = {}): ThreadRecordEntry => {
  const { overrideChange: _change, ...rest } = entry(fields);
  return rest;
};
const activity = (
  written: ThreadRecordEntry,
  fields: Partial<ThreadRecordOverrideActivity> = {},
): ThreadRecordOverrideActivity => ({ sequence: 7, entry: written, current: written, ...fields });

describe("overrideReceipt", () => {
  it("offers to retire an applied override still in force at the revision it wrote", () => {
    const receipt = overrideReceipt(activity(entry()), threadId, now);
    expect(receipt).toMatchObject({
      title: "Agent applied override",
      reason: "Staging is down",
      scope: "This thread",
      actor: undefined,
      target: undefined,
      undo: {
        kind: "retire",
        input: { threadId, id: entry().id, expectedRevision: 1 },
      },
    });
    expect(receipt?.changes.map(({ field, before, after }) => [field, before, after])).toEqual([
      ["label", undefined, "Skip the e2e suite"],
      ["text", undefined, "Skip the e2e suite while staging is down."],
      ["appliesTo", undefined, "Landing checks"],
      ["until", undefined, "2026-12-17T12:00:00.000Z"],
    ]);
  });

  it("shows only the fields an update changed and revises back to the earlier wording", () => {
    const before = unchanged({ author: "user" });
    const updated = entry({
      revision: 2,
      until: "2026-12-18T12:00:00.000Z",
      overrideChange: { action: "updated", reason: "Staging needs another day" },
    });
    const receipt = overrideReceipt(activity(updated, { before }), threadId, now);
    expect(receipt?.title).toBe("Agent updated override");
    expect(receipt?.changes).toEqual([
      {
        field: "until",
        name: "Ends",
        before: "2026-12-17T12:00:00.000Z",
        after: "2026-12-18T12:00:00.000Z",
      },
    ]);
    expect(receipt?.undo).toEqual({
      kind: "revise",
      input: {
        threadId,
        id: before.id,
        expectedRevision: 2,
        entry: {
          kind: "instruction",
          label: before.label,
          text: before.text,
          appliesTo: before.appliesTo,
          until: "2026-12-17T12:00:00.000Z",
        },
      },
    });
  });

  it("restores an ended override and names it deleted", () => {
    const ended = entry({
      revision: 2,
      state: "retired",
      retiredAs: "withdrawn",
      overrideChange: { action: "ended", reason: "Staging is back" },
    });
    const receipt = overrideReceipt(activity(ended), threadId, now);
    expect(receipt?.title).toBe("Agent deleted override");
    expect(receipt?.changes.every(({ after }) => after === undefined)).toBe(true);
    expect(receipt?.undo).toEqual({
      kind: "restore",
      input: { threadId, id: ended.id, expectedRevision: 2 },
    });
  });

  it("refuses Undo once a newer revision, an expiry or a passed end date makes it unsafe", () => {
    const applied = entry();
    expect(
      overrideReceipt(activity(applied, { current: entry({ revision: 2 }) }), threadId, now)?.undo,
    ).toEqual({ blocked: "It changed again since, so Undo would overwrite a newer version." });
    expect(
      overrideReceipt(activity(applied, { current: entry({ state: "expired" }) }), threadId, now)
        ?.undo,
    ).toEqual({ blocked: "It has already ended." });
    const updated = entry({
      revision: 2,
      overrideChange: { action: "updated", reason: "Reworded" },
    });
    expect(overrideReceipt(activity(updated), threadId, now)?.undo).toEqual({
      blocked: "Its earlier version is not visible from this thread.",
    });
    expect(
      overrideReceipt(
        activity(updated, { before: entry({ until: "2026-12-15T12:00:00.000Z" }) }),
        threadId,
        now,
      )?.undo,
    ).toEqual({ blocked: "Its earlier end date has passed." });
    const ended = entry({
      revision: 2,
      state: "retired",
      until: "2026-12-16T11:59:00.000Z",
      overrideChange: { action: "ended", reason: "Done" },
    });
    expect(overrideReceipt(activity(ended), threadId, now)?.undo).toEqual({
      blocked: "Its end date has passed.",
    });
  });

  it("refuses Undo of an override whose end passed after the page was read", () => {
    const lapsed = entry({ until: "2026-12-16T11:30:00.000Z" });
    expect(overrideReceipt(activity(lapsed), threadId, now)?.undo).toEqual({
      blocked: "It has already ended.",
    });
    const updated = entry({
      revision: 2,
      until: "2026-12-16T11:30:00.000Z",
      overrideChange: { action: "updated", reason: "Shorter" },
    });
    expect(overrideReceipt(activity(updated, { before: entry() }), threadId, now)?.undo).toEqual({
      blocked: "It has already ended.",
    });
  });

  it("names the holding thread and project scope for another thread's override", () => {
    const scoped = entry({
      threadId: otherThread,
      scope: { kind: "project", projectId: ProjectId.make("project-1"), label: "weavewing" },
    });
    const receipt = overrideReceipt(activity(scoped), threadId, now);
    expect(receipt?.target).toEqual({ threadId: otherThread, title: undefined });
    expect(receipt?.scope).toBe("Project weavewing");
    expect(receipt?.undo).toMatchObject({ kind: "retire", input: { threadId: otherThread } });
  });

  it("names an environment-wide override another project's thread applied, with its own Undo", () => {
    const everywhere = entry({
      threadId: otherThread,
      scope: { kind: "everywhere" },
      label: "Leave test slots free",
      overrideChange: { action: "applied", reason: "Priority release run needs the runners" },
    });
    const receipt = overrideReceipt(activity(everywhere), threadId, now);
    expect(receipt).toMatchObject({
      scope: "All projects in this environment",
      actor: { threadId: otherThread, title: undefined },
      target: { threadId: otherThread, title: undefined },
      reason: "Priority release run needs the runners",
      until: "2026-12-17T12:00:00.000Z",
      undo: {
        kind: "retire",
        input: { threadId: otherThread, id: everywhere.id, expectedRevision: 1 },
      },
    });
  });
});

describe("overrideReceipt across threads", () => {
  const leadChange = (fields: Partial<ThreadRecordEntry> = {}) =>
    entry({
      threadId: worker,
      overrideChange: { action: "applied", reason: "Unblock the worker", actorThreadId: lead },
      ...fields,
    });
  const titled = (written: ThreadRecordEntry) =>
    activity(written, { threadTitle: "Fix login", actorThreadTitle: "Release lead" });

  it("credits the lead's own agent and names the worker it changed, in the lead", () => {
    const receipt = overrideReceipt(titled(leadChange()), lead, now);
    expect(receipt).toMatchObject({
      actor: undefined,
      target: { threadId: worker, title: "Fix login" },
      scope: "Only “Fix login”",
      undo: { kind: "retire", input: { threadId: worker, expectedRevision: 1 } },
    });
  });

  it("credits the lead's agent in the worker, where its thread-only override applies", () => {
    const receipt = overrideReceipt(titled(leadChange()), worker, now);
    expect(receipt).toMatchObject({
      actor: { threadId: lead, title: "Release lead" },
      target: undefined,
      scope: "This thread",
      undo: { kind: "retire", input: { threadId: worker } },
    });
  });

  it("names both the acting and the holding thread in another project's thread", () => {
    const receipt = overrideReceipt(
      titled(leadChange({ scope: { kind: "everywhere" } })),
      threadId,
      now,
    );
    expect(receipt).toMatchObject({
      actor: { threadId: lead, title: "Release lead" },
      target: { threadId: worker, title: "Fix login" },
      scope: "All projects in this environment",
      undo: { kind: "retire", input: { threadId: worker } },
    });
  });

  it("keeps the attribution and restores on the worker after the lead ends it", () => {
    const ended = leadChange({
      revision: 2,
      state: "retired",
      retiredAs: "withdrawn",
      overrideChange: { action: "ended", reason: "Worker is done", actorThreadId: lead },
    });
    expect(overrideReceipt(titled(ended), lead, now)).toMatchObject({
      title: "Agent deleted override",
      actor: undefined,
      target: { threadId: worker, title: "Fix login" },
      undo: { kind: "restore", input: { threadId: worker, expectedRevision: 2 } },
    });
    expect(overrideReceipt(titled(ended), worker, now)).toMatchObject({
      actor: { threadId: lead, title: "Release lead" },
      target: undefined,
    });
  });

  it("credits the holding thread's agent for a change recorded without an acting thread", () => {
    const legacy = entry({ threadId: worker });
    const receipt = overrideReceipt(activity(legacy, { threadTitle: "Fix login" }), lead, now);
    expect(receipt?.actor).toEqual({ threadId: worker, title: "Fix login" });
    expect(receipt?.target).toEqual({ threadId: worker, title: "Fix login" });
  });

  it("names a thread-only override another thread holds without its title", () => {
    expect(overrideReceipt(activity(leadChange()), lead, now)?.scope).toBe("Only another thread");
  });
});

describe("latestRunEnd", () => {
  const updatedAt = DateTime.makeUnsafe("2026-12-16T09:00:00.000Z");
  const run = (runId: string | null, completedAt: string | null) => ({
    latestRunId: runId === null ? null : RunId.make(runId),
    latestRunCompletedAt: completedAt === null ? null : DateTime.makeUnsafe(completedAt),
    status: completedAt === null ? ("running" as const) : ("completed" as const),
    updatedAt,
  });

  it("changes only when another run finishes", () => {
    const quiet = [run("a", "2026-12-16T10:00:00.000Z"), run("b", null), run(null, null)];
    expect(latestRunEnd(quiet)).toBe("2026-12-16T10:00:00.000Z|a");
    expect(latestRunEnd([...quiet, run("c", null)])).toBe(latestRunEnd(quiet));
    expect(latestRunEnd([...quiet, run("b", "2026-12-16T11:00:00.000Z")])).toBe(
      "2026-12-16T11:00:00.000Z|b",
    );
    expect(latestRunEnd([])).toBeNull();
  });

  it("reads a finished run from a server that does not report when it finished", () => {
    const { latestRunCompletedAt: _omitted, ...finished } = run("a", "2026-12-16T10:00:00.000Z");
    expect(latestRunEnd([finished])).toBe("2026-12-16T09:00:00.000Z|a");
    const { latestRunCompletedAt: _running, ...running } = run("b", null);
    expect(latestRunEnd([running])).toBeNull();
  });
});

describe("overrideReceipts", () => {
  it("hides changes at or below the dismissed sequence and skips revisions without a change", () => {
    const items = [
      activity(entry(), { sequence: 9 }),
      activity(unchanged(), { sequence: 8 }),
      activity(entry(), { sequence: 5 }),
    ];
    expect(overrideReceipts(items, threadId, now, 5).map(({ sequence }) => sequence)).toEqual([9]);
    expect(overrideReceipts([], threadId, now)).toEqual([]);
  });

  it("dismisses through the newest receipt without moving back", () => {
    expect(dismissedThrough([{ sequence: 4 }, { sequence: 9 }], 2)).toBe(9);
    expect(dismissedThrough([], 6)).toBe(6);
  });

  it("remembers each thread's dismissal apart, never moving one back", () => {
    const seen = rememberDismissal({ "env-a:chat": 4 }, "env-b:chat", 2);
    expect(seen).toEqual({ "env-a:chat": 4, "env-b:chat": 2 });
    expect(rememberDismissal(seen, "env-a:chat", 3)).toBe(seen);
    expect(rememberDismissal(seen, "env-a:chat", 9)).toEqual({ "env-b:chat": 2, "env-a:chat": 9 });
  });

  it("drops the oldest thread's dismissal once it holds 300 threads", () => {
    let seen: Readonly<Record<string, number>> = {};
    for (let index = 0; index < 301; index++) seen = rememberDismissal(seen, `t${index}`, 1);
    expect(Object.keys(seen)).toHaveLength(300);
    expect(seen).not.toHaveProperty("t0");
    expect(seen).toHaveProperty("t300", 1);
  });
});

describe("moreInHistoryLabel", () => {
  it("counts the changes left out when the first page holds every unseen one", () => {
    expect(moreInHistoryLabel(4, 3, null)).toBe("1 more in History");
    expect(moreInHistoryLabel(6, 3, null)).toBe("3 more in History");
    expect(moreInHistoryLabel(3, 3, null)).toBeNull();
    expect(moreInHistoryLabel(2, 3, null)).toBeNull();
  });

  it("counts only what it knows of when every older change was dismissed", () => {
    // The older page holds sequences below 12, and the user dismissed through 11.
    expect(moreInHistoryLabel(3, 3, 12, 11)).toBeNull();
    expect(moreInHistoryLabel(4, 3, 12, 11)).toBe("1 more in History");
    expect(moreInHistoryLabel(4, 3, 5, 20)).toBe("1 more in History");
  });

  it("points at History without a count while an older page may hold an unseen change", () => {
    expect(moreInHistoryLabel(3, 3, 12, 10)).toBe("More in History");
    expect(moreInHistoryLabel(4, 3, 12)).toBe("More in History");
  });
});

describe("overrideActivityRefreshWindowMs", () => {
  it("batches run changes for the first page and leaves older pages reading at once", () => {
    expect(overrideActivityRefreshWindowMs({ input: {} })).toBe(2_000);
    expect(overrideActivityRefreshWindowMs({ input: { before: 7 } })).toBeUndefined();
  });
});
