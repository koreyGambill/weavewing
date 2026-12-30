// @effect-diagnostics nodeBuiltinImport:off - The fixture uses the persisted workspace filename.
import * as NodeCrypto from "node:crypto";
import { symlinksSupported } from "@weave/shared/testing/symlinks";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCryptoServices from "@effect/platform-node/NodeCrypto";
import { it, expect } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Config from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2, emptyProjection } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as TicketTracker from "../ticketTracker/TicketTracker.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFiles from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Documents from "./AttachedDocuments.ts";
import * as Workspaces from "./ThreadWorkspace.ts";
import * as Schema from "effect/Schema";
import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  GroupProjection,
  GroupDocumentLinkId,
} from "@weave/contracts";
import * as NodeAssert from "node:assert/strict";
import { test } from "vite-plus/test";
import { selectDocuments, type AuthorizedDocument } from "./documentSelection.ts";

const at = "2026-12-18T00:00:00.000Z";
const thread = { threadId: "thread", environmentId: "local" };
const foreign = { ...thread, environmentId: "remote" };
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
type Group = GroupProjection["groups"][number];

const decodeProjection = Schema.decodeUnknownSync(GroupProjection);

function fixture() {
  const group = (number: number, options: Record<string, unknown> = {}) => ({
    id: id(number),
    name: `Work ${number}`,
    kind: "goal",
    parentId: id(1),
    homeProject: { environmentId: "local", projectId: "work" },
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
    ...options,
  });
  const projection = decodeProjection({
    sequence: 1,
    groups: [
      group(1, { kind: "initiative", parentId: null }),
      group(2),
      group(3),
      group(4, { status: "paused" }),
      group(5, { status: "done" }),
      group(6, { kind: "group", parentId: null }),
      group(7, { leadThread: thread }),
    ],
    memberships: [
      [2, thread, "member"],
      [3, foreign, "member"],
      [4, thread, "member"],
      [5, thread, "member"],
      [6, thread, "member"],
      [7, thread, "watches"],
    ].map(([number, member, relation], i) => ({
      id: id(i + 20),
      groupId: id(Number(number)),
      thread: member,
      relation,
      order: 0,
      addedBy: { kind: "user" },
      createdAt: at,
      updatedAt: at,
    })),
  });
  const groups = projection.groups;
  const documents = new Map<string, AuthorizedDocument>([
    ["principles", { revision: "1", text: "Shared principles" }],
    [
      "design",
      {
        revision: "2",
        text: "Correction: admin only",
        summary: { revision: "2", text: "Admin only" },
      },
    ],
  ]);
  const links = groups.map(({ id }, index) => ({
    groupId: id,
    documentId: ["principles", "design", "sibling", "paused", "done", "plain", "watched"][index]!,
  }));
  const input = {
    projection,
    thread: projection.memberships[0]!.thread,
    links,
    documents,
    retained: [],
    bodyBudgetBytes: 100,
  };
  const updateGroup = (index: number, fields: Partial<Group>) => ({
    ...projection,
    groups: groups.map((group, i) => (i === index ? { ...group, ...fields } : group)),
  });
  return { input, groups, updateGroup };
}

test("only scoped members and their initiatives contribute; pause and explicit resume follow the current projection", () => {
  const { input, updateGroup } = fixture();
  const names = (overrides: Partial<typeof input> = {}) =>
    selectDocuments({ ...input, ...overrides }).map(({ documentId }) => documentId);
  NodeAssert.deepEqual(names(), ["design", "principles"]);
  NodeAssert.deepEqual(
    names({ thread: { ...input.thread, threadId: ThreadId.make("new-thread") } }),
    [],
  );
  NodeAssert.deepEqual(names({ projection: updateGroup(0, { status: "paused" }) }), []);
  NodeAssert.deepEqual(
    names({ projection: updateGroup(1, { status: "paused", userResumedAt: at }) }),
    [],
  );
  NodeAssert.deepEqual(
    names({
      projection: updateGroup(1, { status: "active", statusChangedAt: at, userResumedAt: at }),
    }),
    ["design", "principles"],
  );
  NodeAssert.deepEqual(
    names({
      projection: updateGroup(3, { status: "active", statusChangedAt: at, userResumedAt: at }),
    }),
    ["design", "paused", "principles"],
  );
});

test("duplicate links merge deterministically; detaching the last link leaves lookup only", () => {
  const { input, groups } = fixture();
  const links = [
    { groupId: groups[0]!.id, documentId: "design" },
    { groupId: groups[1]!.id, documentId: "design" },
  ];
  const selected = selectDocuments({ ...input, links });
  NodeAssert.equal(selected.length, 1);
  NodeAssert.deepEqual(
    selected[0]?.groups,
    links.map((link) => link.groupId),
  );
  NodeAssert.deepEqual(selectDocuments({ ...input, links: links.toReversed() }), selected);
  const userChoice = [
    { ...links[0]!, choice: "full" },
    { ...links[1]!, userChoice: "reference" },
  ] as const;
  const expected = [
    {
      documentId: "design",
      groups: selected[0]!.groups,
      revision: "2",
      requested: "reference",
      delivery: "reference",
    },
  ];
  NodeAssert.deepEqual(selectDocuments({ ...input, links: userChoice }), expected);
  NodeAssert.deepEqual(selectDocuments({ ...input, links: userChoice.toReversed() }), expected);
  NodeAssert.deepEqual(
    selectDocuments({ ...input, links: [{ ...userChoice[0], userPinned: true }, userChoice[1]] }),
    selected,
  );
  const detached = links.map((link) => ({ ...link, choice: "detach" as const }));
  NodeAssert.equal(selectDocuments({ ...input, links: [detached[0]!, links[1]!] }).length, 1);
  NodeAssert.deepEqual(selectDocuments({ ...input, links: detached }), []);
  NodeAssert.equal(input.documents.get("design")?.text, "Correction: admin only");
  NodeAssert.deepEqual(selectDocuments({ ...input, links: detached }), []);
  NodeAssert.deepEqual(
    selectDocuments({ ...input, links, projection: { ...input.projection, memberships: [] } }),
    [],
  );
});

test("explicit modes, pins and gaps preserve the revision and never substitute a stale summary", () => {
  const { input } = fixture();
  const link = input.links[1]!;
  const pick = (
    choice: "reference" | "summary" | "detach",
    userPinned = false,
    budget = 100,
    documents = input.documents,
  ) =>
    selectDocuments({
      ...input,
      documents,
      links: [{ ...link, choice, userPinned }],
      bodyBudgetBytes: budget,
    })[0];
  NodeAssert.equal(pick("reference")?.delivery, "reference");
  NodeAssert.equal(pick("reference")?.text, undefined);
  NodeAssert.equal(pick("summary")?.text, "Admin only");
  NodeAssert.equal(pick("summary", true)?.text, "Correction: admin only");
  NodeAssert.equal(pick("detach", true)?.delivery, "full");
  NodeAssert.equal(pick("summary", true, 10)?.gap, "oversized");
  NodeAssert.equal(pick("summary", false, 100, new Map())?.gap, "missing");
  const revised = new Map(input.documents);
  revised.set("design", { ...revised.get("design")!, revision: "3" });
  NodeAssert.equal(pick("summary", false, 100, revised)?.gap, "stale");
  revised.set("design", { revision: "3", text: "é" });
  NodeAssert.equal(pick("summary", false, 100, revised)?.gap, "missing");
  NodeAssert.equal(pick("summary", true, 1, revised)?.gap, "oversized");
});

test("session receipts suppress repeats but allow upgrades, changed revisions, and fresh sessions", () => {
  const { input } = fixture();
  const link = input.links[1]!;
  const pick = (mode: "reference" | "summary" | "full", revision: string) =>
    selectDocuments({
      ...input,
      links: [link],
      retained: [{ documentId: "design", mode, revision }],
    })[0];
  NodeAssert.equal(pick("full", "2")?.delivery, "retained");
  NodeAssert.equal(pick("full", "1")?.delivery, "full");
  NodeAssert.equal(pick("summary", "2")?.delivery, "full");
  NodeAssert.equal(pick("reference", "2")?.delivery, "full");
  NodeAssert.equal(selectDocuments(input)[0]?.delivery, "full");
  NodeAssert.equal(
    selectDocuments({
      ...input,
      links: [link],
      documents: new Map(),
      retained: [{ documentId: "design", mode: "full", revision: "2" }],
    })[0]?.gap,
    "missing",
  );
});

test("pins receive the shared body budget first and an oversized body leaves room for another", () => {
  const { input } = fixture();
  const links = [input.links[1]!, { ...input.links[0]!, userPinned: true }];
  const budgeted = (bodyBudgetBytes: number) =>
    selectDocuments({ ...input, links, bodyBudgetBytes });
  NodeAssert.deepEqual(
    budgeted(22).map((entry) => [entry.documentId, entry.delivery, entry.gap]),
    [
      ["principles", "full", undefined],
      ["design", undefined, "oversized"],
    ],
  );
  const documents = new Map(input.documents);
  documents.set("principles", { revision: "1", text: "x".repeat(23) });
  NodeAssert.equal(
    selectDocuments({ ...input, documents, links, bodyBudgetBytes: 22 })[1]?.delivery,
    "full",
  );
});

it.effect(
  "resolves authorized local Markdown and saved same-thread artifacts within projected scope",
  () =>
    Effect.gen(function* () {
      const { input, groups } = fixture();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "attached-documents-" });
      const repo = path.join(root, "repo");
      const config = Config.ServerConfig.layerTest(repo, path.join(root, "state"));
      yield* fs.makeDirectory(repo);
      const projectId = ProjectId.make("work");
      const { threadId } = input.thread;
      const providerInstanceId = ProviderInstanceId.make("claudeAgent");
      const projection = emptyProjection({
        id: EventId.make("created"),
        type: "thread.created",
        threadId,
        occurredAt: DateTime.makeUnsafe(at),
        payload: {
          id: threadId,
          createdBy: "user",
          creationSource: "web",
          projectId,
          title: "Fixture",
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "default" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: DateTime.makeUnsafe(at),
          updatedAt: DateTime.makeUnsafe(at),
          archivedAt: null,
          deletedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
        },
      });
      const files = WorkspaceFiles.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            WorkspacePaths.layer,
            Layer.mock(KnownWorkspaces.KnownWorkspaces)({}),
            Layer.mock(WorkspaceEntries.WorkspaceEntries)({}),
          ),
        ),
      );
      const workspaces = Workspaces.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ProjectionStoreV2)({
              getThreadHome: (id) => Effect.succeed({ id }),
              hasProfiles: Effect.succeed(false),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () => Effect.succeed(projection),
            }),
            Layer.mock(TicketTracker.TicketTracker)({}),
            Layer.mock(ThreadManagement.ThreadManagementService)({}),
          ),
        ),
      );
      const services = yield* Layer.build(
        Documents.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(files, workspaces)),
          Layer.provideMerge(config),
        ),
      );
      const { select, saveSummary } = yield* Documents.AttachedDocuments.pipe(
        Effect.provide(services),
      );
      const serverConfig = yield* Config.ServerConfig.pipe(Effect.provide(services));
      const workspaceDir = path.join(serverConfig.stateDir, "thread-workspaces");
      yield* fs.makeDirectory(workspaceDir, { recursive: true });
      const persistedPath = path.join(
        workspaceDir,
        NodeCrypto.createHash("sha256").update(threadId).digest("hex") + ".json",
      );
      const persisted = JSON.stringify({
        formatVersion: 3,
        workspace: {
          ...Workspaces.emptyWorkspace(threadId),
          artifacts: [
            {
              id: "design",
              title: "Design",
              format: "markdown",
              versions: [1, 2].map((version) => ({
                version,
                title: "Design",
                format: "markdown",
                content: `Version ${version}`,
                questions: [],
                answers: {},
                createdAt: at,
              })),
            },
          ],
        },
      });
      yield* fs.writeFileString(persistedPath, persisted);
      yield* fs.writeFileString(path.join(repo, "plan.md"), "Plan");
      yield* fs.writeFileString(path.join(root, "outside.md"), "Outside");
      if (symlinksSupported) {
        yield* fs.symlink(path.join(root, "outside.md"), path.join(repo, "escape.md"));
      }
      const project = { id: projectId, root: repo };
      const local = {
        kind: "project",
        environmentId: input.thread.environmentId,
        projectId,
        path: "plan.md",
      } as const;
      const artifact = { kind: "artifact", thread: input.thread, id: "design" } as const;
      const goal = groups[1]!.id;
      const result = yield* select({
        ...input,
        project,
        links: [
          { groupId: goal, source: local },
          { groupId: groups[0]!.id, source: local, choice: "reference" },
          { groupId: goal, source: artifact },
          { groupId: goal, source: { ...local, path: "escape.md" } },
          { groupId: goal, source: { ...local, path: "../outside.md" } },
          { groupId: goal, source: { ...local, path: path.join(root, "outside.md") } },
          {
            groupId: goal,
            source: { ...artifact, thread: input.projection.memberships[1]!.thread },
          },
          { groupId: groups[2]!.id, source: { ...artifact, id: "sibling" } },
        ],
      });
      const selected = result.find((entry) => entry.text === "Plan")!;
      expect(selected).toMatchObject({ source: local, groups: [groups[0]!.id, goal] });
      expect(result.find((entry) => entry.text === "Version 2")).toMatchObject({
        source: artifact,
      });
      expect(result.filter((entry) => entry.gap === "missing")).toHaveLength(4);
      expect(result.filter((entry) => entry.gap)).toEqual(
        result.filter((entry) => entry.source === undefined),
      );
      const artifactLink = {
        id: GroupDocumentLinkId.make(id(90)),
        revision: 1,
        choice: "summary" as const,
        source: artifact,
      };
      const artifactScope = {
        ...input.projection,
        groups: input.projection.groups.map((group) =>
          group.id === goal ? { ...group, documentLinks: [artifactLink] } : group,
        ),
      };
      const scope = yield* Ref.make<GroupProjection>(artifactScope);
      const lock = yield* Semaphore.make(1);
      const save = {
        thread: input.thread,
        project,
        sandboxPolicy: undefined,
        groupId: goal,
        linkId: artifactLink.id,
        expectedRevision: artifactLink.revision,
        expectedSourceRevision: result.find((entry) => entry.text === "Version 2")!.revision!,
        expectedSummaryRevision: 0,
        summary: "Current artifact summary",
        readProjection: Ref.get(scope),
        withGroupMutationLock: lock.withPermit,
      };
      expect(
        yield* saveSummary({
          ...save,
          withGroupMutationLock: (write) =>
            lock.withPermit(Ref.set(scope, input.projection).pipe(Effect.andThen(write))),
        }),
      ).toEqual({ status: "unavailable-link" });
      yield* Ref.set(scope, artifactScope);
      expect(yield* saveSummary(save)).toMatchObject({ status: "saved", summaryRevision: 1 });
      expect(
        yield* select({
          ...input,
          projection: artifactScope,
          project,
          links: Documents.persistedLinks(artifactScope, input.thread),
        }),
      ).toMatchObject([{ text: save.summary, delivery: "summary" }]);
      expect(yield* fs.readFileString(persistedPath)).toBe(persisted);
      yield* fs.writeFileString(path.join(repo, "plan.md"), "Correction");
      const revised = yield* select({
        ...input,
        project,
        links: [{ groupId: goal, source: local, choice: "full", userChoice: "summary" }],
      });
      expect(revised[0]).toMatchObject({ gap: "missing", requested: "summary", source: local });
      expect(revised[0]?.revision).not.toBe(selected.revision);
      expect(revised[0]?.text).toBeUndefined();
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoServices.layer)),
      Effect.scoped,
    ),
);
