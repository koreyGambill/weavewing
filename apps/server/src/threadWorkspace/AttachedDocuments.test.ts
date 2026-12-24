import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  GroupId,
  GroupDocumentLinkId,
  GroupProjection,
  ProjectId,
  ThreadId,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as Config from "../config.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFiles from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Documents from "./AttachedDocuments.ts";
import * as ExternalRegistry from "./externalDocumentRegistry.ts";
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
      Layer.mock(KnownWorkspaces.KnownWorkspaces)({ assertContains: () => Effect.void }),
      Layer.mock(WorkspaceEntries.WorkspaceEntries)({}),
    ),
  ),
);
const layer = Documents.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(files, Workspaces.layerTest, ExternalRegistry.layer)),
  Layer.provideMerge(
    Config.ServerConfig.layerTest("/project", { prefix: "attached-documents-state-" }),
  ),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, "/home/weave-test")),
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
      { type: "workspaceWrite", writableRoots: [], networkAccess: false },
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

it.effect("recovers one external original by scope and follows replacement of its filename", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* Config.ServerConfig;
    const directory = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const platform = yield* HostProcess.Platform;
    const target = path.join(directory, "original.md");
    const neighbor = path.join(directory, "neighbor.md");
    const projectId = ProjectId.make("work");
    const member = projection.memberships[0]!;
    const { select, recover } = yield* Documents.AttachedDocuments;
    const locatorFor = Effect.fnUntraced(function* (folder: string, target: string) {
      const stat = yield* fs.stat(folder);
      return {
        path: target,
        directoryDevice: String(stat.dev),
        directoryInode: String(Option.getOrThrow(stat.ino)),
      };
    });
    yield* fs.writeFileString(target, "original body");
    yield* fs.writeFileString(neighbor, "neighbor body");
    const source = {
      kind: "external" as const,
      id: "opaque",
      environmentId: member.thread.environmentId,
      projectId,
      locator: yield* locatorFor(directory, target),
    };
    const link = { groupId, source, choice: "full" as const };
    const restricted = {
      type: "readOnly",
      access: { type: "restricted", readableRoots: [directory] },
    };
    const input = {
      projection,
      thread: member.thread,
      links: [link],
      project: { id: projectId, root: "/project" },
      retained: [],
      bodyBudgetBytes: 4096,
      sandboxPolicy:
        platform === "darwin"
          ? { type: "workspaceWrite", readOnlyAccess: { type: "fullAccess" } }
          : restricted,
    };
    expect(yield* select({ ...input, recovery: true })).toEqual([]);
    if (platform === "darwin")
      expect((yield* recover({ ...input, sandboxPolicy: restricted })).receipts).toEqual([]);
    for (const denied of [
      { ...input, sandboxPolicy: { type: "workspaceWrite" } },
      { ...input, project: { id: ProjectId.make("other"), root: "/project" } },
      { ...input, projection: { ...projection, memberships: [] } },
      { ...input, links: [{ ...link, choice: "detach" as const }] },
    ]) {
      expect((yield* recover(denied)).content).not.toContain("original body");
    }

    const first = yield* recover(input);
    expect(first.content).not.toContain(target);
    expect(first.content).not.toContain("neighbor body");
    if (platform !== "linux" && platform !== "darwin") {
      expect(first.receipts).toEqual([]);
      return;
    }
    expect(first.content).toContain("original body");
    const duplicate = { ...link, source: { ...source, id: "different-registration" } };
    const deduplicated = yield* recover({ ...input, links: [link, duplicate] });
    expect(deduplicated.receipts).toEqual(first.receipts);
    const referenceOnly = yield* recover({
      ...input,
      links: [{ ...link, userChoice: "reference" }, duplicate],
    });
    expect(referenceOnly.content).not.toContain("original body");
    expect(referenceOnly.receipts).toHaveLength(1);

    const laterThread = { ...member.thread, threadId: ThreadId.make("later") };
    const later = { ...member, thread: laterThread };
    for (const relation of ["watches", "member"] as const) {
      const delivery = yield* recover({
        ...input,
        thread: laterThread,
        projection: { ...projection, memberships: [{ ...later, relation }] },
      });
      expect(delivery.content.includes("original body")).toBe(relation === "member");
    }
    const replacement = path.join(directory, "replacement.md");
    yield* fs.writeFileString(replacement, "replacement body");
    yield* fs.rename(replacement, target);
    const second = yield* recover({ ...input, retained: first.receipts });
    expect(second.content).toContain("replacement body");
    expect(second.receipts[0]?.revision).not.toBe(first.receipts[0]?.revision);

    yield* fs.rename(target, replacement);
    yield* fs.symlink(neighbor, target);
    expect((yield* recover(input)).content).not.toContain("neighbor body");

    const files = yield* WorkspaceFiles.WorkspaceFileSystem;
    const home = path.join(directory, "home");
    const documents = path.join(config.baseDir, "documents");
    const document = path.join(documents, "design.md");
    const privateRecord = path.join(config.secretsDir, "private.md");
    const credential = path.join(documents, "credential.md");
    const settings = path.join(documents, "settings.md");
    const otherDocuments = path.join(home, ".weave", "documents");
    yield* fs.makeDirectory(documents);
    yield* fs.makeDirectory(config.secretsDir, { recursive: true });
    yield* fs.makeDirectory(otherDocuments, { recursive: true });
    yield* fs.writeFileString(document, "saved design body");
    yield* fs.writeFileString(privateRecord, "private body");
    yield* fs.writeFileString(credential, "private body");
    yield* fs.writeFileString(settings, "private body");
    yield* fs.symlink(credential, path.join(home, ".netrc"));
    yield* fs.symlink(settings, config.settingsPath);
    yield* fs.writeFileString(path.join(otherDocuments, "design.md"), "other server body");
    yield* fs.symlink(privateRecord, path.join(documents, "alias.md"));
    yield* fs.symlink(documents, path.join(directory, "alias"));
    const protectedPath = path.join(config.baseDir, "protected.md");
    yield* fs.writeFileString(protectedPath, "protected body");

    for (const [candidate, allowed] of [
      [document, true],
      [protectedPath, false],
      [privateRecord, false],
      [credential, false],
      [settings, false],
      [path.join(otherDocuments, "design.md"), false],
      [path.join(documents, "alias.md"), false],
      [path.join(directory, "alias", "design.md"), false],
    ] as const) {
      const inspected = yield* files
        .inspectHostMarkdown({ cwd: "/project", relativePath: candidate })
        .pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      expect(inspected?.path).toBe(allowed ? candidate : undefined);
      const locator = yield* locatorFor(path.dirname(candidate), candidate);
      const recovered = yield* recover({
        ...input,
        sandboxPolicy: { type: "dangerFullAccess" },
        links: [{ ...link, source: { ...source, locator } }],
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      expect(recovered.receipts).toHaveLength(allowed ? 1 : 0);
      if (allowed) expect(recovered.content).toContain("saved design body");
      else
        expect(recovered.content).not.toMatch(
          /(?:saved design|private|other server|protected) body/,
        );
    }

    yield* fs.rename(replacement, target);
    const newParent = path.join(directory, "new-parent");
    yield* fs.makeDirectory(newParent);
    expect(
      (yield* recover({
        ...input,
        links: [
          {
            ...link,
            source: { ...source, locator: yield* locatorFor(newParent, target) },
          },
        ],
      })).content,
    ).not.toContain("replacement body");
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps current summary receipts scoped to the supplying goal link", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const documents = yield* Documents.AttachedDocuments;
    const lock = yield* Semaphore.make(1);
    const root = yield* fs.makeTempDirectoryScoped();
    const project = { id: ProjectId.make("work"), root };
    const caller = projection.memberships[0]!.thread;
    const source = {
      kind: "project" as const,
      environmentId: caller.environmentId,
      projectId: project.id,
      path: "plan.md",
    };
    const file = path.join(root, source.path);
    yield* fs.writeFileString(file, "# Original");
    const link = {
      id: GroupDocumentLinkId.make("00000000-0000-4000-8000-000000000003"),
      revision: 1,
      choice: "summary" as const,
      source,
    };
    const other = GroupId.make("00000000-0000-4000-8000-000000000004");
    const group = { ...projection.groups[0]!, documentLinks: [link] };
    const scope = {
      ...projection,
      groups: [group, { ...group, id: other }],
      memberships: [projection.memberships[0]!, { ...projection.memberships[0]!, groupId: other }],
    };
    const input = {
      projection: scope,
      thread: caller,
      links: Documents.persistedLinks(scope, caller),
      project,
      retained: [],
      bodyBudgetBytes: 8192,
    };
    const missing = yield* documents.select(input);
    expect(missing.map(({ gap }) => gap)).toEqual(["missing", "missing"]);
    const referenceLink = { ...link, choice: "reference" as const };
    const referenceScope = {
      ...scope,
      groups: [{ ...group, documentLinks: [referenceLink] }, scope.groups[1]!],
    };
    const inspect = { ...input, projection: referenceScope, groupId, sandboxPolicy: undefined };
    const metadata = yield* documents.summaryMetadata(inspect);
    expect(metadata).toEqual([
      {
        ...referenceLink,
        sourceRevision: missing[0]!.revision,
        summaryRevision: 0,
        summaryStatus: "missing",
      },
    ]);
    const save = {
      thread: caller,
      project,
      sandboxPolicy: undefined,
      groupId,
      linkId: link.id,
      expectedRevision: 1,
      expectedSourceRevision: missing[0]!.revision!,
      expectedSummaryRevision: 0,
      summary: "A goal-specific summary",
      readProjection: Effect.succeed(referenceScope),
      withGroupMutationLock: lock.withPermit,
    };
    expect(yield* documents.saveSummary(save)).toEqual({
      status: "saved",
      sequence: scope.sequence,
      summaryRevision: 1,
    });
    expect(yield* documents.saveSummary(save)).toEqual({ status: "summary-changed" });
    const edited = { ...link, attachmentRevision: 1, revision: 2, userChoice: "summary" as const };
    expect(yield* documents.select({ ...input, links: [{ ...edited, groupId }] })).toMatchObject([
      { linkRevision: 2, text: save.summary },
    ]);
    const detached = { ...scope, groups: [{ ...group, documentLinks: [] }, scope.groups[1]!] };
    expect(yield* documents.summaryMetadata({ ...inspect, projection: detached })).toEqual([]);
    // A member of only the goal reads its initiative's documents, and cannot save summaries there.
    const throughGoal = {
      ...projection,
      groups: [
        { ...group, id: other, kind: "initiative" as const, parentId: null },
        { ...group, kind: "goal" as const, parentId: other, documentLinks: [] },
      ],
      memberships: [projection.memberships[0]!],
    };
    expect(
      yield* documents.summaryMetadata({ ...inspect, projection: throughGoal, groupId: other }),
    ).toMatchObject([{ id: link.id, sourceRevision: missing[0]!.revision }]);
    expect(
      yield* documents.saveSummary({
        ...save,
        groupId: other,
        readProjection: Effect.succeed(throughGoal),
      }),
    ).toEqual({ status: "unavailable-link" });
    expect(
      yield* documents.saveSummary({ ...save, readProjection: Effect.succeed(detached) }),
    ).toEqual({ status: "unavailable-link" });
    const replaced = { ...edited, attachmentRevision: 4, revision: 4 };
    expect(yield* documents.select({ ...input, links: [{ ...replaced, groupId }] })).toMatchObject([
      { gap: "missing" },
    ]);
    const first = yield* documents.recover(input);
    expect(first.content).toContain(save.summary);
    expect(first.content).toContain("missing summary");
    const retained = yield* documents.recover({ ...input, retained: first.receipts });
    expect(retained.content).toContain("missing summary");
    expect(retained.content).not.toContain(save.summary);

    const replacement = "Updated summary for the same original";
    expect(
      yield* documents.saveSummary({
        ...save,
        expectedSummaryRevision: 1,
        summary: replacement,
      }),
    ).toMatchObject({ status: "saved", summaryRevision: 2 });
    const refreshed = yield* documents.recover({ ...input, retained: first.receipts });
    expect(refreshed.content).toContain(replacement);
    const pinned = yield* documents.recover({
      ...input,
      links: [
        { ...link, groupId, userPinned: true },
        { ...link, groupId: other },
      ],
    });
    expect(pinned.content).toContain("# Original");
    expect(pinned.content).not.toContain(replacement);
    expect(pinned.content).not.toContain("missing summary");

    yield* fs.writeFileString(file, "# Revised");
    expect(yield* documents.saveSummary({ ...save, expectedSummaryRevision: 2 })).toEqual({
      status: "source-changed",
    });
    expect(yield* documents.summaryMetadata(inspect)).toMatchObject([
      { summaryRevision: 2, summaryStatus: "stale" },
    ]);
    const stale = yield* documents.recover({ ...input, retained: refreshed.receipts });
    expect(stale.content).toContain('"status":"stale"');
    expect(stale.content).toContain("missing summary");
    expect(stale.content).not.toContain(replacement);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("recovers a private external move snapshot only for its imported thread and link", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const registry = yield* ExternalRegistry.ExternalDocumentRegistry;
    const documents = yield* Documents.AttachedDocuments;
    const directory = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const target = path.join(directory, "original.md");
    const stat = yield* fs.stat(directory);
    const member = projection.memberships[0]!;
    const projectId = ProjectId.make("work");
    const linkId = GroupDocumentLinkId.make("00000000-0000-4000-8000-000000000010");
    const original = {
      kind: "external-reference" as const,
      environmentId: member.thread.environmentId,
      projectId,
      id: "00000000-0000-4000-8000-000000000011",
    };
    yield* fs.writeFileString(target, "# Original revision");
    yield* registry.save({
      source: original,
      groupId,
      linkId,
      locator: {
        path: target,
        directoryDevice: String(stat.dev),
        directoryInode: String(Option.getOrThrow(stat.ino)),
      },
    });
    const access = "authorized-workspace" as const;
    const request = {
      access,
      source: original,
      groupId,
      linkId,
      readAccess: Effect.succeed({ kind: "full" as const }),
    };
    expect(
      yield* registry.exportSnapshot({ ...request, access: "conversation-only" }),
    ).toBeUndefined();
    expect(yield* registry.exportSnapshot({ ...request, access: "denied" })).toBeUndefined();
    const snapshot = yield* registry.exportSnapshot(request);
    expect(snapshot).toBeDefined();
    if (snapshot === undefined) return;
    expect(JSON.stringify(snapshot)).not.toContain(target);

    const originalScope = {
      thread: member.thread,
      source: original,
      groupId,
      linkId,
      attachmentRevision: 1,
    };
    expect(yield* registry.importSnapshot({ access, scope: originalScope, snapshot })).toBe(
      "original",
    );
    yield* fs.writeFileString(target, "# New revision");
    expect(
      yield* registry.exportSnapshot({ ...request, expectedRevision: snapshot.revision }),
    ).toBeUndefined();
    expect(yield* registry.importSnapshot({ access, scope: originalScope, snapshot })).toBe(
      "conflict",
    );
    const newSnapshot = yield* registry.exportSnapshot(request);
    yield* fs.writeFileString(target, "x".repeat(32 * 1024 + 1));
    expect(yield* registry.exportSnapshot(request)).toBeUndefined();
    yield* fs.remove(target);
    expect(yield* registry.exportSnapshot(request)).toBeUndefined();

    const source = { ...original, id: "00000000-0000-4000-8000-000000000012" };
    const scope = { ...originalScope, source };
    expect(yield* registry.importSnapshot({ access: "denied", scope, snapshot })).toBe(
      "unavailable",
    );
    expect(
      yield* registry.importSnapshot({
        access,
        scope,
        snapshot: { ...snapshot, text: "tampered" },
      }),
    ).toBe("unavailable");
    expect(yield* registry.importSnapshot({ access, scope, snapshot })).toBe("copy");
    expect(yield* registry.importSnapshot({ access, scope, snapshot })).toBe("copy");
    expect(yield* registry.importSnapshot({ access, scope, snapshot: newSnapshot })).toBe(
      "conflict",
    );
    expect(yield* registry.resolve(source, groupId, linkId)).toBeUndefined();

    const link = {
      id: linkId,
      source,
      revision: 1,
      choice: "full" as const,
      groupId,
    };
    const group = { ...projection.groups[0]!, documentLinks: [link] };
    const input = {
      projection: { ...projection, groups: [group] },
      thread: member.thread,
      links: [link],
      project: { id: projectId, root: "/project" },
      retained: [],
      bodyBudgetBytes: 4096,
      sandboxPolicy: { type: "dangerFullAccess" },
    };
    const recovered = yield* documents.recover(input);
    expect(recovered.content).toContain("# Original revision");
    expect(recovered.content).toContain(snapshot.originalId);
    expect(recovered.content).not.toContain(target);
    expect(recovered.receipts[0]?.revision).toBe(snapshot.revision);

    const otherThread = { ...member.thread, threadId: ThreadId.make("other") };
    for (const denied of [
      { ...input, sandboxPolicy: undefined },
      {
        ...input,
        thread: otherThread,
        projection: { ...input.projection, memberships: [{ ...member, thread: otherThread }] },
      },
      { ...input, projection: { ...input.projection, groups: [{ ...group, documentLinks: [] }] } },
      {
        ...input,
        links: [{ ...link, revision: 2 }],
        projection: {
          ...input.projection,
          groups: [{ ...group, documentLinks: [{ ...link, revision: 2 }] }],
        },
      },
    ]) {
      expect((yield* documents.recover(denied)).content).not.toContain("# Original revision");
    }
  }).pipe(Effect.provide(layer)),
);
