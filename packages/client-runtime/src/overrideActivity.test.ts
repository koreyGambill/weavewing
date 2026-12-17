import {
  ProjectId,
  ThreadId,
  type ThreadRecordEntry,
  type ThreadRecordOverrideActivity,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { dismissedThrough, overrideReceipt, overrideReceipts } from "./overrideActivity.ts";

const threadId = ThreadId.make("thread-1");
const otherThread = ThreadId.make("thread-2");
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
      sourceThreadId: undefined,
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

  it("names the holding thread and project scope for another thread's override", () => {
    const scoped = entry({
      threadId: otherThread,
      scope: { kind: "project", projectId: ProjectId.make("project-1"), label: "weavewing" },
    });
    const receipt = overrideReceipt(activity(scoped), threadId, now);
    expect(receipt?.sourceThreadId).toBe(otherThread);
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
      sourceThreadId: otherThread,
      reason: "Priority release run needs the runners",
      until: "2026-12-17T12:00:00.000Z",
      undo: {
        kind: "retire",
        input: { threadId: otherThread, id: everywhere.id, expectedRevision: 1 },
      },
    });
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
});
