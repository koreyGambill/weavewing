import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type DevelopmentEnvironmentCheckoutChoice,
  type ExecutionEnvironmentDescriptor,
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  XwingEnvironmentCapture,
  type XwingEnvironmentSummary,
  XwingEnvironmentId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as WorkspaceTransfer from "./WorkspaceTransfer.ts";
import * as XwingEnvironmentPull from "./XwingEnvironmentPull.ts";

const now = "2026-12-01T10:00:00.000Z";
const appKey = "example.com/acme/app";
const docsKey = "example.com/acme/docs";
const boxProject = ProjectId.make("box-app");
const sourceEnvironmentId = XwingEnvironmentId.make("0f0e0d0c");
const pulledEnvironmentId = XwingEnvironmentId.make("0a0b0c0d");
const laptop = descriptorOf("laptop", "Laptop", { xwingEnvironmentPull: true });
const olderLaptop = descriptorOf("laptop", "Laptop");
const box = descriptorOf("box", "Box");

const layerGit = WorkspaceTransfer.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-xwing-pull-git-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "XwingEnvironmentPull.test", cwd, args });
    return result.stdout.trim();
  });

const write = (file: string, contents: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, contents);
  });

const checkoutState = (cwd: string) =>
  Effect.gen(function* () {
    return {
      head: yield* git(cwd, "rev-parse", "HEAD"),
      branch: yield* git(cwd, "branch", "--show-current"),
      status: (yield* GitVcsDriver.GitVcsDriver.pipe(
        Effect.flatMap((driver) =>
          driver.execute({
            operation: "XwingEnvironmentPull.test.status",
            cwd,
            args: ["status", "--porcelain=v1", "--untracked-files=all", "-z"],
          }),
        ),
      )).stdout
        .split("\0")
        .filter((entry) => entry !== ""),
    };
  });

/**
 * Two machines with clones of one origin. The laptop's Xwing environment holds `app` on `feature`
 * with an unpushed commit and uncommitted edits, and `docs`, which the box has no project for.
 * The box already has its own `feature` branch.
 */
const makeMachines = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-xwing-pull-" }),
  );
  const configure = (cwd: string) =>
    Effect.gen(function* () {
      yield* git(cwd, "config", "user.email", "test@example.com");
      yield* git(cwd, "config", "user.name", "Test");
      yield* git(cwd, "config", "commit.gpgsign", "false");
    });
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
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
      const cwd = path.join(root, name, "app");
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
  yield* git(boxRepo, "branch", "feature");
  const docsRepo = path.join(root, "laptop", "docs");
  yield* git(root, "init", "--quiet", "--initial-branch=main", docsRepo);
  return { root, laptopRepo, boxRepo, docsRepo };
});

type Machines = Effect.Success<typeof makeMachines>;

const identities = (machines: Machines) =>
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
    resolve: (cwd) =>
      Effect.succeed({
        canonicalKey: cwd === machines.docsRepo ? docsKey : appKey,
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://example.com/acme/app.git",
        },
      }),
  });

const laptopCatalog = (machines: Machines): ReadonlyArray<XwingEnvironmentSummary> => [
  {
    id: sourceEnvironmentId,
    number: 2064,
    name: "Ship the pull",
    status: "active",
    rootPath: `${machines.root}/laptop`,
    createdAt: now,
    updatedAt: now,
    repositories: [
      {
        name: "app",
        sourcePath: machines.laptopRepo,
        path: machines.laptopRepo,
        branch: "feature",
        present: true,
      },
      {
        name: "docs",
        sourcePath: machines.docsRepo,
        path: machines.docsRepo,
        branch: "main",
        present: true,
      },
    ],
  },
];

const everyCheckout: DevelopmentEnvironmentCheckoutChoice = {
  xwingEnvironmentId: sourceEnvironmentId,
  number: 2064,
  name: "Ship the pull",
  repositoryName: "app",
  branch: "feature",
  checkoutPath: "/home/user/.xwing/envs/2064/app",
};

/** The laptop: its Xwing toolkit on `/mcp` and the blob download route, as it runs. */
const serveLaptop = (machines: Machines, descriptor: ExecutionEnvironmentDescriptor) =>
  Effect.gen(function* () {
    const laptopContext = yield* Layer.build(
      XwingEnvironmentPull.layer.pipe(
        Layer.provideMerge(
          HandoffBlobs.layer.pipe(
            Layer.provide(AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer))),
          ),
        ),
        Layer.provide(layerGit),
        Layer.provide(
          Layer.mergeAll(
            identities(machines),
            Layer.mock(XwingEnvironments.XwingEnvironments)({
              list: () => Effect.succeed(laptopCatalog(machines)),
            }),
            Layer.mock(PeerLinks.PeerLinks)({}),
            Layer.mock(PeerMcpClient.PeerMcpClient)({}),
            Layer.mock(ProjectService.ProjectService)({}),
            Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
            Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(descriptor.environmentId),
              getDescriptor: Effect.succeed(descriptor),
            }),
            FetchHttpClient.layer,
          ),
        ),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-xwing-pull-laptop-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
        Layer.fresh,
      ),
    );
    const tools = McpHttpServer.layerXwingToolkit.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({
            listCheckouts: (input) =>
              Effect.succeed(input.projectId === undefined ? [everyCheckout] : []),
          }),
        ),
      ),
      Layer.provide(Layer.succeedContext(laptopContext)),
    );
    const routes = ServerHttp.layerHandoffBlobDownloadRoute.pipe(
      Layer.provide(Layer.succeedContext(laptopContext)),
    );
    return yield* servePeer(descriptor, tools, routes).pipe(
      Effect.provideService(
        HandoffBlobs.HandoffBlobs,
        Context.get(laptopContext, HandoffBlobs.HandoffBlobs),
      ),
    );
  });

/**
 * The box: its own project for `app`, linked to `peer` at `access` unless `access` is null, and a
 * stand-in Xwing that makes each launch's checkout with `git worktree add`.
 */
const boxPull = (
  machines: Machines,
  peer: Effect.Success<ReturnType<typeof servePeer>> | null,
  access: "full-access" | "auto" | null,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const linking = yield* layerLinkingEnvironment(box).pipe(Layer.build);
    if (peer !== null && access !== null) {
      yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), peer, access);
    }
    const launches: Array<{ launchKey: string; branch: string; worktreePath: string }> = [];
    const xwing = Layer.mergeAll(
      Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({
        prepareLaunch: (input) =>
          Effect.gen(function* () {
            const worktreePath = path.join(machines.root, "box", "envs", "7", "app");
            yield* git(
              machines.boxRepo,
              "worktree",
              "add",
              "--quiet",
              "-b",
              input.branch!,
              worktreePath,
              input.baseRef,
            ).pipe(Effect.orDie);
            launches.push({ launchKey: input.launchKey, branch: input.branch!, worktreePath });
            return { xwingEnvironmentId: pulledEnvironmentId, created: true };
          }).pipe(Effect.provide(layerGit), Effect.orDie),
      }),
      Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({
        resolveLaunchWorkspace: () =>
          Effect.sync(() => {
            const launch = launches.at(-1)!;
            return {
              workspaceStrategy: {
                type: "existing_worktree" as const,
                worktreePath: launch.worktreePath,
                branch: launch.branch,
              },
              developmentEnvironment: {
                xwingEnvironmentId: pulledEnvironmentId,
                repositorySource: machines.boxRepo,
                checkoutPath: launch.worktreePath,
                number: 7,
                name: "Ship the pull (from Laptop) [t3 0123abcd]",
              },
            };
          }),
      }),
    );
    const context = yield* Layer.build(
      XwingEnvironmentPull.layer.pipe(
        Layer.provide(layerGit),
        Layer.provide(
          Layer.mergeAll(
            xwing,
            identities(machines),
            Layer.mock(ProjectService.ProjectService)({
              listShells: () =>
                Effect.succeed([
                  {
                    id: boxProject,
                    title: "App",
                    workspaceRoot: machines.boxRepo,
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: now,
                    updatedAt: now,
                  },
                ]),
            }),
            Layer.mock(HandoffBlobs.HandoffBlobs)({}),
            Layer.mock(XwingEnvironments.XwingEnvironments)({}),
            Layer.succeed(PeerLinks.PeerLinks, Context.get(linking, PeerLinks.PeerLinks)),
            Layer.succeed(
              PeerMcpClient.PeerMcpClient,
              Context.get(linking, PeerMcpClient.PeerMcpClient),
            ),
            Layer.succeed(
              ServerEnvironment.ServerEnvironment,
              Context.get(linking, ServerEnvironment.ServerEnvironment),
            ),
            FetchHttpClient.layer,
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
        Layer.fresh,
      ),
    );
    return {
      launches,
      client: Context.get(linking, PeerMcpClient.PeerMcpClient),
      pull: (xwingEnvironment: string) =>
        Context.get(context, XwingEnvironmentPull.XwingEnvironmentPull).pull({
          source: laptop.environmentId,
          xwingEnvironment,
        }),
    };
  });

const isMcpFailure = Schema.is(OrchestratorMcpFailure);

const refusal = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return "succeeded";
  const reason = exit.cause.reasons[0];
  return reason?._tag === "Fail" && isMcpFailure(reason.error)
    ? reason.error.message
    : String(reason?._tag);
};

// Real sockets and Git subprocesses, so these run on the wall clock.
it.layer(Layer.mergeAll(layerGit, NodeServices.layer), {
  excludeTestServices: true,
})("XwingEnvironmentPull", (it) => {
  it.effect(
    "rebuilds the environment's branch and uncommitted edits in a new environment here",
    () =>
      Effect.gen(function* () {
        const machines = yield* makeMachines;
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const peer = yield* serveLaptop(machines, laptop);
        const boxSide = yield* boxPull(machines, peer, "full-access");
        const unpushed = yield* git(machines.laptopRepo, "rev-parse", "HEAD");
        const before = yield* checkoutState(machines.laptopRepo);
        const boxFeature = yield* git(machines.boxRepo, "rev-parse", "refs/heads/feature");

        const pulled = yield* boxSide.pull("2064");

        const checkout = path.join(machines.root, "box", "envs", "7", "app");
        const renamed = `feature-from-laptop-${(yield* git(machines.laptopRepo, "rev-parse", "refs/t3/handoff/xwing-pull%3A0f0e0d0c%3Aapp")).slice(0, 7)}`;
        assert.deepStrictEqual(pulled, {
          source: { xwingEnvironmentId: sourceEnvironmentId, number: 2064, name: "Ship the pull" },
          environment: {
            xwingEnvironmentId: pulledEnvironmentId,
            number: 7,
            name: "Ship the pull (from Laptop) [t3 0123abcd]",
          },
          repositories: [
            {
              name: "app",
              status: "pulled",
              projectId: boxProject,
              branch: renamed,
              worktreePath: checkout,
              renamedFrom: "feature",
              uncommittedEdits: true,
            },
            {
              name: "docs",
              status: "skipped",
              reason:
                "No project on this machine matches this repository. Add it as a project here to pull it.",
            },
          ],
        });
        // The new checkout is at the unpushed commit with the edits still uncommitted.
        const after = yield* checkoutState(checkout);
        assert.strictEqual(after.head, unpushed);
        assert.strictEqual(after.branch, renamed);
        assert.deepStrictEqual(after.status, [" M README.md", "?? untracked.txt"]);
        assert.strictEqual(
          yield* fileSystem.readFileString(path.join(checkout, "README.md")),
          "hello, edited\n",
        );
        // The box's own `feature` stayed where it was; the source checkout is exactly as it was.
        assert.strictEqual(
          yield* git(machines.boxRepo, "rev-parse", "refs/heads/feature"),
          boxFeature,
        );
        assert.deepStrictEqual(yield* checkoutState(machines.laptopRepo), before);
        assert.strictEqual(
          yield* git(machines.laptopRepo, "ls-remote", "origin", "refs/heads/feature"),
          "",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses without a link from this machine to the source", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines, laptop);
      const boxSide = yield* boxPull(machines, peer, null);

      assert.strictEqual(
        refusal(yield* Effect.exit(boxSide.pull("2064"))),
        "This machine has no link to laptop. Link this machine to it with full access, then try again.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses a link without full access, on both machines", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines, laptop);
      const boxSide = yield* boxPull(machines, peer, "auto");

      assert.strictEqual(
        refusal(yield* Effect.exit(boxSide.pull("2064"))),
        "This machine's link to Laptop is not paired with full access, which pulling an Xwing environment needs. Link this machine to Laptop again with full access.",
      );
      // The source checks the link's access itself, so a caller that skips the check gets nothing.
      const asked = yield* Effect.exit(
        boxSide.client.call({
          environmentId: laptop.environmentId,
          tool: XwingEnvironmentPull.CAPTURE_TOOL,
          arguments: { xwingEnvironment: "2064", repositories: [appKey] },
          limits: { runtimeMode: "approval-required", interactionMode: "default" },
          success: XwingEnvironmentCapture,
        }),
      );
      assert.strictEqual(
        refusal(asked),
        "Laptop sends an Xwing environment only over a link paired with full access.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses an environment the source does not have", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines, laptop);
      const boxSide = yield* boxPull(machines, peer, "full-access");
      assert.strictEqual(
        refusal(yield* Effect.exit(boxSide.pull("9999"))),
        "Laptop has no active Xwing environment '9999'. List them with t3_xwing_environment_list and this environmentId.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses a source too old to send environments", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const older = yield* serveLaptop(machines, olderLaptop);
      const olderSide = yield* boxPull(machines, older, "full-access");
      assert.strictEqual(
        refusal(yield* Effect.exit(olderSide.pull("2064"))),
        "Laptop runs an older version that cannot send Xwing environments. Update it, then try again.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("lists every environment on a linked machine when no project is named", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines, laptop);
      const boxSide = yield* boxPull(machines, peer, "auto");

      const listed = yield* boxSide.client.call({
        environmentId: EnvironmentId.make("laptop"),
        tool: "t3_xwing_environment_list",
        arguments: {},
        limits: { runtimeMode: "approval-required", interactionMode: "default" },
        success: Schema.Array(Schema.Unknown),
      });
      assert.deepStrictEqual(listed, [everyCheckout]);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );
});
