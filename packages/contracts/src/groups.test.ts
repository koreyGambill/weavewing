import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { ScopedThreadRef } from "./environment.ts";
import {
  Group,
  GroupDispatchInput,
  GroupHistoryActor,
  ExternalGroupDocumentPath,
  GroupImportInput,
  GroupProjection,
  GroupTrackerLinkInput,
  MAX_GOAL_DECISIONS,
} from "./groups.ts";

const groupId = "b7791526-2ede-42c7-b157-7bc3f92b78cf";
const validDispatch = Schema.is(GroupDispatchInput);
const decodeGroup = Schema.decodeUnknownSync(Group);
const decodeProjection = Schema.decodeUnknownSync(GroupProjection);
const encodeActor = Schema.encodeSync(GroupHistoryActor);
const decodeActor = Schema.decodeUnknownSync(GroupHistoryActor);
const decodePreviousActor = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("user") }),
    Schema.Struct({ kind: Schema.Literal("thread"), ...ScopedThreadRef.fields }),
    Schema.Struct({ kind: Schema.Literal("system") }),
  ]),
);

it("accepts bounded tracker links with HTTP URLs", () => {
  const link = { id: groupId, tracker: "linear", key: "EX-1", target: "ticket" };
  const valid = Schema.is(GroupTrackerLinkInput);
  expect(valid({ ...link, url: "https://example.test/EX-1" })).toBe(true);
  expect(valid({ ...link, url: "http://example.test/EX-1" })).toBe(true);
  expect(valid({ ...link, url: "javascript:alert(1)" })).toBe(false);
  for (const field of ["tracker", "key", "title"] as const) {
    expect(valid({ ...link, [field]: "x".repeat(513) })).toBe(false);
  }
  expect(valid({ ...link, url: "https://example.test/" + "x".repeat(512) })).toBe(false);
});

it("writes an outside program so that clients which predate it still read the actor", () => {
  const program = { kind: "system", program: "Release bot" } as const;
  const written = encodeActor(program);
  expect(decodePreviousActor(written)).toEqual({ kind: "system" });
  expect(decodeActor(written)).toEqual(program);
});

it("bounds command and import sizes", () => {
  const validImport = Schema.is(GroupImportInput);
  const rename = { type: "group.rename", groupId, name: "x".repeat(512) };
  expect(validDispatch({ commandId: "rename", commands: [rename] })).toBe(true);
  expect(
    validDispatch({ commandId: "rename", commands: [{ ...rename, name: rename.name + "x" }] }),
  ).toBe(false);
  expect(
    validDispatch({
      commandId: "batch",
      commands: Array.from({ length: 501 }, () => ({ ...rename })),
    }),
  ).toBe(false);
  const group = { groupId, name: "Legacy", threadIds: [] };
  expect(validImport({ commandId: "import", groups: [group] })).toBe(true);
  expect(
    validImport({ commandId: "import", groups: Array.from({ length: 201 }, () => ({ ...group })) }),
  ).toBe(false);
  expect(
    validImport({
      commandId: "import",
      groups: [{ ...group, threadIds: Array(1_001).fill("thread") }],
    }),
  ).toBe(false);
  expect(
    validImport({
      commandId: "import",
      groups: Array.from({ length: 6 }, () => ({
        ...group,
        threadIds: Array(1_000).fill("thread"),
      })),
    }),
  ).toBe(false);
});

const baseGroup = {
  id: groupId,
  name: "Goal",
  parentId: null,
  homeProject: { environmentId: "env-1", projectId: "project-1" },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
it("keeps transferred verdicts outside local checks, including when IDs coincide", () => {
  const check = {
    id: groupId,
    version: 1,
    title: "Review",
    kind: "review",
    status: "passed",
    recordedBy: { kind: "user" },
    recordedAt: baseGroup.createdAt,
    withdrawn: false,
  };
  const snapshot = {
    sourceEnvironmentId: "env-2",
    sourceLabel: "Build machine",
    sourceGoalId: groupId,
    capturedAt: baseGroup.createdAt,
    checks: [check],
  };
  expect(() =>
    decodeGroup({
      ...baseGroup,
      sourceCheckSnapshots: Array.from({ length: 9 }, () => ({ ...snapshot })),
    }),
  ).toThrow();
  const arrived = decodeGroup({ ...baseGroup, sourceCheckSnapshots: [snapshot] });
  expect(arrived).not.toHaveProperty("checks");
  expect(arrived.sourceCheckSnapshots).toEqual([snapshot]);
  const local = decodeGroup({ ...arrived, checks: [{ ...check, status: "pending" }] });
  expect(local.checks?.[0]?.status).toBe("pending");
  expect(local.sourceCheckSnapshots?.[0]?.checks[0]?.status).toBe("passed");
  expect(decodeGroup(baseGroup)).not.toHaveProperty("sourceCheckSnapshots");
  for (const invalid of [
    { sourceLabel: "" },
    { checks: [] },
    { checks: Array.from({ length: 49 }, () => ({ ...check })) },
  ]) {
    expect(() =>
      decodeGroup({ ...baseGroup, sourceCheckSnapshots: [{ ...snapshot, ...invalid }] }),
    ).toThrow();
  }
});

it("decodes legacy and current group statuses and degrades unknown statuses to null", () => {
  for (const status of [
    null,
    "active",
    "paused",
    "blocked",
    "needs_you",
    "done",
    "dropped",
  ] as const) {
    expect(decodeGroup({ ...baseGroup, status }).status).toBe(status);
  }
  expect(decodeGroup({ ...baseGroup, status: "future_status" }).status).toBeNull();
  const projection = decodeProjection({
    sequence: 1,
    groups: [{ ...baseGroup, status: "future_status" }],
    memberships: [],
  });
  expect(projection.groups[0]?.status).toBeNull();
  expect(
    validDispatch({
      commandId: "bad-status",
      commands: [{ type: "group.set-status", groupId, status: "future_status" }],
    }),
  ).toBe(false);
});

it("carries a bounded goal status reason and accepts goals stored without one", () => {
  const stored = {
    id: groupId,
    name: "Goal",
    parentId: null,
    homeProject: { environmentId: "env-1", projectId: "project-1" },
    kind: "goal",
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: "blocked",
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  expect(decodeGroup(stored)).not.toHaveProperty("statusReason");
  expect(decodeGroup({ ...stored, statusReason: "Waiting on staging access" }).statusReason).toBe(
    "Waiting on staging access",
  );
  const setStatus = (reason?: string) =>
    validDispatch({
      commandId: "block",
      commands: [
        {
          type: "group.set-status",
          groupId,
          status: "blocked",
          ...(reason === undefined ? {} : { reason }),
        },
      ],
    });
  expect(setStatus()).toBe(true);
  expect(setStatus("Waiting on staging access")).toBe(true);
  expect(setStatus("   ")).toBe(false);
  expect(setStatus("x".repeat(281))).toBe(false);
});

it("accepts a scoped decision and requires an explicit base revision to change it", () => {
  const decision = {
    kind: "engineering",
    choice: "Check access on the server.",
    rationale: "A direct export bypasses the client.",
    decidedBy: "agent",
    source: { environmentId: "local", threadId: "export", questionRef: "Q12", messageId: "reply" },
  };
  const records = Array.from({ length: MAX_GOAL_DECISIONS }, (_, index) => ({
    ...decision,
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    version: 1,
    recordedBy: { kind: "user" },
    recordedAt: "2026-01-01T00:00:00.000Z",
    withdrawn: false,
  }));
  const validRecords = Schema.is(Group.fields.decisions);
  expect(validRecords(records)).toBe(true);
  expect(validRecords([...records, records[0]])).toBe(false);
  const command = {
    type: "group.record-decision",
    groupId,
    decisionId: groupId,
    expectedVersion: 0,
    decision,
  };
  const accepts = (change: unknown) => validDispatch({ commandId: "save", commands: [change] });
  expect(accepts(command)).toBe(true);
  expect(accepts({ ...command, expectedVersion: 2 })).toBe(true);
  expect(accepts({ ...command, expectedVersion: -1 })).toBe(false);
  expect(accepts({ ...command, expectedVersion: undefined })).toBe(false);
  expect(accepts({ ...command, decision: { ...decision, choice: " " } })).toBe(false);
  expect(accepts({ ...command, decision: { ...decision, kind: "permission" } })).toBe(false);
  expect(accepts({ ...command, decision: { ...decision, source: { questionRef: "Q12" } } })).toBe(
    false,
  );
  const withdraw = {
    type: "group.withdraw-decision",
    groupId,
    decisionId: groupId,
    expectedVersion: 1,
  };
  expect(accepts(withdraw)).toBe(true);
  expect(accepts({ ...withdraw, expectedVersion: 0 })).toBe(false);
});

it("accepts optional dated reports only against a specific completion", () => {
  const report = {
    kind: "install",
    summary: "Installed on review machine",
    revision: "v1",
    destination: "Laptop",
    url: "https://example.test/results",
  };
  const command = {
    type: "group.add-evidence",
    groupId,
    initiativeId: groupId,
    completionSequence: 8,
    report,
  };
  const accepts = (patch: object) =>
    validDispatch({ commandId: "evidence", commands: [{ ...command, ...patch }] });
  expect(accepts({})).toBe(true);
  expect(accepts({ completionSequence: 0 })).toBe(false);
  expect(accepts({ report: { ...report, summary: "" } })).toBe(false);
  expect(accepts({ report: { ...report, url: "javascript:alert(1)" } })).toBe(false);
  expect(accepts({ report: { ...report, kind: "verified" } })).toBe(false);
  expect(accepts({ report: { ...report, correctsSequence: 0 } })).toBe(false);
});

it("requires an explicit host Markdown path for external attachments", () => {
  const valid = Schema.is(ExternalGroupDocumentPath);
  expect(valid("/synthetic/Design.md")).toBe(true);
  expect(valid("~/Design.MD")).toBe(true);
  expect(valid("docs/Design.md")).toBe(false);
  expect(valid("https://example.test/Design.md")).toBe(false);
  expect(valid("/synthetic/Design.txt")).toBe(false);
});

it("still reads a goal whose daily check it does not understand", () => {
  const at = "2026-12-02T12:00:00.000Z";
  const keepChecking = {
    id: "watch",
    promise: "It stays fast.",
    look: "The nightly results",
    until: "2027-03-01",
    state: "quiet",
    since: "2026-12-02",
    answers: [],
    days: [],
    falseAlarms: [],
  };
  const goal = {
    id: groupId,
    name: "Goal",
    parentId: null,
    homeProject: { environmentId: "environment", projectId: "project" },
    kind: "goal",
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: "done",
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  };
  // One stored before checks had a version has the first one.
  expect(decodeGroup({ ...goal, keepChecking }).keepChecking).toEqual({
    ...keepChecking,
    revision: 0,
  });
  const later = decodeGroup({
    ...goal,
    keepChecking: { ...keepChecking, state: "from-a-later-version" },
  });
  expect(later.name).toBe("Goal");
  expect(later.keepChecking).toBeUndefined();
});
