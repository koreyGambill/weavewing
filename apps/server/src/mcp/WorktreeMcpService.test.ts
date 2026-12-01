import { describe, expect, it, vi } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type Project,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorktreeMcpHandoffInput,
  XwingEnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ServerConfig from "../config.ts";
import {
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorWorkspaceSelectionRejectedError,
} from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";

const environmentId = EnvironmentId.make("environment-worktree-test");
const threadId = ThreadId.make("thread-worktree-test");
const projectId = ProjectId.make("project-worktree-test");
const workspaceRoot = "/repo/project";
const xwingEnvironmentId = XwingEnvironmentId.make("b64c7d2adc5ee9e0");
const environmentCheckout = "/xwing/envs/7/project";

const makeScope = (
  capabilities: ReadonlySet<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider-session-worktree-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-worktree-test",
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  client: undefined,
  capabilities,
  issuedAt: 1,
});

interface ThreadFixture {
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
}

const makeProjection = (overrides: ThreadFixture = {}): OrchestrationV2ThreadProjection =>
  ({
    thread: {
      id: threadId,
      projectId,
      title: "Worktree test thread",
      branch: null,
      worktreePath: null,
      archivedAt: null,
      deletedAt: null,
      ...overrides,
    },
  }) as OrchestrationV2ThreadProjection;

const project: Project = {
  id: projectId,
  title: "Worktree test project",
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
} as Project;

interface HarnessOptions {
  readonly git?: Partial<GitWorkflowService.GitWorkflowService["Service"]>;
  readonly thread?: ThreadFixture | null;
  readonly threadReadError?: "projection" | "dispatch";
  readonly capabilities?: ReadonlySet<McpInvocationContext.McpCapability>;
  readonly currentBranch?: string | null;
  readonly notARepo?: boolean;
  readonly newWorktreesStartFromOrigin?: boolean;
  readonly projectNewWorktreesStartFromOrigin?: boolean;
  readonly setupScript?: "started" | "no-script" | "fails" | "dies";
  readonly dispatchFails?: boolean;
  readonly dispatchDies?: boolean;
  readonly dispatchInterrupts?: boolean;
  readonly dispatchGate?: Effect.Effect<void>;
  readonly threadAttachedOnRecheck?: boolean;
  readonly threadArchivedOnRecheck?: boolean;
  readonly threadReadFailsOnRecheck?: boolean;
  readonly projectMissing?: boolean;
  readonly projectReadFails?: boolean;
  readonly existingBranchWorktreePath?: string | null;
  readonly createWorktreeFails?: boolean;
  readonly fetchWorktreeBaseFails?: boolean;
  readonly worktreeBaseMissing?: boolean;
  readonly removeWorktreeFails?: boolean;
  readonly deleteLocalBranchFails?: boolean;
  readonly createWorktreeGate?: Effect.Effect<void>;
  readonly existsFails?: boolean;
  readonly worktreeProvider?: "t3" | "xwing" | "off";
  readonly prepareLaunchFails?: boolean;
  /** The commit an Xwing checkout reports at HEAD; the planned commit unless set. */
  readonly checkoutHead?: string;
  /** A typed refusal the binding dispatch fails with, which proves nothing committed. */
  readonly dispatchRefusal?: OrchestratorWorkspaceSelectionRejectedError;
  readonly baseUnresolvable?: boolean;
}

const localBaseCommit = "1111111111111111111111111111111111111111";
const newBranch = { sourcePath: workspaceRoot, name: "feature/xwing", tip: localBaseCommit };

const makeHarness = (options: HarnessOptions = {}) => {
  const thread = options.thread === undefined ? {} : options.thread;
  const scope = makeScope(options.capabilities ?? new Set(["preview", "worktree"]));
  const steps: Array<string> = [];
  const dispatch = vi.fn((_: unknown) =>
    Effect.sync(() => steps.push("dispatch")).pipe(
      Effect.andThen(options.dispatchGate ?? Effect.void),
      Effect.andThen(
        options.dispatchInterrupts
          ? (Effect.failCause(Cause.interrupt()) as never)
          : options.dispatchDies
            ? Effect.die(new Error("dispatch defect"))
            : options.dispatchFails
              ? (Effect.fail("simulated dispatch failure") as never)
              : options.dispatchRefusal !== undefined
                ? (Effect.fail(options.dispatchRefusal) as never)
                : Effect.succeed({ sequence: 1, storedEvents: [] }),
      ),
    ),
  );
  const listLocalBranchNames = vi.fn((_: string) =>
    Effect.succeed(
      options.existingBranchWorktreePath === undefined
        ? ["dev"]
        : ["dev", "feature/taken", "feature/taken-idle"],
    ),
  );
  const getThreadRecords = vi.fn((id: ThreadId) => {
    if (options.threadReadError === "dispatch") {
      return Effect.fail(
        new OrchestratorDispatchError({
          commandId: CommandId.make("command:test:read"),
          commandType: "thread.metadata.update",
        }),
      ) as never;
    }
    if (options.threadReadFailsOnRecheck === true && getThreadRecords.mock.calls.length > 1) {
      return Effect.fail(
        new OrchestratorDispatchError({
          commandId: CommandId.make("command:test:recheck"),
          commandType: "thread.metadata.update",
        }),
      ) as never;
    }
    if (
      options.threadAttachedOnRecheck === true &&
      getThreadRecords.mock.calls.length > 1 &&
      thread !== null
    ) {
      return Effect.succeed(
        makeProjection({ ...thread, worktreePath: "/worktrees/project/raced" }),
      );
    }
    if (
      options.threadArchivedOnRecheck === true &&
      getThreadRecords.mock.calls.length > 1 &&
      thread !== null
    ) {
      return Effect.succeed(makeProjection({ ...thread, archivedAt: "2026-01-02T00:00:00.000Z" }));
    }
    return id === threadId && thread !== null
      ? Effect.succeed(makeProjection(thread))
      : Effect.fail(new OrchestratorProjectionError({ threadId: id }));
  });
  const getById = vi.fn((id: ProjectId) =>
    options.projectReadFails
      ? (Effect.fail("simulated project read failure") as never)
      : Effect.succeed(
          id === projectId && options.projectMissing !== true
            ? Option.some(project)
            : Option.none(),
        ),
  );
  const removeWorktree = vi.fn((_: unknown) =>
    options.removeWorktreeFails
      ? (Effect.fail("simulated worktree removal failure") as never)
      : Effect.void,
  );
  const deleteLocalBranch = vi.fn((_: unknown) =>
    options.deleteLocalBranchFails
      ? (Effect.fail("simulated local branch deletion failure") as never)
      : Effect.void,
  );
  const fetchWorktreeBaseCommit = vi.fn((_: unknown) =>
    options.fetchWorktreeBaseFails
      ? (Effect.fail("simulated fetch failure") as never)
      : options.worktreeBaseMissing
        ? Effect.succeed(null)
        : Effect.succeed({ commitSha: "abc123", remoteRefName: "origin/dev" }),
  );
  const createWorktree = vi.fn(
    (input: { readonly newRefName?: string | undefined; readonly path: string | null }) =>
      options.createWorktreeFails
        ? (Effect.fail("simulated worktree creation failure") as never)
        : (options.createWorktreeGate ?? Effect.void).pipe(
            Effect.andThen(
              Effect.succeed({
                worktree: {
                  path: input.path ?? `/worktrees/project/${input.newRefName}`,
                  refName: input.newRefName ?? "detached",
                },
              }),
            ),
          ),
  );
  const listRefs = vi.fn((input: { readonly cwd: string; readonly query?: string | undefined }) =>
    Effect.succeed({
      refs:
        options.existingBranchWorktreePath === undefined
          ? []
          : [
              {
                name: input.query ?? "",
                current: false,
                isDefault: false,
                worktreePath: options.existingBranchWorktreePath,
              },
            ],
      isRepo: true,
      hasPrimaryRemote: true,
      nextCursor: null,
      totalCount: options.existingBranchWorktreePath === undefined ? 0 : 1,
    }),
  );
  const localStatus = vi.fn((_: unknown) =>
    Effect.succeed({
      isRepo: options.notARepo !== true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: options.currentBranch === undefined ? "dev" : options.currentBranch,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
    }),
  );
  const refreshStatus = vi.fn((_: string) => Effect.die("refreshStatus stub"));
  const runForThread = vi.fn((input: { readonly worktreePath: string }) => {
    switch (options.setupScript ?? "started") {
      case "no-script":
        return Effect.succeed({ status: "no-script" } as const);
      case "dies":
        return Effect.die(new Error("setup runner defect"));
      case "fails":
        return Effect.fail(
          new ProjectSetupScriptRunner.ProjectSetupScriptProjectNotFoundError({
            threadId,
            worktreePath: input.worktreePath,
          }),
        );
      default:
        return Effect.succeed({
          status: "started",
          async: false,
          scriptId: "setup",
          scriptName: "Setup",
          scriptCommand: "vp install",
          terminalId: "setup-terminal",
          cwd: input.worktreePath,
        } as const);
    }
  });

  const resolveCommit = vi.fn((input: { readonly cwd: string; readonly revision: string }) =>
    input.revision === "HEAD"
      ? Effect.succeed({
          commitSha: options.checkoutHead ?? prepareLaunch.mock.calls.at(-1)?.[0].baseRef ?? "",
        })
      : options.baseUnresolvable
        ? (Effect.fail("simulated unknown revision") as never)
        : Effect.succeed({ commitSha: input.revision === "dev" ? localBaseCommit : "unexpected" }),
  );
  const prepareLaunch = vi.fn(
    (
      _: Parameters<
        DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle["Service"]["prepareLaunch"]
      >[0],
    ) =>
      options.prepareLaunchFails
        ? Effect.fail(
            new DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycleError({
              operation: "create",
              reason: "xwing-unavailable",
            }),
          )
        : Effect.sync(() => {
            steps.push("prepare");
            return { xwingEnvironmentId, created: true, newBranch };
          }),
  );
  const discardLaunch = vi.fn(
    (
      _: Parameters<
        DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle["Service"]["discardLaunch"]
      >[0],
    ) =>
      Effect.sync(() => {
        steps.push("discard");
      }),
  );
  const resolveLaunchWorkspace = vi.fn((input: { readonly xwingEnvironmentId: string }) =>
    Effect.succeed({
      workspaceStrategy: {
        type: "existing_worktree" as const,
        worktreePath: environmentCheckout,
        branch: prepareLaunch.mock.calls.at(-1)?.[0].branch ?? "detached",
      },
      developmentEnvironment: {
        xwingEnvironmentId: input.xwingEnvironmentId,
        repositorySource: workspaceRoot,
        checkoutPath: environmentCheckout,
        number: 7,
        name: "Worktree test thread [t3 1234abcd]",
      },
    }),
  );
  const holds = vi.fn(
    (_: Parameters<DevelopmentEnvironments.DevelopmentEnvironments["Service"]["bindLaunch"]>[0]) =>
      undefined,
  );
  const bindLaunch: DevelopmentEnvironments.DevelopmentEnvironments["Service"]["bindLaunch"] = (
    binding,
    launch,
  ) =>
    Effect.sync(() => {
      holds(binding);
      steps.push(`hold ${binding.xwingEnvironmentId}`);
    }).pipe(Effect.andThen(launch));

  const layer = WorktreeMcpService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          dispatch,
          getThreadRecords,
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        Layer.mock(ProjectService.ProjectService)({
          getById,
        } satisfies Partial<ProjectService.ProjectService["Service"]>),
        ServerSettings.layerTest({
          ...(options.worktreeProvider === undefined
            ? {}
            : { worktreeProvider: options.worktreeProvider }),
          newWorktreesStartFromOrigin: options.newWorktreesStartFromOrigin ?? false,
          ...(options.projectNewWorktreesStartFromOrigin === undefined
            ? {}
            : {
                projectSettingsOverrides: {
                  [projectId]: {
                    newWorktreesStartFromOrigin: options.projectNewWorktreesStartFromOrigin,
                  },
                },
              }),
        }),
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          listRefs,
          listLocalBranchNames,
          localStatus,
          fetchWorktreeBaseCommit,
          createWorktree,
          removeWorktree,
          deleteLocalBranch,
          ...options.git,
        } satisfies Partial<GitWorkflowService.GitWorkflowService["Service"]>),
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread,
        } satisfies Partial<ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]>),
        Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
          refreshStatus,
        } satisfies Partial<VcsStatusBroadcaster.VcsStatusBroadcaster["Service"]>),
        Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({
          prepareLaunch,
          discardLaunch,
        }),
        Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({
          resolveLaunchWorkspace,
          bindLaunch,
        }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({ resolveCommit }),
        Layer.mock(VcsProcess.VcsProcess)({}),
        NodeServices.layer,
        NodeCrypto.layer,
        options.existsFails
          ? FileSystem.layerNoop({
              exists: (path) =>
                Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "exists",
                    pathOrDescriptor: path,
                  }),
                ),
            })
          : Layer.empty,
      ),
    ),
  );

  return {
    layer,
    scope,
    listRefs,
    dispatch,
    fetchWorktreeBaseCommit,
    createWorktree,
    removeWorktree,
    deleteLocalBranch,
    localStatus,
    runForThread,
    steps,
    prepareLaunch,
    discardLaunch,
    holds,
    resolveCommit,
  };
};

const expectTypedFailure = (exit: Exit.Exit<unknown, unknown>, expected: object): void => {
  if (!Exit.isFailure(exit)) {
    expect.fail(`Expected a failure exit, got: ${JSON.stringify(exit)}`);
  }
  const reason = exit.cause.reasons[0];
  if (reason?._tag !== "Fail") {
    expect.fail(`Expected a typed Fail cause, got: ${reason?._tag ?? "no reason"}`);
  }
  expect(reason.error).toMatchObject(expected);
};

// Resolve once so calls share the in-flight guard.
const resolveService = (harness: ReturnType<typeof makeHarness>) =>
  WorktreeMcpService.WorktreeMcpService.pipe(Effect.provide(harness.layer));

const runHandoff = (
  harness: ReturnType<typeof makeHarness>,
  input: Parameters<WorktreeMcpService.WorktreeMcpService["Service"]["handoff"]>[1],
) =>
  Effect.gen(function* () {
    const service = yield* WorktreeMcpService.WorktreeMcpService;
    return yield* service.handoff(harness.scope, input);
  }).pipe(Effect.provide(harness.layer));

const runStatus = (harness: ReturnType<typeof makeHarness>) =>
  Effect.gen(function* () {
    const service = yield* WorktreeMcpService.WorktreeMcpService;
    return yield* service.status(harness.scope);
  }).pipe(Effect.provide(harness.layer));

const decodeHandoffInput = Schema.decodeUnknownEffect(WorktreeMcpHandoffInput);

describe("t3_worktree_handoff", () => {
  // regression: #22971 a separate send let the detach settle the run before its follow-up existed
  it.effect("commits the continuation with the thread binding", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        branch: "feature/continue",
        continuationPrompt: "Keep going.",
      });
      expect(result.continuation).toEqual({ status: "scheduled", delivery: "queued" });
      expect(harness.prepareLaunch).not.toHaveBeenCalled();
      expect(harness.dispatch).toHaveBeenCalledTimes(1);
      expect(harness.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "thread.metadata.update",
          worktreePath: "/worktrees/project/feature/continue",
          continuation: expect.objectContaining({ text: "Keep going." }),
        }),
      );
    });
  });

  it.effect("uses the fetched commit and remote PR base for an explicit local alias", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "handoff-remote-base-" });
      const cwd = `${directory}/repo`;
      const remote = `${directory}/remote.git`;
      const worktreePath = `${directory}/worktree`;
      yield* fs.makeDirectory(cwd);
      const command = (at: string, args: string[]) =>
        git.execute({ operation: "handoff-test", cwd: at, args });
      yield* command(cwd, ["init", "-b", "stable"]);
      yield* command(cwd, ["config", "user.name", "Test"]);
      yield* command(cwd, ["config", "user.email", "test@example.test"]);
      yield* command(cwd, ["commit", "--allow-empty", "-m", "remote base"]);
      const remoteHead = (yield* command(cwd, ["rev-parse", "HEAD"])).stdout.trim();
      yield* command(cwd, ["init", "--bare", remote]);
      yield* command(cwd, ["remote", "add", "upstream", remote]);
      yield* command(cwd, ["push", "-u", "upstream", "stable:release"]);
      yield* command(cwd, ["commit", "--allow-empty", "-m", "local only"]);
      const harness = makeHarness({
        git: {
          fetchWorktreeBaseCommit: (input) => git.fetchWorktreeBaseCommit({ ...input, cwd }),
          createWorktree: (input) => git.createWorktree({ ...input, cwd, path: worktreePath }),
        },
      });
      const result = yield* runHandoff(harness, {
        branch: "feature/from-remote",
        baseRef: "stable",
        startFromOrigin: true,
        runSetupScript: false,
      });

      expect(result.worktreePath).toBe(worktreePath);
      expect(result.startedFromOrigin).toBe(true);
      expect(result.setupScript).toEqual({ status: "skipped" });
      expect((yield* command(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(remoteHead);
      const preview = yield* git.getReviewDiffPreview({ cwd: worktreePath });
      const comparisonBase = preview.sources.find(
        (source) => source.kind === "branch-range",
      )!.baseRef;
      expect(
        (yield* command(worktreePath, ["rev-parse", `${comparisonBase}^{commit}`])).stdout.trim(),
      ).toBe(remoteHead);
    }).pipe(
      Effect.provide(
        GitVcsDriver.layer.pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "handoff-remote-git-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("fails when the thread is already attached to a worktree", () => {
    const harness = makeHarness({
      thread: { branch: "feature/existing", worktreePath: "/worktrees/project/existing" },
    });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/second" }));
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "already_in_worktree",
      });
      expect(harness.createWorktree).not.toHaveBeenCalled();
    });
  });

  it.effect("refuses a handoff when worktreeProvider is off", () => {
    const harness = makeHarness({ worktreeProvider: "off" });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/refused" }));
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "invalid_request",
        message: expect.stringContaining("`worktreeProvider` server setting (off)"),
      });
      expect(harness.createWorktree).not.toHaveBeenCalled();
      expect(harness.fetchWorktreeBaseCommit).not.toHaveBeenCalled();
      expect(harness.prepareLaunch).not.toHaveBeenCalled();
    });
  });

  it.effect("rejects an existing branch with an actionable error naming its checkout", () => {
    const harness = makeHarness({ existingBranchWorktreePath: "/elsewhere/checkout" });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/taken" }));
      if (!Exit.isFailure(exit)) {
        return expect.fail("expected a failure exit");
      }
      const reason = exit.cause.reasons[0];
      expect(reason?._tag).toBe("Fail");
      const error = (reason as { readonly error: { code: string; message: string } }).error;
      expect(error.code).toBe("invalid_request");
      expect(error.message).toContain("feature/taken");
      expect(error.message).toContain("already exists");
      expect(error.message).toContain("/elsewhere/checkout");
      expect(harness.createWorktree).not.toHaveBeenCalled();
      expect(harness.fetchWorktreeBaseCommit).not.toHaveBeenCalled();
    });
  });

  it.effect("does not trip the pre-flight on similarly named branches", () => {
    const harness = makeHarness({ existingBranchWorktreePath: null });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/take" });
      expect(result.branch).toBe("feature/take");
      expect(harness.createWorktree).toHaveBeenCalledTimes(1);
    });
  });

  it.effect("propagates an interrupted dispatch without rolling back the worktree", () => {
    const harness = makeHarness({ dispatchInterrupts: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/dispatch-int" }));
      if (!Exit.isFailure(exit)) {
        return expect.fail("expected a failure exit");
      }
      expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(harness.removeWorktree).not.toHaveBeenCalled();
    });
  });

  it.effect("falls back to the local base when no remote holds it", () => {
    const harness = makeHarness({ worktreeBaseMissing: true });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        branch: "feature/local-fallback",
        baseRef: "dev",
        startFromOrigin: true,
      });
      expect(harness.createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ refName: "dev", baseRefName: "dev" }),
      );
      expect(result.startedFromOrigin).toBe(false);
    });
  });

  it.effect("defaults startFromOrigin to the project's override", () => {
    const harness = makeHarness({ projectNewWorktreesStartFromOrigin: true });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/project-origin" });
      expect(harness.fetchWorktreeBaseCommit).toHaveBeenCalled();
      expect(result.startedFromOrigin).toBe(true);
    });
  });

  it.effect("removes the created worktree when the thread update dies with a defect", () => {
    const harness = makeHarness({ dispatchDies: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/dispatch-defect" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "operation_failed" });
      expect(harness.removeWorktree).toHaveBeenCalledWith({
        cwd: workspaceRoot,
        path: "/worktrees/project/feature/dispatch-defect",
        force: true,
      });
    });
  });

  it.effect("re-checks attachment after creating the worktree and backs out on a race", () => {
    const harness = makeHarness({ threadAttachedOnRecheck: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/raced" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "already_in_worktree" });
      expect(harness.createWorktree).toHaveBeenCalledTimes(1);
      expect(harness.removeWorktree).toHaveBeenCalledWith({
        cwd: workspaceRoot,
        path: "/worktrees/project/feature/raced",
        force: true,
      });
      expect(harness.deleteLocalBranch).toHaveBeenCalledWith({
        cwd: workspaceRoot,
        refName: "feature/raced",
        force: true,
      });
      expect(harness.dispatch).not.toHaveBeenCalled();
    });
  });

  it.effect("removes the created worktree when the recheck read fails", () => {
    const harness = makeHarness({ threadReadFailsOnRecheck: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/recheck-fails" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "operation_failed" });
      expect(harness.removeWorktree).toHaveBeenCalledWith({
        cwd: workspaceRoot,
        path: "/worktrees/project/feature/recheck-fails",
        force: true,
      });
      expect(harness.dispatch).not.toHaveBeenCalled();
    });
  });

  it.effect("backs out when the thread is archived during worktree creation", () => {
    const harness = makeHarness({ threadArchivedOnRecheck: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/archived-race" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "invalid_request" });
      expect(harness.dispatch).not.toHaveBeenCalled();
      expect(harness.removeWorktree).toHaveBeenCalledWith({
        cwd: workspaceRoot,
        path: "/worktrees/project/feature/archived-race",
        force: true,
      });
    });
  });

  it.effect("runs the setup script even when interrupted during the binding dispatch", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const harness = makeHarness({ dispatchGate: Deferred.await(gate) });

      const fiber = yield* Effect.forkChild(
        runHandoff(harness, {
          branch: "feature/interrupted",
          continuationPrompt: "Keep going in the worktree.",
        }),
      );
      yield* Effect.yieldNow;
      const interruption = yield* Effect.forkChild(Fiber.interrupt(fiber));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.await(fiber);
      yield* Fiber.join(interruption);

      expect(harness.dispatch).toHaveBeenCalledTimes(1);
      expect(harness.runForThread).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("creates the worktree in the managed directory even when a call names a path", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const input = yield* decodeHandoffInput({
        branch: "feature/elsewhere",
        path: "/home/user/.ssh/checkout",
      });
      const result = yield* runHandoff(harness, input);
      expect(harness.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ path: null }));
      expect(result.worktreePath).toBe("/worktrees/project/feature/elsewhere");
    });
  });

  it.effect("releases the per-thread guard after a failed handoff", () => {
    const harness = makeHarness({
      thread: { worktreePath: "/worktrees/project/existing" },
    });
    return Effect.gen(function* () {
      const service = yield* resolveService(harness);

      const first = yield* Effect.exit(
        service.handoff(harness.scope, { branch: "feature/guard-1" }),
      );
      expectTypedFailure(first, { _tag: "WorktreeMcpFailure", code: "already_in_worktree" });
      const second = yield* Effect.exit(
        service.handoff(harness.scope, { branch: "feature/guard-2" }),
      );
      expectTypedFailure(second, { _tag: "WorktreeMcpFailure", code: "already_in_worktree" });
    });
  });

  it.effect("serializes concurrent handoffs for the same thread", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const harness = makeHarness({ createWorktreeGate: Deferred.await(gate) });

      const service = yield* resolveService(harness);

      const first = yield* Effect.forkChild(
        Effect.exit(service.handoff(harness.scope, { branch: "feature/race-1" })),
      );
      yield* Effect.yieldNow;

      const second = yield* Effect.exit(
        service.handoff(harness.scope, { branch: "feature/race-2" }),
      );
      expectTypedFailure(second, { _tag: "WorktreeMcpFailure", code: "handoff_in_progress" });

      yield* Deferred.succeed(gate, undefined);
      const firstExit = yield* Fiber.join(first);
      expect(Exit.isSuccess(firstExit)).toBe(true);
      expect(harness.createWorktree).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("moves a thread for a person through the same steps the agent tool takes", () =>
    Effect.gen(function* () {
      const agent = makeHarness();
      const person = makeHarness();
      const agentResult = yield* runHandoff(agent, { branch: "feature/same-steps" });
      const personResult = yield* WorktreeMcpService.WorktreeMcpService.pipe(
        Effect.flatMap((service) =>
          service.handoffThread(person.scope.thread!.threadId, { branch: "feature/same-steps" }),
        ),
        Effect.provide(person.layer),
      );
      expect(personResult).toEqual(agentResult);
      expect(person.createWorktree.mock.calls).toEqual(agent.createWorktree.mock.calls);
      const binding = (call: unknown) => {
        const {
          commandId: _commandId,
          workspaceChange,
          ...rest
        } = call as {
          commandId: string;
          workspaceChange?: string;
        };
        return { rest, workspaceChange };
      };
      const agentBinding = binding(agent.dispatch.mock.calls[0]![0]);
      const personBinding = binding(person.dispatch.mock.calls[0]![0]);
      expect(personBinding.rest).toEqual(agentBinding.rest);
      // Only the agent, handing off from its own turn, may move a thread that is still running.
      expect(agentBinding.workspaceChange).toBe("agent-handoff");
      expect(personBinding.workspaceChange).toBeUndefined();
    }),
  );

  it.effect("shares one in-flight guard between a person's and the agent's handoff", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const harness = makeHarness({ createWorktreeGate: Deferred.await(gate) });
      const service = yield* resolveService(harness);
      const agent = yield* Effect.forkChild(
        Effect.exit(service.handoff(harness.scope, { branch: "feature/guard-agent" })),
      );
      yield* Effect.yieldNow;
      const person = yield* Effect.exit(
        service.handoffThread(harness.scope.thread!.threadId, { branch: "feature/guard-person" }),
      );
      expectTypedFailure(person, { _tag: "WorktreeMcpFailure", code: "handoff_in_progress" });
      const launch = yield* Effect.exit(
        service.launchIntoXwingEnvironment({
          threadId: harness.scope.thread!.threadId,
          projectId,
          title: "Handed-off thread",
          launchKey: CommandId.make("command:handoff:guarded"),
          branch: "feature/guard-launch",
          baseCommit: localBaseCommit,
          expectedXwingEnvironmentId: null,
          binding: {},
        }),
      );
      expectTypedFailure(launch, { _tag: "WorktreeMcpFailure", code: "handoff_in_progress" });
      yield* Deferred.succeed(gate, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(agent))).toBe(true);
    }),
  );

  it.effect("reports a setup script defect without failing the handoff", () => {
    const harness = makeHarness({ setupScript: "dies" });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/setup-dies" });
      expect(result.setupScript).toEqual({ status: "failed", detail: "setup runner defect" });
      expect(harness.dispatch).toHaveBeenCalled();
    });
  });
});

describe("t3_worktree_handoff under worktreeProvider xwing", () => {
  const handOffThread = (
    harness: ReturnType<typeof makeHarness>,
    input: Parameters<WorktreeMcpService.WorktreeMcpService["Service"]["handoffThread"]>[1],
  ) =>
    WorktreeMcpService.WorktreeMcpService.pipe(
      Effect.flatMap((service) => service.handoffThread(threadId, input)),
      Effect.provide(harness.layer),
    );

  it.effect("moves the agent's thread into a held Xwing environment with its continuation", () => {
    const harness = makeHarness({ worktreeProvider: "xwing" });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        branch: "feature/xwing",
        continuationPrompt: "Keep going.",
      });
      const [binding] = harness.dispatch.mock.calls[0]! as [Record<string, unknown>];
      expect(harness.prepareLaunch).toHaveBeenCalledWith({
        projectId,
        launchKey: binding.commandId,
        title: "Worktree test thread",
        branch: "feature/xwing",
        baseRef: localBaseCommit,
        startFromOrigin: false,
        baseIsCommit: true,
      });
      expect(harness.holds).toHaveBeenCalledWith({
        xwingEnvironmentId,
        threadId,
        commandId: binding.commandId,
        title: "Worktree test thread",
      });
      expect(harness.steps).toEqual(["prepare", `hold ${xwingEnvironmentId}`, "dispatch"]);
      expect(binding).toMatchObject({
        type: "thread.workspace.select",
        threadId,
        expected: { projectId, worktreePath: null, xwingEnvironmentId: null },
        worktreePath: environmentCheckout,
        branch: "feature/xwing",
        developmentEnvironment: { xwingEnvironmentId, checkoutPath: environmentCheckout },
        workspaceChange: "agent-handoff",
        continuation: { text: "Keep going." },
      });
      expect(result).toMatchObject({
        worktreePath: environmentCheckout,
        branch: "feature/xwing",
        baseRef: "dev",
        startedFromOrigin: false,
        setupScript: { status: "skipped" },
        continuation: { status: "scheduled", delivery: "queued" },
      });
      expect(result.note).toContain("Xwing environment");
      expect(harness.createWorktree).not.toHaveBeenCalled();
      expect(harness.runForThread).not.toHaveBeenCalled();
      expect(harness.discardLaunch).not.toHaveBeenCalled();
    });
  });

  it.effect("moves a person's stopped thread without claiming an agent handoff", () => {
    const harness = makeHarness({ worktreeProvider: "xwing" });
    return Effect.gen(function* () {
      const result = yield* handOffThread(harness, { branch: "feature/person" });
      const [binding] = harness.dispatch.mock.calls[0]! as [Record<string, unknown>];
      expect(binding).toMatchObject({
        type: "thread.workspace.select",
        worktreePath: environmentCheckout,
      });
      expect(binding).not.toHaveProperty("workspaceChange");
      expect(binding).not.toHaveProperty("continuation");
      expect(result.continuation).toEqual({ status: "skipped" });
      expect(harness.steps).toEqual(["prepare", `hold ${xwingEnvironmentId}`, "dispatch"]);
    });
  });

  it.effect("starts the environment from the fetched remote base", () => {
    const harness = makeHarness({ worktreeProvider: "xwing" });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, {
        branch: "feature/origin",
        startFromOrigin: true,
      });
      expect(harness.fetchWorktreeBaseCommit).toHaveBeenCalled();
      // The commit the fetch resolved, so a later move of the remote ref cannot change it.
      expect(harness.prepareLaunch).toHaveBeenCalledWith(
        expect.objectContaining({ baseRef: "abc123", startFromOrigin: false, baseIsCommit: true }),
      );
      expect(harness.resolveCommit).not.toHaveBeenCalledWith(
        expect.objectContaining({ cwd: workspaceRoot }),
      );
      expect(result).toMatchObject({ baseRef: "dev", startedFromOrigin: true });
    });
  });

  it.effect("refuses an existing branch before creating any environment", () => {
    const harness = makeHarness({
      worktreeProvider: "xwing",
      existingBranchWorktreePath: null,
    });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/taken" }));
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "invalid_request",
        message: expect.stringContaining("already exists"),
      });
      expect(harness.prepareLaunch).not.toHaveBeenCalled();
      expect(harness.dispatch).not.toHaveBeenCalled();
    });
  });

  it.effect("discards the new environment and its branch when the binding is refused", () => {
    const harness = makeHarness({
      worktreeProvider: "xwing",
      dispatchRefusal: new OrchestratorWorkspaceSelectionRejectedError({
        commandId: CommandId.make("command:test:refused"),
        threadId,
        reason: "work-in-progress",
      }),
    });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/unbound" }));
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "operation_failed",
        message: expect.stringContaining("Unable to re-point the thread at the Xwing environment"),
      });
      const [binding] = harness.dispatch.mock.calls[0]! as [Record<string, unknown>];
      expect(harness.discardLaunch).toHaveBeenCalledWith({
        xwingEnvironmentId,
        hold: { threadId, period: binding.commandId },
        newBranch,
      });
      expect(harness.steps.at(-1)).toBe("discard");
    });
  });

  it.effect.each([
    ["fails without proving it was refused", { dispatchFails: true }],
    ["dies", { dispatchDies: true }],
  ] as const)("keeps the environment and its hold when the binding %s", ([, failure]) => {
    const harness = makeHarness({ worktreeProvider: "xwing", ...failure });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/ambiguous" }));
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "operation_failed",
        message: expect.stringContaining(
          `Xwing environment ${xwingEnvironmentId} and its hold were kept`,
        ),
      });
      expect(harness.dispatch).toHaveBeenCalledTimes(1);
      expect(harness.discardLaunch).not.toHaveBeenCalled();
    });
  });

  it.effect("creates the environment at the local base's commit, not its name", () => {
    const harness = makeHarness({ worktreeProvider: "xwing" });
    return Effect.gen(function* () {
      const result = yield* runHandoff(harness, { branch: "feature/local", baseRef: "dev" });
      expect(harness.resolveCommit).toHaveBeenCalledWith({ cwd: workspaceRoot, revision: "dev" });
      expect(harness.prepareLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          baseRef: localBaseCommit,
          startFromOrigin: false,
          baseIsCommit: true,
        }),
      );
      expect(result).toMatchObject({ baseRef: "dev", startedFromOrigin: false });
    });
  });

  it.effect("refuses a base that names no commit before creating any environment", () => {
    const harness = makeHarness({ worktreeProvider: "xwing", baseUnresolvable: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/nowhere" }));
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "invalid_request",
        message: expect.stringContaining("Base 'dev' does not name a commit"),
      });
      expect(harness.prepareLaunch).not.toHaveBeenCalled();
    });
  });

  it.effect("discards the new environment when the thread moved while it was created", () => {
    const harness = makeHarness({ worktreeProvider: "xwing", threadAttachedOnRecheck: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/raced" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "already_in_worktree" });
      expect(harness.dispatch).not.toHaveBeenCalled();
      expect(harness.discardLaunch).toHaveBeenCalledTimes(1);
    });
  });

  it.effect("reports a failed environment creation without binding the thread", () => {
    const harness = makeHarness({ worktreeProvider: "xwing", prepareLaunchFails: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/no-xwing" }));
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "operation_failed",
        message: expect.stringContaining("Unable to create the Xwing environment"),
      });
      expect(harness.dispatch).not.toHaveBeenCalled();
      expect(harness.discardLaunch).not.toHaveBeenCalled();
    });
  });

  it.effect("removes the new environment when its checkout is not at the planned commit", () => {
    const harness = makeHarness({ worktreeProvider: "xwing", checkoutHead: "2".repeat(40) });
    return Effect.gen(function* () {
      const service = yield* resolveService(harness);
      const exit = yield* Effect.exit(
        service.launchIntoXwingEnvironment({
          threadId,
          projectId,
          title: "Handed-off thread",
          launchKey: CommandId.make("command:handoff:head"),
          branch: "feature/xwing",
          baseCommit: localBaseCommit,
          expectedXwingEnvironmentId: null,
          binding: {},
        }),
      );
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "operation_failed",
        message: expect.stringContaining("not the planned commit"),
      });
      expect(harness.steps).toEqual(["prepare", "discard"]);
      expect(harness.dispatch).not.toHaveBeenCalled();
    });
  });

  it.effect("removes the new environment when the handed-off edits cannot be restored", () => {
    const harness = makeHarness({ worktreeProvider: "xwing" });
    return Effect.gen(function* () {
      const service = yield* resolveService(harness);
      const exit = yield* Effect.exit(
        service.launchIntoXwingEnvironment({
          threadId,
          projectId,
          title: "Handed-off thread",
          launchKey: CommandId.make("command:handoff:restore"),
          branch: "feature/xwing",
          baseCommit: localBaseCommit,
          expectedXwingEnvironmentId: null,
          restoreSnapshot: "not-a-commit",
          binding: {},
        }),
      );
      expectTypedFailure(exit, {
        _tag: "WorktreeMcpFailure",
        code: "operation_failed",
        message: expect.stringContaining("Unable to restore the handed-off edits"),
      });
      expect(harness.steps).toEqual(["prepare", "discard"]);
      expect(harness.dispatch).not.toHaveBeenCalled();
    });
  });
});

describe("t3_worktree_status", () => {
  it.effect("reports an attached thread's worktree and branch", () => {
    const harness = makeHarness({
      thread: {
        worktreePath: "/worktrees/project/existing",
        branch: "feature/existing",
      },
      projectNewWorktreesStartFromOrigin: true,
    });
    return Effect.gen(function* () {
      const result = yield* runStatus(harness);
      expect(result).toMatchObject({
        attached: true,
        worktreePath: "/worktrees/project/existing",
        branch: "feature/existing",
        defaultStartFromOrigin: true,
      });
    });
  });
});

describe("t3_worktree_list", () => {
  const listRefs = (harness: ReturnType<typeof makeHarness>, worktreePath: string | null) =>
    Effect.gen(function* () {
      const service = yield* WorktreeMcpService.WorktreeMcpService;
      return yield* service.listRefs({ worktreePath, workspaceRoot });
    }).pipe(Effect.provide(harness.layer));

  it.effect("lists refs from the thread's worktree, or the project root once it was removed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const worktreePath = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-list-" });
      const harness = makeHarness();
      yield* listRefs(harness, worktreePath);
      yield* listRefs(harness, `${worktreePath}/removed`);
      expect(harness.listRefs.mock.calls.map(([input]) => input.cwd)).toEqual([
        worktreePath,
        workspaceRoot,
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fails instead of falling back when the worktree cannot be checked", () => {
    const harness = makeHarness({ existsFails: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(listRefs(harness, "/worktrees/project/unreadable"));
      expectTypedFailure(exit, { _tag: "PlatformError" });
      expect(harness.listRefs).not.toHaveBeenCalled();
    });
  });
});

describe("undoing a failed handoff", () => {
  const realGitLayer = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "handoff-undo-git-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  // A repository on `main` whose post-checkout hook fails, as a broken install hook does.
  const makeRepository = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "handoff-undo-" });
    const cwd = `${directory}/repo`;
    yield* fs.makeDirectory(cwd);
    const command = (args: string[]) => git.execute({ operation: "handoff-test", cwd, args });
    yield* command(["init", "-b", "main"]);
    yield* command(["config", "user.name", "Test"]);
    yield* command(["config", "user.email", "test@example.test"]);
    yield* command(["commit", "--allow-empty", "-m", "base"]);
    const hook = `${cwd}/.git/hooks/post-checkout`;
    const breakCheckout = fs
      .writeFileString(hook, "#!/bin/sh\necho 'install failed' >&2\nexit 1\n")
      .pipe(Effect.andThen(fs.chmod(hook, 0o755)));
    const fixCheckout = fs.remove(hook);
    const worktrees = command(["worktree", "list", "--porcelain"]).pipe(
      Effect.map(({ stdout }) =>
        stdout
          .split("\n")
          .filter((line) => line.startsWith("worktree "))
          .map((line) => line.slice("worktree ".length)),
      ),
    );
    const branches = command(["branch", "--format=%(refname:short)"]).pipe(
      Effect.map(({ stdout }) => stdout.split("\n").filter(Boolean)),
    );
    const harness = makeHarness({
      git: {
        listLocalBranchNames: () => git.listLocalBranchNames(cwd),
        listRefs: (input) => git.listRefs({ ...input, cwd }),
        createWorktree: (input) =>
          git.createWorktree({
            ...input,
            cwd,
            path: `${directory}/worktrees/${input.newRefName}`,
          }),
        removeWorktree: (input) => git.removeWorktree({ ...input, cwd }),
        deleteLocalBranch: (input) => git.deleteLocalBranch({ ...input, cwd }),
      },
    });
    return { directory, command, breakCheckout, fixCheckout, worktrees, branches, harness };
  });

  const handOff = (harness: ReturnType<typeof makeHarness>, branch: string) =>
    WorktreeMcpService.WorktreeMcpService.pipe(
      Effect.flatMap((service) =>
        service.handoffThread(threadId, {
          branch,
          baseRef: "main",
          startFromOrigin: false,
          runSetupScript: false,
        }),
      ),
      Effect.provide(harness.layer),
    );

  it.effect(
    "removes the worktree and branch a failed checkout hook left, so the same name works again",
    () =>
      Effect.gen(function* () {
        const repo = yield* makeRepository;
        const before = yield* repo.worktrees;
        yield* repo.breakCheckout;
        const exit = yield* Effect.exit(handOff(repo.harness, "feature/hook"));
        expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "operation_failed" });
        expect(yield* repo.worktrees).toEqual(before);
        expect(yield* repo.branches).toEqual(["main"]);
        expect(repo.harness.dispatch).not.toHaveBeenCalled();

        yield* repo.fixCheckout;
        const result = yield* handOff(repo.harness, "feature/hook");
        expect(result.branch).toBe("feature/hook");
        expect(yield* repo.branches).toEqual(["feature/hook", "main"]);
      }).pipe(Effect.provide(realGitLayer)),
  );

  it.effect("never removes a branch or worktree that existed before the call", () =>
    Effect.gen(function* () {
      const repo = yield* makeRepository;
      const existing = `${repo.directory}/existing`;
      yield* repo.command(["worktree", "add", "-b", "feature/existing", existing]);
      const before = yield* repo.worktrees;

      // A name already taken is refused before anything is created.
      const taken = yield* Effect.exit(handOff(repo.harness, "feature/existing"));
      expectTypedFailure(taken, { _tag: "WorktreeMcpFailure", code: "invalid_request" });
      // A failure that does clean up removes only what that call created.
      yield* repo.breakCheckout;
      yield* Effect.exit(handOff(repo.harness, "feature/broken"));

      expect(yield* repo.worktrees).toEqual(before);
      expect(yield* repo.branches).toEqual(["feature/existing", "main"]);
    }).pipe(Effect.provide(realGitLayer)),
  );

  it.effect("names the worktree and branch it could not remove after a failed create", () => {
    const harness = makeHarness({
      createWorktreeFails: true,
      existingBranchWorktreePath: "/worktrees/project/feature/stuck",
      removeWorktreeFails: true,
    });
    return Effect.gen(function* () {
      // The branch check before creating finds no such branch; the lookup after the failure does.
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/stuck" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "operation_failed" });
      if (!Exit.isFailure(exit)) return;
      const message = String(Cause.squash(exit.cause));
      expect(message).toContain("Unable to create the worktree");
      expect(message).toContain(
        "Could not remove the worktree at '/worktrees/project/feature/stuck' and branch 'feature/stuck'",
      );
    });
  });

  it.effect("names the worktree and branch it could not remove after a failed binding", () => {
    const harness = makeHarness({ dispatchFails: true, deleteLocalBranchFails: true });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(runHandoff(harness, { branch: "feature/unbound" }));
      expectTypedFailure(exit, { _tag: "WorktreeMcpFailure", code: "operation_failed" });
      if (!Exit.isFailure(exit)) return;
      const message = String(Cause.squash(exit.cause));
      expect(message).toContain("Unable to re-point the thread at the worktree");
      expect(message).toContain(
        "Could not remove the worktree at '/worktrees/project/feature/unbound' and branch 'feature/unbound'",
      );
    });
  });
});
