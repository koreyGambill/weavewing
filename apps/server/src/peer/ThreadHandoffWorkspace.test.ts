// @effect-diagnostics nodeBuiltinImport:off -- the test computes the sha256 a sender would declare.
import * as NodeCrypto from "node:crypto";

import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  EventId,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
  TurnItemId,
  WorktreeMcpFailure,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as WorktreeMcpService from "../mcp/WorktreeMcpService.ts";
import * as MonitoringDialogue from "../monitoring/MonitoringDialogue.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import { importedMessageEvents } from "../orchestration-v2/importedHistory.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ContextRecords from "../threadInsights/ContextRecords.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as EvidenceTransfer from "./EvidenceTransfer.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";
import * as WorkspaceTransfer from "./WorkspaceTransfer.ts";

const now = "2026-11-30T10:00:00.000Z";
const provider = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("example");
const sourceThreadId = ThreadId.make("thread:on-laptop");
const laptop = descriptorOf("laptop", "Laptop", { threadHandoffWorkspace: true });
const workspaceCapable = descriptorOf("box", "Box", { threadHandoffWorkspace: true });
const olderBox = descriptorOf("box", "Box");

const layerGit = WorkspaceTransfer.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-handoff-git-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "ThreadHandoff.test", cwd, args });
    return result.stdout.trim();
  });

const write = (file: string, contents: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, contents);
  });

/**
 * Two machines with their own home folders and clones of one origin. The laptop's clone has an
 * unpushed commit on `feature` and uncommitted edits; each home has evidence for `weavewing/pc`.
 */
const makeMachines = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-workspace-" }),
  );
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  const configure = (cwd: string) =>
    Effect.gen(function* () {
      yield* git(cwd, "config", "user.email", "test@example.com");
      yield* git(cwd, "config", "user.name", "Test");
      yield* git(cwd, "config", "commit.gpgsign", "false");
    });
  yield* git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  yield* git(root, "init", "--quiet", "--initial-branch=main", seed);
  yield* configure(seed);
  yield* write(path.join(seed, "README.md"), "hello\n");
  yield* git(seed, "add", "--all");
  yield* git(seed, "commit", "--quiet", "--no-verify", "-m", "initial");
  yield* git(seed, "remote", "add", "origin", origin);
  yield* git(seed, "push", "--quiet", "origin", "main");
  const clone = (name: string) =>
    Effect.gen(function* () {
      const cwd = path.join(root, name, "repo");
      yield* git(root, "clone", "--quiet", origin, cwd);
      yield* configure(cwd);
      return cwd;
    });
  const laptopRepo = yield* clone("laptop");
  const boxRepo = yield* clone("box");
  yield* git(laptopRepo, "switch", "--quiet", "-c", "feature");
  yield* write(path.join(laptopRepo, "feature.txt"), "unpushed\n");
  yield* git(laptopRepo, "add", "--all");
  yield* git(laptopRepo, "commit", "--quiet", "--no-verify", "-m", "unpushed work");
  yield* write(path.join(laptopRepo, "README.md"), "hello, edited\n");
  yield* write(path.join(laptopRepo, "untracked.txt"), "untracked\n");

  const laptopHome = path.join(root, "laptop", "home");
  const boxHome = path.join(root, "box", "home");
  const laptopEvidence = path.join(laptopHome, "evidence", "weavewing", "pc");
  yield* write(path.join(laptopEvidence, "lead-verification.md"), "verified on the laptop\n");
  yield* write(path.join(laptopEvidence, "README.md"), "the laptop's notes\n");
  yield* write(path.join(laptopEvidence, "statev2.sqlite"), "real user data\n");
  yield* write(path.join(laptopEvidence, "Weavewing.app", "Contents", "Info.plist"), "signed\n");
  yield* fileSystem.writeFile(path.join(laptopEvidence, "recording.mov"), new Uint8Array(0));
  yield* fileSystem.truncate(
    path.join(laptopEvidence, "recording.mov"),
    EvidenceTransfer.EVIDENCE_FILE_MAX_BYTES + 1,
  );
  yield* write(path.join(boxHome, "evidence", "weavewing", "pc", "README.md"), "the box's notes\n");
  return { root, laptopRepo, boxRepo, laptopHome, boxHome };
});

type Machines = Effect.Success<typeof makeMachines>;

const projectAt = (workspaceRoot: string) => ({
  id: projectId,
  title: "Example",
  workspaceRoot,
  defaultModelSelection: { instanceId: provider, model: "gpt-5.4" },
  scripts: [],
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
});

const identityMocks = (workspaceRoot: string) =>
  Layer.mergeAll(
    Layer.mock(ProjectService.ProjectService)({
      getById: () => Effect.succeedSome(projectAt(workspaceRoot)),
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: () =>
        Effect.succeed({
          canonicalKey: "example.com/acme/app",
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: "https://example.com/acme/app.git",
          },
        }),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({ getTranscriptByteFloor: () => Effect.succeed(0) }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      worktreeProvider: Effect.succeed("xwing"),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed([
        {
          instanceId: provider,
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
        } as ServerProvider,
      ]),
    }),
  );

/** A machine's event store and projections, with thread reads served from them. */
const layerThreads = (dispatched: Array<OrchestrationV2ServerCommand> = []) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      return Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) => projections.getThreadShell(id).pipe(Effect.orDie),
        getThreadSnapshot: (id) => projections.getThreadSnapshot(id).pipe(Effect.orDie),
        ensureLegacyTranscript: () => Effect.void,
        dispatch: (command) =>
          Effect.sync(() => {
            dispatched.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
      });
    }),
  ).pipe(
    Layer.provideMerge(EventSink.layer),
    Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
    Layer.provide(Sqlite.layerMemory),
  );

/**
 * Stands in for Xwing: a plain `git worktree add` on the planned branch, then the real restore.
 * Binding the thread is `launchIntoXwingEnvironment`'s own concern and is tested beside it.
 */
const fakeXwing = (machines: Machines, launches: Array<{ branch: string; worktreePath: string }>) =>
  Layer.effect(
    WorktreeMcpService.WorktreeMcpService,
    Effect.gen(function* () {
      const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const path = yield* Path.Path;
      return WorktreeMcpService.WorktreeMcpService.of({
        launchIntoXwingEnvironment: (
          input: Parameters<
            WorktreeMcpService.WorktreeMcpService["Service"]["launchIntoXwingEnvironment"]
          >[0],
        ) =>
          Effect.gen(function* () {
            const worktreePath = path.join(machines.root, "box", "envs", "1", "repo");
            yield* driver.execute({
              operation: "ThreadHandoff.test.xwing",
              cwd: machines.boxRepo,
              args: [
                "worktree",
                "add",
                "--quiet",
                "-b",
                input.branch,
                worktreePath,
                input.baseCommit,
              ],
            });
            if (input.restoreSnapshot !== undefined) {
              yield* transfer.restoreSnapshot({ worktreePath, snapshot: input.restoreSnapshot });
            }
            launches.push({ branch: input.branch, worktreePath });
            return {
              worktreePath,
              branch: input.branch,
              xwingEnvironmentId: "1",
              dispatched: { sequence: 1, storedEvents: [] },
            };
          }).pipe(
            Effect.mapError(
              () =>
                new WorktreeMcpFailure({
                  code: "operation_failed",
                  message: "Unable to create the Xwing environment.",
                }),
            ),
          ),
      } as unknown as WorktreeMcpService.WorktreeMcpService["Service"]);
    }),
  );

/** The destination machine: the real thread toolkit on `/mcp` and the real upload route. */
const serveBox = (
  machines: Machines,
  descriptor: ExecutionEnvironmentDescriptor,
  launches: Array<{ branch: string; worktreePath: string }>,
) =>
  Effect.gen(function* () {
    const box = yield* Layer.build(
      ThreadHandoff.layer.pipe(
        Layer.provideMerge(layerThreads()),
        Layer.provideMerge(
          HandoffBlobs.layer.pipe(
            Layer.provide(AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer))),
          ),
        ),
        Layer.provide(fakeXwing(machines, launches)),
        Layer.provide(EvidenceTransfer.layer),
        Layer.provideMerge(layerGit),
        Layer.provide(identityMocks(machines.boxRepo)),
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(PeerLinks.PeerLinks)({}),
            Layer.mock(PeerMcpClient.PeerMcpClient)({}),
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(descriptor.environmentId),
              getDescriptor: Effect.succeed(descriptor),
            }),
            FetchHttpClient.layer,
          ),
        ),
        Layer.provide(Layer.succeed(HostProcess.HomeDirectory, machines.boxHome)),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-handoff-box-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
        Layer.fresh,
      ),
    );
    const tools = McpHttpServer.layerThreadToolkit.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ContextRecords.ContextRecords)({}),
          Layer.mock(ThreadSearch.ThreadSearch)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(MonitoringDialogue.MonitoringDialogue)({}),
          Layer.mock(NotificationService.NotificationService)({}),
        ),
      ),
      Layer.provide(Layer.succeedContext(box)),
    );
    const routes = ServerHttp.layerHandoffBlobUploadRoute.pipe(
      Layer.provide(Layer.succeedContext(box)),
    );
    // The upload route reads the service per request, from the server's own context.
    const peer = yield* servePeer(descriptor, tools, routes).pipe(
      Effect.provideService(HandoffBlobs.HandoffBlobs, Context.get(box, HandoffBlobs.HandoffBlobs)),
    );
    return { peer, box };
  });

/** A laptop thread in its own checkout whose agent wrote evidence and edited another environment. */
const sourceThreadEvents = (machines: Machines) => {
  const at = DateTime.makeUnsafe(now);
  const thread: OrchestrationV2AppThread = {
    id: sourceThreadId,
    projectId,
    title: "Ship the handoff",
    providerInstanceId: provider,
    modelSelection: { instanceId: provider, model: "gpt-5.4" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: "feature",
    worktreePath: machines.laptopRepo,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: sourceThreadId },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "server",
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  const toolItem = (ordinal: number) => ({
    id: TurnItemId.make(`tool:${ordinal}`),
    threadId: sourceThreadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  });
  return [
    {
      id: EventId.make("laptop:created"),
      type: "thread.created" as const,
      threadId: sourceThreadId,
      providerInstanceId: provider,
      occurredAt: at,
      payload: thread,
    },
    ...importedMessageEvents({
      prefix: "laptop",
      threadId: sourceThreadId,
      index: 0,
      message: { role: "user", text: "Record the verification", createdAt: now },
    }),
    {
      id: EventId.make("laptop:command"),
      type: "turn-item.updated" as const,
      threadId: sourceThreadId,
      occurredAt: at,
      payload: {
        ...toolItem(2),
        type: "command_execution" as const,
        input: "tee ~/evidence/weavewing/pc/lead-verification.md < results.txt",
      },
    },
    {
      id: EventId.make("laptop:edit"),
      type: "turn-item.updated" as const,
      threadId: sourceThreadId,
      occurredAt: at,
      payload: {
        ...toolItem(3),
        type: "file_change" as const,
        fileName: `${machines.laptopHome}/.xwing/envs/2064/weavewing/apps/web/src/main.tsx`,
      },
    },
    ...importedMessageEvents({
      prefix: "laptop",
      threadId: sourceThreadId,
      index: 3,
      message: { role: "assistant", text: "Verified and recorded.", createdAt: now },
    }),
  ];
};

/** The laptop: its own threads and evidence, linked to `peer` at `access`. */
const laptopHandoff = (
  machines: Machines,
  peer: Effect.Success<ReturnType<typeof servePeer>>,
  access: "full-access" | "auto",
  dispatched: Array<OrchestrationV2ServerCommand>,
  destination: EnvironmentId = workspaceCapable.environmentId,
) =>
  Effect.gen(function* () {
    const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
    yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), peer, access);
    const context = yield* Layer.build(
      ThreadHandoff.layer.pipe(
        Layer.provideMerge(layerThreads(dispatched)),
        Layer.provide(EvidenceTransfer.layer),
        Layer.provideMerge(layerGit),
        Layer.provide(identityMocks(machines.laptopRepo)),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(PeerLinks.PeerLinks, Context.get(linking, PeerLinks.PeerLinks)),
            Layer.succeed(
              PeerMcpClient.PeerMcpClient,
              Context.get(linking, PeerMcpClient.PeerMcpClient),
            ),
            Layer.succeed(
              ServerEnvironment.ServerEnvironment,
              Context.get(linking, ServerEnvironment.ServerEnvironment),
            ),
            Layer.mock(HandoffBlobs.HandoffBlobs)({}),
            Layer.mock(WorktreeMcpService.WorktreeMcpService)({}),
            FetchHttpClient.layer,
          ),
        ),
        Layer.provide(Layer.succeed(HostProcess.HomeDirectory, machines.laptopHome)),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
        Layer.fresh,
      ),
    );
    yield* Context.get(context, EventSink.EventSinkV2)
      .write({ events: sourceThreadEvents(machines) })
      .pipe(Effect.orDie);
    return {
      handoff: Context.get(context, ThreadHandoff.ThreadHandoff),
      move: (workspace?: "skip") =>
        Context.get(context, ThreadHandoff.ThreadHandoff).move({
          threadId: sourceThreadId,
          destination,
          projectId,
          ...(workspace === undefined ? {} : { workspace }),
        }),
    };
  });

const checkoutState = (cwd: string) =>
  Effect.gen(function* () {
    return {
      head: yield* git(cwd, "rev-parse", "HEAD"),
      branch: yield* git(cwd, "branch", "--show-current"),
      status: (yield* GitVcsDriver.GitVcsDriver.pipe(
        Effect.flatMap((driver) =>
          driver.execute({
            operation: "ThreadHandoff.test.status",
            cwd,
            args: ["status", "--porcelain=v1", "--untracked-files=all", "-z"],
          }),
        ),
      )).stdout
        .split("\0")
        .filter((entry) => entry !== ""),
    };
  });

const read = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) => fileSystem.readFileString(file));

const boxThreads = (box: Context.Context<ProjectionStore.ProjectionStoreV2>) =>
  Context.get(box, ProjectionStore.ProjectionStoreV2);

// Real sockets and Git subprocesses, so these run on the wall clock.
it.layer(Layer.mergeAll(layerGit, NodeServices.layer), {
  excludeTestServices: true,
})("ThreadHandoff workspace", (it) => {
  it.effect(
    "moves the branch, uncommitted edits and evidence, and archives only after the receipt",
    () =>
      Effect.gen(function* () {
        const machines = yield* makeMachines;
        const path = yield* Path.Path;
        const launches: Array<{ branch: string; worktreePath: string }> = [];
        const { peer, box } = yield* serveBox(machines, workspaceCapable, launches);
        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const laptopSide = yield* laptopHandoff(machines, peer, "full-access", dispatched);
        const unpushed = yield* git(machines.laptopRepo, "rev-parse", "HEAD");
        const before = yield* checkoutState(machines.laptopRepo);

        const moved = yield* laptopSide.move();

        // The destination checked out the source branch at its unpushed commit, edits uncommitted.
        assert.deepStrictEqual(
          launches.map(({ branch }) => branch),
          ["feature"],
        );
        const checkout = launches[0]!.worktreePath;
        const after = yield* checkoutState(checkout);
        assert.strictEqual(after.head, unpushed);
        assert.strictEqual(after.branch, "feature");
        assert.deepStrictEqual(after.status, [" M README.md", "?? untracked.txt"]);
        assert.strictEqual(yield* read(path.join(checkout, "README.md")), "hello, edited\n");
        assert.strictEqual(yield* git(checkout, "log", "-1", "--format=%s"), "unpushed work");
        // The source checkout is exactly as it was, and nothing reached the origin.
        assert.deepStrictEqual(yield* checkoutState(machines.laptopRepo), before);
        assert.strictEqual(
          yield* git(machines.laptopRepo, "ls-remote", "origin", "refs/heads/feature"),
          "",
        );

        // Evidence merged without replacing the box's own file; filtered files stayed behind.
        const boxEvidence = path.join(machines.boxHome, "evidence", "weavewing", "pc");
        assert.strictEqual(
          yield* read(path.join(boxEvidence, "lead-verification.md")),
          "verified on the laptop\n",
        );
        assert.strictEqual(yield* read(path.join(boxEvidence, "README.md")), "the box's notes\n");
        const fileSystem = yield* FileSystem.FileSystem;
        assert.isFalse(yield* fileSystem.exists(path.join(boxEvidence, "statev2.sqlite")));
        assert.isFalse(yield* fileSystem.exists(path.join(boxEvidence, "Weavewing.app")));
        assert.isFalse(yield* fileSystem.exists(path.join(boxEvidence, "recording.mov")));

        const continuation = moved.continuation!;
        assert.isTrue(continuation.sourceArchived);
        assert.deepStrictEqual(continuation.workspace, {
          branch: "feature",
          worktreePath: checkout,
          xwingEnvironmentId: "1",
        });
        assert.strictEqual(continuation.evidence?.merged, 1);
        assert.deepStrictEqual(continuation.evidence?.skipped, ["weavewing/pc/README.md"]);
        assert.deepStrictEqual(continuation.evidence?.filtered, [
          "weavewing/pc/Weavewing.app/ (app build)",
          "weavewing/pc/recording.mov (over 25 MiB)",
          "weavewing/pc/statev2.sqlite (database copy or app build)",
        ]);
        assert.deepStrictEqual(
          dispatched.map(({ type }) => type),
          ["thread.archive"],
        );

        const target = yield* boxThreads(box).getThreadProjection(moved.targetThreadId);
        assert.strictEqual(target.thread.branch, "feature");
        const notice = target.visibleTurnItems
          .map(({ item }) => item)
          .find((item) => item.type === "system_notice");
        assert.include(notice?.type === "system_notice" ? notice.message : "", "environments 2064");
        assert.include(
          notice?.type === "system_notice" ? notice.message : "",
          "weavewing/pc/README.md",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("keeps the source when the destination cannot check the files out", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const launches: Array<{ branch: string; worktreePath: string }> = [];
      // A branch of the planned name blocks the stand-in Xwing's checkout.
      const { peer, box } = yield* serveBox(machines, workspaceCapable, launches);
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      const laptopSide = yield* laptopHandoff(machines, peer, "full-access", dispatched);
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.makeDirectory(path.join(machines.root, "box", "envs", "1", "repo", "x"), {
        recursive: true,
      });

      const moved = yield* laptopSide.move();

      assert.isFalse(moved.continuation!.sourceArchived);
      assert.strictEqual(moved.continuation!.workspace?.worktreePath, null);
      assert.include(moved.continuation!.notice ?? "", "This thread stays here");
      assert.deepStrictEqual(dispatched, []);
      const target = yield* boxThreads(box).getThreadProjection(moved.targetThreadId);
      assert.strictEqual(target.thread.branch, "feature");
      assert.strictEqual(target.thread.worktreePath, null);
      assert.strictEqual(target.visibleTurnItems.length, 3);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "refuses to drop the files on a write link unless asked for the conversation only",
    () =>
      Effect.gen(function* () {
        const machines = yield* makeMachines;
        const launches: Array<{ branch: string; worktreePath: string }> = [];
        const { peer, box } = yield* serveBox(machines, workspaceCapable, launches);
        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const laptopSide = yield* laptopHandoff(machines, peer, "auto", dispatched);

        const refusal = yield* laptopSide.move().pipe(Effect.flip);
        assert.strictEqual(refusal._tag, "ThreadHandoffConversationOnly");
        assert.include(refusal.message, "full access");
        assert.deepStrictEqual(dispatched, []);

        const moved = yield* laptopSide.move("skip");
        assert.isNull(moved.continuation!.workspace ?? null);
        assert.isTrue(moved.continuation!.sourceArchived);
        assert.deepStrictEqual(launches, []);
        const target = yield* boxThreads(box).getThreadProjection(moved.targetThreadId);
        assert.strictEqual(target.thread.branch, null);
      }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses to drop the files on a destination without workspace handoff", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const launches: Array<{ branch: string; worktreePath: string }> = [];
      const { peer } = yield* serveBox(machines, olderBox, launches);
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      const laptopSide = yield* laptopHandoff(machines, peer, "full-access", dispatched);

      const refusal = yield* laptopSide.move().pipe(Effect.flip);
      assert.strictEqual(refusal._tag, "ThreadHandoffConversationOnly");
      assert.include(refusal.message, "older version");
      assert.deepStrictEqual(dispatched, []);
      assert.deepStrictEqual(launches, []);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("imports nothing when a staged upload does not match the handoff", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const { box } = yield* serveBox(machines, workspaceCapable, []);
      const blobs = Context.get(box, HandoffBlobs.HandoffBlobs);
      const handoff = Context.get(box, ThreadHandoff.ThreadHandoff);
      const bytes = new TextEncoder().encode("not the bundle that was announced");
      const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
      const issued = yield* blobs.issueUpload({ sizeBytes: bytes.byteLength, sha256 });
      yield* blobs.receive({
        token: issued.relativeUrl.slice(`${HandoffBlobs.HANDOFF_BLOB_ROUTE_PREFIX}/`.length),
        contentLength: String(bytes.byteLength),
        body: Stream.succeed(bytes),
      });
      const conversation = {
        projectId,
        title: "Ship the handoff",
        messages: [{ role: "user" as const, text: "Continue", createdAt: now }],
      };
      const sender = { environmentId: laptop.environmentId, threadId: sourceThreadId, title: "x" };
      const link = { sessionId: "laptop-session", label: "Laptop", access: "full-access" } as const;

      const exit = yield* handoff
        .receive(conversation, sender, link, "default", {
          bundle: { blobId: issued.blobId, sizeBytes: bytes.byteLength, sha256: "0".repeat(64) },
          tip: "1".repeat(40),
          branch: "feature",
          snapshot: false,
        })
        .pipe(Effect.exit);

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(Exit.isFailure(exit) && exit.cause), "did not arrive intact");
      assert.strictEqual(yield* boxThreads(box).countThreads(), 0);
      // A link below full access is refused before any blob is taken.
      const belowFullAccess = yield* handoff
        .receive(conversation, sender, { ...link, access: "auto" }, "default", {
          bundle: { blobId: issued.blobId, sizeBytes: bytes.byteLength, sha256 },
          tip: "1".repeat(40),
          branch: "feature",
          snapshot: false,
        })
        .pipe(Effect.flip);
      assert.include(belowFullAccess.message, "full access");
      assert.strictEqual(yield* boxThreads(box).countThreads(), 0);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );
});
