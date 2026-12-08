import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  ThreadId,
  XwingEnvironmentId,
  type OrchestrationV2ServerCommand,
  type XwingEnvironmentSummary,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as Discovery from "./DevelopmentEnvironmentDiscovery.ts";

const id = ThreadId.make("discovery-root");
const childId = ThreadId.make("discovery-child");
const envId = XwingEnvironmentId.make("0123abcd");
const now = DateTime.makeUnsafe("2026-11-09T00:00:00Z");
const decodeThread = Schema.decodeSync(OrchestrationV2AppThread);
const decodeProviderThread = Schema.decodeSync(OrchestrationV2ProviderThread);
const thread = (threadId = id, parentThreadId: ThreadId | null = null) =>
  decodeThread({
    id: threadId,
    createdBy: "user",
    creationSource: "web",
    projectId: "project",
    title: "Scratch",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: id,
      parentThreadId,
      relationshipToParent: parentThreadId ? "subagent" : null,
    },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
  });
const providerThread = (threadId: ThreadId, driver: string, nativeId: string) =>
  decodeProviderThread({
    id: `provider-${threadId}`,
    driver,
    providerInstanceId: driver,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  });

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "weave-discovery-" }),
  );
  const source = `${root}/source`;
  const checkout = `${root}/env/repo`;
  yield* fs.makeDirectory(source);
  const run = (cwd: string, args: readonly string[]) =>
    git.execute({
      cwd,
      operation: "test",
      args: [
        "-c",
        "user.name=Weave",
        "-c",
        "user.email=weave@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
    });
  yield* run(source, ["init", "--initial-branch=main"]);
  yield* run(source, ["commit", "--allow-empty", "-m", "initial"]);
  yield* run(source, ["worktree", "add", "-b", "work", checkout]);
  const environment: XwingEnvironmentSummary = {
    id: envId,
    number: 1,
    name: "work",
    status: "active",
    rootPath: `${root}/env`,
    createdAt: "now",
    updatedAt: "now",
    repositories: [
      { name: "repo", sourcePath: source, path: checkout, branch: "work", present: true },
    ],
  };
  yield* fs.makeDirectory(`${root}/env/.xwing-state`);
  yield* fs.writeFileString(
    `${root}/env/.xwing-state/events.jsonl`,
    [
      { type: "environment.created", agent: { harness: "claude-code", session: "child-native" } },
      { type: "agent.session", agent: { harness: "codex", session: "root-native" } },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n"),
  );
  return { fs, run, root, source, checkout, environment };
});

const testLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "discovery-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect(
  "links descendant sessions to their thread and ancestors, matching the harness and avoiding duplicate events",
  () =>
    Effect.gen(function* () {
      const { environment, checkout } = yield* fixture;
      const commands: OrchestrationV2ServerCommand[] = [];
      const threads = new Map([
        [id, thread()],
        [childId, thread(childId, id)],
      ]);
      const providers = new Map([
        [id, [providerThread(id, "codex", "root-native")]],
        [childId, [providerThread(childId, "claudeAgent", "child-native")]],
      ]);
      let catalogReads = 0;
      const service = yield* Discovery.make().pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThread: (threadId) => Effect.succeed(threads.get(threadId)!),
              getShellSnapshot: () =>
                Effect.succeed({
                  schemaVersion: 2,
                  snapshotSequence: 0,
                  threads: [],
                  archivedThreads: [],
                }),
              listAppOwnedChildThreadIds: (threadId) =>
                Effect.succeed(threadId === id ? [childId] : []),
              getThreadRecords: (threadId) =>
                Effect.succeed({
                  thread: threads.get(threadId)!,
                  providerThreads: providers.get(threadId)!,
                  runs: [],
                  attempts: [],
                  nodes: [],
                  subagents: [],
                  providerSessions: [],
                  providerTurns: [],
                  runtimeRequests: [],
                  messages: [],
                  plans: [],
                  turnItems: [],
                  checkpointScopes: [],
                  checkpoints: [],
                  contextHandoffs: [],
                  contextTransfers: [],
                  visibleTurnItems: [],
                  updatedAt: now,
                }),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              dispatch: (command) =>
                Effect.sync(() => {
                  commands.push(command);
                  if (command.type === "thread.metadata.update")
                    threads.set(command.threadId, {
                      ...threads.get(command.threadId)!,
                      linkedDevelopmentEnvironments: command.linkDevelopmentEnvironments?.map(
                        (link) => ({ ...link, selectedAt: now }),
                      ),
                    });
                  return { sequence: 1, storedEvents: [] };
                }),
            }),
            Layer.mock(XwingEnvironments.XwingEnvironments)({
              list: () =>
                Effect.sync(() => {
                  catalogReads++;
                  return [environment];
                }),
            }),
          ),
        ),
      );
      yield* service.refresh(childId);
      assert.deepEqual(
        commands.map((command) =>
          command.type === "thread.metadata.update"
            ? [
                command.threadId,
                command.linkDevelopmentEnvironments?.map((link) => link.checkoutPath),
              ]
            : [],
        ),
        [
          [childId, [checkout]],
          [id, [checkout]],
        ],
      );
      const beforeRoots = catalogReads;
      assert.deepEqual(yield* service.writableRoots(id, null), [checkout]);
      assert.equal(catalogReads, beforeRoots);
      yield* service.refresh(id);
      assert.equal(commands.length, 2);
      threads.set(id, thread());
      threads.set(childId, thread(childId, id));
      providers.set(childId, [providerThread(childId, "codex", "child-native")]);
      yield* service.refresh(childId);
      assert.equal(commands.length, 2);
      providers.set(id, []);
      providers.set(childId, []);
      const count = catalogReads;
      yield* service.refresh(id);
      assert.equal(catalogReads, count);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("grants worktree files without granting any Git metadata", () =>
  Effect.gen(function* () {
    const { fs, run, environment, root, source, checkout } = yield* fixture;
    const weaveCheckout = `${root}/weave-worktree`;
    yield* run(source, ["worktree", "add", "-b", "weave", weaveCheckout]);
    const other = `${root}/other`;
    yield* fs.makeDirectory(other);
    yield* run(other, ["init", "--initial-branch=main"]);
    const escaped = `${root}/env/escape`;
    yield* fs.symlink(other, escaped);
    const linked = {
      ...thread(),
      worktreePath: weaveCheckout,
      linkedDevelopmentEnvironments: [
        {
          xwingEnvironmentId: envId,
          repositorySource: source,
          checkoutPath: checkout,
          number: 1,
          name: "work",
          selectedAt: now,
        },
      ],
    };
    const catalog = {
      ...environment,
      repositories: [
        ...environment.repositories,
        { name: "escape", sourcePath: other, path: escaped, branch: "main", present: true },
        {
          name: "outside",
          sourcePath: source,
          path: weaveCheckout,
          branch: "weave",
          present: true,
        },
        {
          name: "mismatch",
          sourcePath: source,
          path: `${root}/env/unrelated`,
          branch: "main",
          present: true,
        },
      ],
    };
    yield* fs.makeDirectory(`${root}/env/unrelated`);
    yield* run(`${root}/env/unrelated`, ["init", "--initial-branch=main"]);
    const service = yield* Discovery.make().pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(linked),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({}),
          Layer.mock(XwingEnvironments.XwingEnvironments)({
            list: () => Effect.succeed([catalog]),
          }),
        ),
      ),
    );
    assert.deepEqual(yield* service.writableRoots(id, weaveCheckout), [checkout]);
    assert.deepEqual(yield* service.writableRoots(id, other), [checkout]);
    const metadata = `${source}/.git/worktrees/repo`;
    const outsideMetadata = `${root}/outside-metadata`;
    yield* fs.rename(metadata, outsideMetadata);
    yield* fs.writeFileString(`${outsideMetadata}/commondir`, `${source}/.git\n`);
    yield* fs.symlink(outsideMetadata, metadata);
    assert.deepEqual(yield* service.writableRoots(id, null), []);
    yield* fs.remove(checkout, { recursive: true });
    assert.deepEqual(yield* service.writableRoots(id, null), []);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
