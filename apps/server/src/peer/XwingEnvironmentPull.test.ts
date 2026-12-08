// @effect-diagnostics nodeBuiltinImport:off -- the test derives the launch marker Xwing names.
import * as NodeCrypto from "node:crypto";

import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type DevelopmentEnvironmentCheckoutChoice,
  DevelopmentEnvironmentLifecycleError,
  type ExecutionEnvironmentDescriptor,
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  XwingEnvironmentCapture,
  XwingEnvironmentId,
  type XwingEnvironmentPullResult,
  type XwingEnvironmentSummary,
  XwingUnavailableError,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as EvidenceTransfer from "./EvidenceTransfer.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as WorkspaceTransfer from "./WorkspaceTransfer.ts";
import * as XwingEnvironmentPull from "./XwingEnvironmentPull.ts";

const now = "2026-12-01T10:00:00.000Z";
const appKey = "example.com/acme/app";
const apiKey = "example.com/acme/api";
const docsKey = "example.com/acme/docs";
const sourceEnvironmentId = XwingEnvironmentId.make("0f0e0d0c");
const laptop = descriptorOf("laptop", "Laptop", { xwingEnvironmentPull: true });
const olderLaptop = descriptorOf("laptop", "Laptop");
const upstreamFirstLaptop = descriptorOf("laptop", "Laptop", {
  xwingEnvironmentPull: true,
  forkAwareRepositoryIdentity: false,
});
const box = descriptorOf("box", "Box");
const title = "Ship the pull (from Laptop)";

const layerGit = WorkspaceTransfer.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-xwing-pull-git-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "XwingEnvironmentPull.test", cwd, args });
    return result.stdout.trim();
  });

const gitOrDie = (cwd: string, ...args: ReadonlyArray<string>) =>
  git(cwd, ...args).pipe(Effect.orDie);

const write = (file: string, contents: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, contents);
  });

const read = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) => fileSystem.readFileString(file));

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
 * Two machines with clones of two origins. On the laptop, `app` is on `feature` with an unpushed
 * commit and uncommitted edits, `api` is on `api-work` with one uncommitted edit, and `docs` has
 * no project on the box. The box already has its own `feature` branch in `app`.
 */
const makeMachines = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-xwing-pull-" }),
  );
  const configure = (cwd: string) =>
    Effect.gen(function* () {
      yield* git(cwd, "config", "user.email", "test@example.com");
      yield* git(cwd, "config", "user.name", "Test");
      yield* git(cwd, "config", "commit.gpgsign", "false");
    });
  const seedOrigin = (name: string) =>
    Effect.gen(function* () {
      const origin = path.join(root, `${name}.git`);
      const seed = path.join(root, "seed", name);
      yield* git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
      yield* git(root, "init", "--quiet", "--initial-branch=main", seed);
      yield* configure(seed);
      yield* write(path.join(seed, "README.md"), `${name}\n`);
      yield* git(seed, "add", "--all");
      yield* git(seed, "commit", "--quiet", "--no-verify", "-m", "initial");
      yield* git(seed, "remote", "add", "origin", origin);
      yield* git(seed, "push", "--quiet", "origin", "main");
      return origin;
    });
  const clone = (origin: string, machine: string, name: string) =>
    Effect.gen(function* () {
      const cwd = path.join(root, machine, name);
      yield* git(root, "clone", "--quiet", origin, cwd);
      yield* configure(cwd);
      return cwd;
    });
  const appOrigin = yield* seedOrigin("app");
  const apiOrigin = yield* seedOrigin("api");
  const laptopApp = yield* clone(appOrigin, "laptop", "app");
  const laptopApi = yield* clone(apiOrigin, "laptop", "api");
  const boxApp = yield* clone(appOrigin, "box", "app");
  const boxApi = yield* clone(apiOrigin, "box", "api");
  yield* git(laptopApp, "switch", "--quiet", "-c", "feature");
  yield* write(path.join(laptopApp, "feature.txt"), "unpushed\n");
  yield* git(laptopApp, "add", "--all");
  yield* git(laptopApp, "commit", "--quiet", "--no-verify", "-m", "unpushed work");
  yield* write(path.join(laptopApp, "README.md"), "app, edited\n");
  yield* write(path.join(laptopApp, "untracked.txt"), "untracked\n");
  yield* git(laptopApi, "switch", "--quiet", "-c", "api-work");
  yield* write(path.join(laptopApi, "README.md"), "api, edited\n");
  yield* git(boxApp, "branch", "feature");
  const docsRepo = path.join(root, "laptop", "docs");
  yield* git(root, "init", "--quiet", "--initial-branch=main", docsRepo);
  const laptopHome = path.join(root, "laptop-home");
  const boxHome = path.join(root, "box-home");
  yield* fileSystem.makeDirectory(laptopHome, { recursive: true });
  yield* fileSystem.makeDirectory(boxHome, { recursive: true });
  return {
    root,
    appOrigin,
    laptopApp,
    laptopApi,
    boxApp,
    boxApi,
    docsRepo,
    laptopHome,
    boxHome,
    clone,
  };
});

type Machines = Effect.Success<typeof makeMachines>;

// The box's app checkout follows a gh default to the upstream, so its identity names that.
const identities = (machines: Machines) =>
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
    resolve: (cwd) =>
      Effect.succeed({
        canonicalKey: cwd.startsWith(machines.docsRepo)
          ? docsKey
          : cwd.includes("/api")
            ? apiKey
            : cwd.startsWith(machines.boxApp)
              ? "example.com/upstream/app"
              : appKey,
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://example.com/acme/app.git",
        },
        ...(cwd.startsWith(machines.boxApp) && { origin: { canonicalKey: appKey } }),
      }),
  });

const repositoryAt = (name: string, path: string, branch: string) => ({
  name,
  sourcePath: path,
  path,
  branch,
  present: true,
});

const catalogOf = (
  machines: Machines,
  repositories: ReadonlyArray<XwingEnvironmentSummary["repositories"][number]> = [
    repositoryAt("app", machines.laptopApp, "feature"),
    repositoryAt("api", machines.laptopApi, "api-work"),
    repositoryAt("docs", machines.docsRepo, "main"),
  ],
): ReadonlyArray<XwingEnvironmentSummary> => [
  {
    id: sourceEnvironmentId,
    number: 2064,
    name: "Ship the pull",
    status: "active",
    rootPath: `${machines.root}/laptop`,
    createdAt: now,
    updatedAt: now,
    repositories,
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
const serveLaptop = (
  machines: Machines,
  descriptor: ExecutionEnvironmentDescriptor = laptop,
  catalog: ReadonlyArray<XwingEnvironmentSummary> = catalogOf(machines),
) =>
  Effect.gen(function* () {
    const laptopContext = yield* Layer.build(
      XwingEnvironmentPull.layer.pipe(
        Layer.provide(
          EvidenceTransfer.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.HomeDirectory, machines.laptopHome)),
          ),
        ),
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
              list: () => Effect.succeed(catalog),
            }),
            Layer.mock(PeerLinks.PeerLinks)({}),
            Layer.mock(PeerMcpClient.PeerMcpClient)({}),
            Layer.mock(ProjectService.ProjectService)({}),
            Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(descriptor.environmentId),
              getDescriptor: Effect.succeed(descriptor),
            }),
            FetchHttpClient.layer,
          ),
        ),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "weave-xwing-pull-laptop-" }).pipe(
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

/** A laptop whose capture answers with another fork's work, which a current one never sends. */
const MisnamingToolkit = Toolkit.make(
  Tool.make(XwingEnvironmentPull.CAPTURE_TOOL, {
    description: "Answers every capture with another fork's work.",
    parameters: Schema.Struct({
      xwingEnvironment: Schema.String,
      repositoryKeys: Schema.Array(Schema.String),
    }),
    success: XwingEnvironmentCapture,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
  }),
);
const serveMisnamingLaptop = servePeer(
  laptop,
  McpHttpServer.toolkitRegistration(
    MisnamingToolkit,
    McpToolAccess.toLayer(MisnamingToolkit, {
      [XwingEnvironmentPull.CAPTURE_TOOL]: McpToolAccess.reads(() =>
        Effect.succeed({
          xwingEnvironmentId: sourceEnvironmentId,
          number: 2064,
          name: "Ship the pull",
          repositories: [
            {
              name: "app",
              repositoryKey: "example.com/someone/app",
              workspace: {
                tip: "0".repeat(40),
                branch: "feature",
                snapshot: false,
                download: {
                  relativeUrl: `${HandoffBlobs.HANDOFF_BLOB_ROUTE_PREFIX}/never`,
                  sizeBytes: 1,
                  sha256: "0".repeat(64),
                },
              },
            },
          ],
        }),
      ),
    }),
  ),
);

/** How the stand-in Xwing on the box misbehaves, each count used up as it happens. */
interface XwingFaults {
  /** Attaches of the repository with this folder name that fail before any checkout. */
  readonly failAttach?: Map<string, number>;
  /** Attaches that stop the box right after the checkout exists, before anything is restored. */
  dieAfterAttach?: number;
  /** Catalog reads that fail once an environment exists. */
  listFailures?: number;
  /** Xwing checks out a branch other than the one asked for. */
  readonly wrongBranch?: boolean;
}

interface FakeEnvironment {
  readonly id: XwingEnvironmentId;
  readonly number: number;
  /** Mutable, as a person can rename an environment in Xwing. */
  name: string;
  readonly repositories: Array<XwingEnvironmentSummary["repositories"][number]>;
}

/**
 * The box: projects at `projects`, linked to `peer` at `access` unless `access` is null, and a
 * stand-in Xwing that keeps one environment per launch key and adds each repository with
 * `git worktree add` under `envs/<number>/<folder>`.
 */
const boxPull = (
  machines: Machines,
  peer: Effect.Success<ReturnType<typeof servePeer>> | null,
  access: "full-access" | "auto" | null,
  options: {
    readonly projects?: ReadonlyArray<{ readonly id: string; readonly root: string }>;
    readonly faults?: XwingFaults;
  } = {},
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const linking = yield* layerLinkingEnvironment(box).pipe(Layer.build);
    if (peer !== null && access !== null) {
      yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), peer, access);
    }
    const projects = options.projects ?? [
      { id: "box-app", root: machines.boxApp },
      { id: "box-api", root: machines.boxApi },
    ];
    const faults = options.faults ?? {};
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const environments: Array<FakeEnvironment> = [];
    const summaries = (): ReadonlyArray<XwingEnvironmentSummary> =>
      environments.map((environment) => ({
        id: environment.id,
        number: environment.number,
        name: environment.name,
        status: "active",
        rootPath: path.join(machines.root, "box", "envs", String(environment.number)),
        createdAt: now,
        updatedAt: now,
        repositories: [...environment.repositories],
      }));
    const created_ = { count: 0 };
    /** Adds the project's repository on `branch` at `base`, as `xwing env add` does. */
    const attachTo = (
      environment: FakeEnvironment,
      projectId: string,
      branch: string,
      base: string,
    ) =>
      Effect.gen(function* () {
        const topLevel = yield* gitOrDie(
          projects.find((project) => project.id === projectId)!.root,
          "rev-parse",
          "--show-toplevel",
        );
        if (environment.repositories.some((repository) => repository.sourcePath === topLevel)) {
          return;
        }
        const folder = path.basename(topLevel);
        const failures = faults.failAttach?.get(folder) ?? 0;
        if (failures > 0) {
          faults.failAttach!.set(folder, failures - 1);
          return yield* new DevelopmentEnvironmentLifecycleError({
            operation: "attach",
            reason: "xwing-unavailable",
            xwingEnvironmentId: environment.id,
          });
        }
        const worktreePath = path.join(
          machines.root,
          "box",
          "envs",
          String(environment.number),
          folder,
        );
        const checkedOut = faults.wrongBranch === true ? `${branch}-elsewhere` : branch;
        yield* gitOrDie(
          topLevel,
          "worktree",
          "add",
          "--quiet",
          "-b",
          checkedOut,
          worktreePath,
          base,
        );
        environment.repositories.push({
          name: folder,
          sourcePath: topLevel,
          path: worktreePath,
          branch: checkedOut,
          present: true,
        });
        if ((faults.dieAfterAttach ?? 0) > 0) {
          faults.dieAfterAttach!--;
          return yield* Effect.die("the box stopped right after the checkout was made");
        }
      }).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
    const xwing = Layer.mergeAll(
      Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({
        prepareLaunch: (input) =>
          Effect.gen(function* () {
            // Found by the marker at the end of its name, as Xwing's own catalog is searched.
            const marker = `[weave ${NodeCrypto.createHash("sha256").update(input.launchKey).digest("hex").slice(0, 8)}]`;
            let environment = environments.find((entry) => entry.name.endsWith(marker));
            const created = environment === undefined;
            if (environment === undefined) {
              const number = 7 + created_.count++;
              environment = {
                id: XwingEnvironmentId.make(`0a0b0c${number.toString(16).padStart(2, "0")}`),
                number,
                name: `${input.title} ${marker}`,
                repositories: [],
              };
              environments.push(environment);
            }
            yield* attachTo(environment, input.projectId, input.branch!, input.baseRef);
            return { xwingEnvironmentId: environment.id, created };
          }),
        attach: (input) =>
          Effect.gen(function* () {
            const environment = environments.find((entry) => entry.id === input.xwingEnvironmentId);
            if (environment === undefined) return yield* Effect.die("no such environment");
            const attached = yield* attachTo(
              environment,
              input.projectId,
              input.branch,
              input.base!,
            ).pipe(Effect.result);
            return {
              xwingEnvironmentId: environment.id,
              repository: null,
              failure:
                attached._tag === "Success"
                  ? null
                  : { reason: "xwing-unavailable" as const, message: attached.failure.message },
            };
          }),
      }),
      Layer.mock(XwingEnvironments.XwingEnvironments)({
        list: () => {
          if ((faults.listFailures ?? 0) > 0 && environments.length > 0) {
            faults.listFailures!--;
            return Effect.fail(new XwingUnavailableError({ command: "xwing", cause: null }));
          }
          return Effect.succeed(summaries());
        },
      }),
    );
    const context = yield* Layer.build(
      XwingEnvironmentPull.layer.pipe(
        Layer.provide(
          EvidenceTransfer.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.HomeDirectory, machines.boxHome)),
          ),
        ),
        Layer.provide(layerGit),
        Layer.provide(
          Layer.mergeAll(
            xwing,
            identities(machines),
            Layer.mock(ProjectService.ProjectService)({
              listShells: () =>
                Effect.succeed(
                  projects.map((project) => ({
                    id: ProjectId.make(project.id),
                    title: project.id,
                    workspaceRoot: project.root,
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: now,
                    updatedAt: now,
                  })),
                ),
            }),
            HandoffBlobs.layer.pipe(
              Layer.provide(AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer))),
              Layer.provide(
                ServerConfig.layerTest(process.cwd(), { prefix: "weave-xwing-pull-blobs-" }),
              ),
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
            ),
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
        Layer.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "weave-xwing-pull-box-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
        Layer.fresh,
      ),
    );
    return {
      environments,
      client: Context.get(linking, PeerMcpClient.PeerMcpClient),
      pull: (xwingEnvironment = "2064") =>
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

const outcomeOf = (result: XwingEnvironmentPullResult, name: string) =>
  result.repositories.find((repository) => repository.name === name);

const reasonOf = (result: XwingEnvironmentPullResult, name: string) => {
  const outcome = outcomeOf(result, name);
  return outcome?.status === "pulled" ? "pulled" : outcome?.reason;
};

/**
 * A pull the box stops right after Xwing made the checkout, then `change` to that checkout, then
 * the retry's result.
 */
const afterInterruptedPull = Effect.fn("test.afterInterruptedPull")(function* <E, R>(
  change: (checkout: string) => Effect.Effect<void, E, R>,
) {
  const path = yield* Path.Path;
  const machines = yield* makeMachines;
  const peer = yield* serveLaptop(
    machines,
    laptop,
    catalogOf(machines, [repositoryAt("app", machines.laptopApp, "feature")]),
  );
  const boxSide = yield* boxPull(machines, peer, "full-access", {
    faults: { dieAfterAttach: 1 },
  });
  assert.isTrue(Exit.isFailure(yield* Effect.exit(boxSide.pull())));
  const checkout = path.join(machines.root, "box", "envs", "7", "app");
  yield* change(checkout);
  return { result: yield* boxSide.pull(), checkout };
});

/** A pull of `app` and `api` where Xwing fails to add `api`, so only `app` lands in env 7. */
const partialPull = Effect.gen(function* () {
  const machines = yield* makeMachines;
  const peer = yield* serveLaptop(
    machines,
    laptop,
    catalogOf(machines, [
      repositoryAt("app", machines.laptopApp, "feature"),
      repositoryAt("api", machines.laptopApi, "api-work"),
    ]),
  );
  const boxSide = yield* boxPull(machines, peer, "full-access", {
    faults: { failAttach: new Map([["api", 1]]) },
  });
  const first = yield* boxSide.pull();
  assert.strictEqual(reasonOf(first, "app"), "pulled");
  assert.notStrictEqual(reasonOf(first, "api"), "pulled");
  return { machines, boxSide, first };
});

// Real sockets and Git subprocesses, so these run on the wall clock.
it.layer(Layer.mergeAll(layerGit, NodeServices.layer), {
  excludeTestServices: true,
})("XwingEnvironmentPull", (it) => {
  it.effect("rebuilds every matching repository's branch and edits in one new environment", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const path = yield* Path.Path;
      const peer = yield* serveLaptop(machines);
      const boxSide = yield* boxPull(machines, peer, "full-access");
      const unpushed = yield* git(machines.laptopApp, "rev-parse", "HEAD");
      const before = yield* checkoutState(machines.laptopApp);
      const boxFeature = yield* git(machines.boxApp, "rev-parse", "refs/heads/feature");

      const pulled = yield* boxSide.pull();

      const appCheckout = path.join(machines.root, "box", "envs", "7", "app");
      const apiCheckout = path.join(machines.root, "box", "envs", "7", "api");
      const appTip = yield* git(
        machines.laptopApp,
        "rev-parse",
        "refs/weave/handoff/xwing-pull%3A0f0e0d0c%3Aapp",
      );
      const apiTip = yield* git(
        machines.laptopApi,
        "rev-parse",
        "refs/weave/handoff/xwing-pull%3A0f0e0d0c%3Aapi",
      );
      const renamed = `feature-from-laptop-${appTip.slice(0, 7)}`;
      assert.deepStrictEqual(pulled, {
        source: { xwingEnvironmentId: sourceEnvironmentId, number: 2064, name: "Ship the pull" },
        environment: {
          xwingEnvironmentId: XwingEnvironmentId.make("0a0b0c07"),
          number: 7,
          name: `${title} [weave ${NodeCrypto.createHash("sha256").update("xwing-pull:laptop:0f0e0d0c:1").digest("hex").slice(0, 8)}]`,
        },
        repositories: [
          {
            name: "app",
            status: "pulled",
            projectId: ProjectId.make("box-app"),
            branch: renamed,
            worktreePath: appCheckout,
            renamedFrom: "feature",
            uncommittedEdits: true,
            repositoryKey: appKey,
            sourceBranch: "feature",
            tip: appTip,
          },
          {
            name: "api",
            status: "pulled",
            projectId: ProjectId.make("box-api"),
            branch: "api-work",
            worktreePath: apiCheckout,
            uncommittedEdits: true,
            repositoryKey: apiKey,
            sourceBranch: "api-work",
            tip: apiTip,
          },
          {
            name: "docs",
            status: "skipped",
            reason:
              "No project on this machine matches this repository. Add it as a project here to pull it.",
          },
        ],
      });
      const after = yield* checkoutState(appCheckout);
      assert.strictEqual(after.head, unpushed);
      assert.strictEqual(after.branch, renamed);
      assert.deepStrictEqual(after.status, [" M README.md", "?? untracked.txt"]);
      assert.strictEqual(yield* read(path.join(apiCheckout, "README.md")), "api, edited\n");
      // The box's own `feature` stayed where it was; the source checkout is exactly as it was.
      assert.strictEqual(
        yield* git(machines.boxApp, "rev-parse", "refs/heads/feature"),
        boxFeature,
      );
      assert.deepStrictEqual(yield* checkoutState(machines.laptopApp), before);
      assert.strictEqual(
        yield* git(machines.laptopApp, "ls-remote", "origin", "refs/heads/feature"),
        "",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("pulls neither of two source checkouts of one repository", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const path = yield* Path.Path;
      // Two clean branches at the same commit, which would land in the same checkout here.
      const one = path.join(machines.root, "laptop", "one");
      const two = path.join(machines.root, "laptop", "two");
      yield* git(machines.laptopApp, "worktree", "add", "--quiet", "-b", "one", one, "origin/main");
      yield* git(machines.laptopApp, "worktree", "add", "--quiet", "-b", "two", two, "origin/main");
      const peer = yield* serveLaptop(
        machines,
        laptop,
        catalogOf(machines, [repositoryAt("one", one, "one"), repositoryAt("two", two, "two")]),
      );
      const boxSide = yield* boxPull(machines, peer, "full-access");

      const pulled = yield* boxSide.pull();

      const copies =
        "one, two on Laptop are copies of one repository and would share one checkout here, so none of them was pulled.";
      assert.strictEqual(reasonOf(pulled, "one"), copies);
      assert.strictEqual(reasonOf(pulled, "two"), copies);
      assert.isUndefined(pulled.environment);
      assert.deepStrictEqual(boxSide.environments, []);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses to choose between separate clones of one repository here", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const secondClone = yield* machines.clone(machines.appOrigin, "box", "app-again");
      const peer = yield* serveLaptop(
        machines,
        laptop,
        catalogOf(machines, [repositoryAt("app", machines.laptopApp, "feature")]),
      );
      const boxSide = yield* boxPull(machines, peer, "full-access", {
        projects: [
          { id: "box-app", root: machines.boxApp },
          { id: "box-app-again", root: secondClone },
        ],
      });

      const pulled = yield* boxSide.pull();

      assert.strictEqual(
        reasonOf(pulled, "app"),
        "Several projects on this machine are separate clones of this repository, so the pull cannot choose one. Archive the ones you do not want, then pull again.",
      );
      assert.deepStrictEqual(boxSide.environments, []);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("reports a checkout Xwing left on another branch as failed, naming it", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const path = yield* Path.Path;
      const peer = yield* serveLaptop(
        machines,
        laptop,
        catalogOf(machines, [repositoryAt("api", machines.laptopApi, "api-work")]),
      );
      const boxSide = yield* boxPull(machines, peer, "full-access", {
        faults: { wrongBranch: true },
      });

      const pulled = yield* boxSide.pull();

      const checkout = path.join(machines.root, "box", "envs", "7", "api");
      assert.strictEqual(
        reasonOf(pulled, "api"),
        `The checkout at ${checkout} is on 'api-work-elsewhere', not the pulled branch 'api-work', so nothing was restored there. Save any local edits there, then delete Xwing environment 7 here and pull again.`,
      );
      assert.strictEqual(pulled.environment?.number, 7);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("finishes a partial pull in the same environment when retried", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { machines, boxSide, first } = yield* partialPull;
      const second = yield* boxSide.pull();

      assert.strictEqual(reasonOf(second, "app"), "pulled");
      assert.strictEqual(reasonOf(second, "api"), "pulled");
      assert.deepStrictEqual(second.environment, first.environment);
      assert.strictEqual(boxSide.environments.length, 1);
      assert.strictEqual(
        yield* read(path.join(machines.root, "box", "envs", "7", "api", "README.md")),
        "api, edited\n",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("reports a landed repository not pulled when its work changed before a retry", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { machines, boxSide } = yield* partialPull;
      yield* write(path.join(machines.laptopApp, "later.txt"), "later\n");
      yield* git(machines.laptopApp, "add", "later.txt");
      yield* git(machines.laptopApp, "commit", "--quiet", "--no-verify", "-m", "later work");

      const second = yield* boxSide.pull();

      assert.include(reasonOf(second, "app"), "Its work changed on Laptop");
      assert.strictEqual(reasonOf(second, "api"), "pulled");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("finishes in the recorded environment after it was renamed", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { machines, boxSide } = yield* partialPull;
      boxSide.environments[0]!.name = "My renamed work";

      const second = yield* boxSide.pull();

      assert.strictEqual(reasonOf(second, "api"), "pulled");
      assert.strictEqual(boxSide.environments.length, 1);
      assert.deepStrictEqual(second.environment, {
        xwingEnvironmentId: XwingEnvironmentId.make("0a0b0c07"),
        number: 7,
        name: "My renamed work",
      });
      assert.strictEqual(
        yield* read(path.join(machines.root, "box", "envs", "7", "api", "README.md")),
        "api, edited\n",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("never makes a second environment when the recorded one is gone", () =>
    Effect.gen(function* () {
      const { boxSide } = yield* partialPull;
      boxSide.environments.splice(0);

      const second = yield* boxSide.pull();

      assert.strictEqual(
        reasonOf(second, "api"),
        "Xwing environment 0a0b0c07, which an earlier attempt of this pull made, is gone from this machine, so nothing was pulled. Pull again to copy it into a new environment.",
      );
      assert.deepStrictEqual(boxSide.environments, []);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("reports a landed checkout that changed since, and leaves it alone", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { machines, boxSide } = yield* partialPull;
      const appCheckout = path.join(machines.root, "box", "envs", "7", "app");
      yield* git(appCheckout, "switch", "--quiet", "-c", "my-own-work");

      const second = yield* boxSide.pull();

      assert.strictEqual(
        reasonOf(second, "app"),
        `It landed at ${appCheckout} earlier but has changed since, so this pull left it as it is.`,
      );
      assert.strictEqual(outcomeOf(second, "app")?.status, "skipped");
      assert.strictEqual(yield* git(appCheckout, "branch", "--show-current"), "my-own-work");
      assert.strictEqual(reasonOf(second, "api"), "pulled");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("restores the edits into a clean checkout an interrupted pull made", () =>
    Effect.gen(function* () {
      const { result, checkout } = yield* afterInterruptedPull(() => Effect.void);
      assert.strictEqual(reasonOf(result, "app"), "pulled");
      assert.deepStrictEqual((yield* checkoutState(checkout)).status, [
        " M README.md",
        "?? untracked.txt",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("accepts a checkout that already holds exactly the pulled edits", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { result, checkout } = yield* afterInterruptedPull((checkout) =>
        Effect.gen(function* () {
          yield* write(path.join(checkout, "README.md"), "app, edited\n");
          yield* write(path.join(checkout, "untracked.txt"), "untracked\n");
        }),
      );
      assert.strictEqual(reasonOf(result, "app"), "pulled");
      assert.strictEqual(yield* read(path.join(checkout, "README.md")), "app, edited\n");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("never restores over other work in a checkout an interrupted pull made", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { result, checkout } = yield* afterInterruptedPull((checkout) =>
        write(path.join(checkout, "mine.txt"), "local\n"),
      );
      assert.strictEqual(
        reasonOf(result, "app"),
        `The checkout at ${checkout} holds other work, so the pulled edits were not restored there. Save any local edits there, then delete Xwing environment 7 here and pull again.`,
      );
      assert.strictEqual(yield* read(path.join(checkout, "mine.txt")), "local\n");
      assert.strictEqual(yield* read(path.join(checkout, "README.md")), "app\n");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("says an earlier pull already made the branch, instead of blaming other work", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(
        machines,
        laptop,
        catalogOf(machines, [repositoryAt("app", machines.laptopApp, "feature")]),
      );
      const boxSide = yield* boxPull(machines, peer, "full-access");
      const first = yield* boxSide.pull();
      const renamed = outcomeOf(first, "app");

      const again = yield* boxSide.pull();

      assert.strictEqual(
        reasonOf(again, "app"),
        `Branch '${renamed?.status === "pulled" ? renamed.branch : ""}' already exists here, and an import never moves an existing branch. Rename or delete it to import this work again.`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("restores at the repository root when the project's folder is not in the pull", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const path = yield* Path.Path;
      // A project folder that exists only in the box's main checkout, never in a commit.
      const subfolder = path.join(machines.boxApp, "local-only");
      yield* write(path.join(subfolder, "scratch.txt"), "here only\n");
      const peer = yield* serveLaptop(
        machines,
        laptop,
        catalogOf(machines, [repositoryAt("app", machines.laptopApp, "feature")]),
      );
      const boxSide = yield* boxPull(machines, peer, "full-access", {
        projects: [{ id: "box-app", root: subfolder }],
      });

      const pulled = yield* boxSide.pull();

      const root = path.join(machines.root, "box", "envs", "7", "app");
      const outcome = outcomeOf(pulled, "app");
      assert.strictEqual(outcome?.status === "pulled" ? outcome.worktreePath : outcome, root);
      assert.strictEqual(pulled.environment?.number, 7);
      assert.deepStrictEqual((yield* checkoutState(root)).status, [
        " M README.md",
        "?? untracked.txt",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("names the environment when its checkout cannot be read after the attach", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(
        machines,
        laptop,
        catalogOf(machines, [repositoryAt("app", machines.laptopApp, "feature")]),
      );
      const boxSide = yield* boxPull(machines, peer, "full-access", {
        faults: { listFailures: 1 },
      });

      const pulled = yield* boxSide.pull();

      assert.strictEqual(outcomeOf(pulled, "app")?.status, "failed");
      assert.deepStrictEqual(pulled.environment, {
        xwingEnvironmentId: XwingEnvironmentId.make("0a0b0c07"),
      });
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses without a link from this machine to the source", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines);
      const boxSide = yield* boxPull(machines, peer, null);

      assert.strictEqual(
        refusal(yield* Effect.exit(boxSide.pull())),
        "This machine has no link to laptop. Link this machine to it with full access, then try again.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses a link without full access, on both machines", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines);
      const boxSide = yield* boxPull(machines, peer, "auto");

      assert.strictEqual(
        refusal(yield* Effect.exit(boxSide.pull())),
        "This machine's link to Laptop is not paired with full access, which pulling an Xwing environment needs. Link this machine to Laptop again with full access.",
      );
      // The source checks the link's access itself, so a caller that skips the check gets nothing.
      const asked = yield* Effect.exit(
        boxSide.client.call({
          environmentId: laptop.environmentId,
          tool: XwingEnvironmentPull.CAPTURE_TOOL,
          arguments: { xwingEnvironment: "2064", repositoryKeys: [appKey] },
          limits: { runtimeMode: "full-access", interactionMode: "default" },
          success: XwingEnvironmentCapture,
        }),
      );
      assert.isTrue(Exit.isFailure(asked));
      assert.notStrictEqual(refusal(asked), "Fail");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses an environment the source does not have", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines);
      const boxSide = yield* boxPull(machines, peer, "full-access");
      assert.strictEqual(
        refusal(yield* Effect.exit(boxSide.pull("9999"))),
        "Laptop has no active Xwing environment '9999'. List them with weave_xwing_environment_list and this environmentId.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses a source too old to send environments", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const older = yield* serveLaptop(machines, olderLaptop);
      const olderSide = yield* boxPull(machines, older, "full-access");
      assert.strictEqual(
        refusal(yield* Effect.exit(olderSide.pull())),
        "Laptop runs an older version that cannot send Xwing environments. Update it, then try again.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses a source that can name a fork by its upstream, before asking it", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const older = yield* serveLaptop(machines, upstreamFirstLaptop);
      const olderSide = yield* boxPull(machines, older, "full-access");
      assert.strictEqual(
        refusal(yield* Effect.exit(olderSide.pull())),
        "Update Weavewing on Laptop first. Its version can match this repository to another fork.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "imports nothing the source sends under a repository this machine did not ask for",
    () =>
      Effect.gen(function* () {
        const machines = yield* makeMachines;
        const peer = yield* serveMisnamingLaptop;
        const boxSide = yield* boxPull(machines, peer, "full-access");
        const refsBefore = yield* git(machines.boxApp, "for-each-ref");

        const pulled = yield* boxSide.pull();

        assert.deepStrictEqual(pulled.repositories, [
          {
            name: "app",
            status: "failed",
            reason:
              "Laptop sent it as a repository this machine did not ask for, so nothing was imported.",
          },
        ]);
        assert.strictEqual(yield* git(machines.boxApp, "for-each-ref"), refsBefore);
      }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("captures nothing for a puller that sends keys the older way", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines);
      const boxSide = yield* boxPull(machines, peer, "full-access");
      const asked = yield* Effect.exit(
        boxSide.client.call({
          environmentId: laptop.environmentId,
          tool: XwingEnvironmentPull.CAPTURE_TOOL,
          arguments: { xwingEnvironment: "2064", repositories: [appKey] },
          limits: { runtimeMode: "full-access", interactionMode: "default" },
          success: XwingEnvironmentCapture,
        }),
      );
      assert.strictEqual(
        refusal(asked),
        "Update Weavewing on this machine first. Its version can match this repository to another fork.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("lists every environment on a linked machine when no project is named", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const peer = yield* serveLaptop(machines);
      const boxSide = yield* boxPull(machines, peer, "auto");

      const listed = yield* boxSide.client.call({
        environmentId: EnvironmentId.make("laptop"),
        tool: "weave_xwing_environment_list",
        arguments: {},
        limits: { runtimeMode: "approval-required", interactionMode: "default" },
        success: Schema.Array(Schema.Unknown),
      });
      assert.deepStrictEqual(listed, [everyCheckout]);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "carries env-owned .evidence (remapped to destination env id) and .scratch/ on pull",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const machines = yield* makeMachines;
        yield* write(
          path.join(
            machines.laptopHome,
            ".xwing",
            "evidence",
            "envs",
            sourceEnvironmentId,
            "verification.md",
          ),
          "verified on laptop\n",
        );
        yield* write(path.join(machines.root, "laptop", ".scratch", "probe.py"), "print(42)\n");
        yield* write(path.join(machines.root, "laptop", ".scratch", ".env"), "SECRET=1\n");
        yield* write(path.join(machines.root, "laptop", ".scratch", "state.sqlite"), "db\n");
        const peer = yield* serveLaptop(machines);
        const boxSide = yield* boxPull(machines, peer, "full-access");

        const pulled = yield* boxSide.pull();

        assert.isDefined(pulled.environment);
        const destId = pulled.environment!.xwingEnvironmentId;
        const destNumber = pulled.environment!.number!;
        const destEnvRoot = path.join(machines.root, "box", "envs", String(destNumber));

        assert.deepStrictEqual(pulled.evidence, {
          merged: 1,
          skipped: [],
          filtered: [],
        });
        assert.deepStrictEqual(pulled.scratch, {
          merged: 1,
          skipped: [],
          filtered: [".env (secret-like file)", "state.sqlite (database copy or app build)"],
        });
        assert.strictEqual(
          yield* read(
            path.join(machines.boxHome, ".xwing", "evidence", "envs", destId, "verification.md"),
          ),
          "verified on laptop\n",
        );
        assert.isFalse(
          yield* fileSystem.exists(
            path.join(machines.boxHome, ".xwing", "evidence", "envs", sourceEnvironmentId),
          ),
        );
        assert.strictEqual(
          yield* read(path.join(destEnvRoot, ".scratch", "probe.py")),
          "print(42)\n",
        );
        assert.isFalse(yield* fileSystem.exists(path.join(destEnvRoot, ".scratch", ".env")));
        assert.isFalse(
          yield* fileSystem.exists(path.join(destEnvRoot, ".scratch", "state.sqlite")),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses pulling an in-place archived environment with a restore instruction", () =>
    Effect.gen(function* () {
      const machines = yield* makeMachines;
      const archivedId = XwingEnvironmentId.make("0a0b0c0d");
      const peer = yield* serveLaptop(machines, laptop, [
        ...catalogOf(machines),
        {
          id: archivedId,
          number: 2065,
          name: "Archived work",
          status: "archived",
          rootPath: `${machines.root}/laptop-envs/2065`,
          createdAt: now,
          updatedAt: now,
          archivedAt: now,
          repositories: [
            {
              name: "app",
              sourcePath: machines.laptopApp,
              path: `${machines.root}/laptop-envs/2065/app`,
              branch: "archived-branch",
              present: false,
            },
          ],
        },
      ]);
      const boxSide = yield* boxPull(machines, peer, "full-access");

      const exit = yield* Effect.exit(boxSide.pull("2065"));

      const message = refusal(exit);
      assert.include(message, "2065 (Archived work)");
      assert.include(message, "archived");
      assert.include(message, "Restore it on Laptop first");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );
});
