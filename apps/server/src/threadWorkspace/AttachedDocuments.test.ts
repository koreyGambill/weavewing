import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { GroupProjection, ProjectId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as Config from "../config.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFiles from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Documents from "./AttachedDocuments.ts";
import * as Workspaces from "./ThreadWorkspace.ts";

const timestamp = "2026-12-18T00:00:00.000Z";
const thread = { threadId: "thread", environmentId: "local" };
const goal = "00000000-0000-4000-8000-000000000001";
const projection = Schema.decodeSync(GroupProjection)({
  sequence: 1,
  groups: [
    {
      id: goal,
      name: "Goal",
      kind: "goal",
      parentId: null,
      homeProject: { environmentId: "local", projectId: "work" },
      order: 0,
      notes: "",
      notesEditedAt: null,
      status: null,
      statusChangedAt: null,
      leadThread: null,
      briefRef: null,
      trackerLinks: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ],
  memberships: [
    {
      id: "00000000-0000-4000-8000-000000000002",
      groupId: goal,
      thread,
      relation: "member",
      order: 0,
      addedBy: { kind: "user" },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ],
});
const groupId = projection.groups[0]!.id;
const files = WorkspaceFiles.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      WorkspacePaths.layer,
      Layer.mock(KnownWorkspaces.KnownWorkspaces)({}),
      Layer.mock(WorkspaceEntries.WorkspaceEntries)({}),
    ),
  ),
);
const layer = Documents.layer.pipe(
  Layer.provide(Layer.mergeAll(files, Workspaces.layerTest)),
  Layer.provide(Config.ServerConfig.layerTest("/project", { prefix: "attached-documents-state-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect("recovers a complete pinned Markdown file with expanded headroom", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const projectId = ProjectId.make("work");
    const correction = "\nFinal correction: use <current> & café.\n";
    const body = "x".repeat(19549 - Buffer.byteLength(correction)) + correction;
    const filename = "décisions & notes.md";
    yield* fs.writeFileString(path.join(root, filename), body);
    const { select, recover } = yield* Documents.AttachedDocuments;
    const selection = {
      projection,
      thread: projection.memberships[0]!.thread,
      links: [
        {
          groupId,
          source: {
            kind: "project" as const,
            environmentId: projection.memberships[0]!.thread.environmentId,
            projectId,
            path: filename,
          },
          userPinned: true,
        },
      ],
      project: { id: projectId, root },
      summaries: new Map(),
      retained: [],
      recovery: true,
    };
    const ordinaryBudget = 8192 - 32;
    const expandedBudget = 32 * 1024 - 32;
    for (const sandboxPolicy of [
      { type: "readOnly", access: { type: "restricted", readableRoots: [] } },
      {
        type: "workspaceWrite",
        readOnlyAccess: { type: "restricted", readableRoots: ["relative"] },
      },
      { type: "externalSandbox" },
    ]) {
      const denied = yield* recover({
        ...selection,
        sandboxPolicy,
        bodyBudgetBytes: expandedBudget,
      });
      expect(denied.content).not.toContain("Final correction");
      expect(denied.receipts).toEqual([]);
    }
    for (const sandboxPolicy of [
      { type: "readOnly", access: { type: "fullAccess" } },
      { type: "workspaceWrite", readOnlyAccess: { type: "restricted", readableRoots: [root] } },
    ]) {
      const allowed = yield* recover({
        ...selection,
        sandboxPolicy,
        bodyBudgetBytes: expandedBudget,
      });
      expect(allowed.content).toContain("Final correction");
      expect(allowed.receipts).toHaveLength(1);
    }
    const ordinary = yield* select({ ...selection, bodyBudgetBytes: ordinaryBudget });
    expect(Documents.renderRecovery(ordinary, ordinaryBudget)).toContain('"status":"oversized"');
    const expanded = yield* select({ ...selection, bodyBudgetBytes: expandedBudget });
    const rendered = Documents.renderRecovery(expanded, expandedBudget);
    expect(expanded[0]?.text).toBe(body);
    expect(rendered).toContain("Final correction: use &lt;current&gt; &amp; café.");
    expect(Buffer.byteLength(rendered)).toBeLessThanOrEqual(expandedBudget);
    const automatic = yield* select({
      ...selection,
      links: selection.links.map((link) => ({ ...link, userPinned: false })),
      bodyBudgetBytes: expandedBudget,
    });
    expect(automatic[0]?.gap).toBe("oversized");
    yield* fs.writeFileString(path.join(root, filename), "r".repeat(10 * 1024));
    const reference = yield* select({
      ...selection,
      links: selection.links.map((link) => ({
        ...link,
        userPinned: false,
        choice: "reference",
      })),
      bodyBudgetBytes: ordinaryBudget,
    });
    expect(reference[0]).toMatchObject({ requested: "reference", delivery: "reference" });
    const revision = "sha256:08f93767f1d33c3ba6e60dd3dfe69a52a666c6649b0572d95af4fa6877b412f5";
    expect(reference[0]?.revision).toBe(revision);
    expect(reference[0]?.text).toBeUndefined();
    const referenceInput = {
      ...selection,
      links: selection.links.map((link) => ({
        ...link,
        userPinned: false,
        choice: "reference" as const,
      })),
      bodyBudgetBytes: ordinaryBudget,
    };
    const first = yield* recover(referenceInput);
    expect(first.receipts).toEqual([
      { documentId: reference[0]?.documentId, revision, mode: "reference" },
    ]);
    expect(first.content).not.toContain("r".repeat(20));
    const next = yield* recover({ ...referenceInput, retained: first.receipts });
    expect(next.content).toBe("");
    yield* fs.writeFileString(path.join(root, filename), "s".repeat(10 * 1024));
    const edited = yield* recover({ ...referenceInput, retained: first.receipts });
    expect(edited.receipts[0]?.revision).toBeDefined();
    expect(edited.receipts[0]?.revision).not.toBe(revision);
    yield* fs.writeFileString(path.join(root, filename), "t".repeat(1024 * 1024 + 1));
    const truncated = yield* recover(referenceInput);
    expect(truncated.content).toContain('"status":"oversized"');
    expect(truncated.receipts).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it("labels an escaped row that exceeds the envelope and keeps later rows", () => {
  const rendered = Documents.renderRecovery(
    [
      {
        documentId: "retained",
        groups: [groupId],
        requested: "full",
        delivery: "retained",
        revision: "prior",
      },
      {
        documentId: "large",
        groups: [groupId],
        requested: "full",
        delivery: "full",
        text: "é&".repeat(100),
      },
      {
        documentId: "later",
        groups: [groupId],
        requested: "full",
        delivery: "full",
        text: "Final correction",
      },
    ],
    450,
  );
  expect(rendered).not.toContain('"source":"retained"');
  expect(rendered).toContain('"source":"large"');
  expect(rendered).toContain('"status":"oversized"');
  expect(rendered).toContain("Final correction");
  expect(rendered).not.toContain("é&amp;");
  expect(Buffer.byteLength(rendered)).toBeLessThanOrEqual(450);
});
