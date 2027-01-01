import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  type OrchestrationProjectShell,
  ProjectId,
  type Project,
  projectCreateHasDefaults,
  type ProjectCreatePayload,
  type ProjectUpdatePayload,
  type ProjectSnapshot,
  type ServerSettings as ServerSettingsValue,
  type ServerSettingsError,
  type ThreadId,
} from "@weave/contracts";
import * as KeyedLock from "@weave/shared/KeyedLock";
import { resolveProjectDefaults } from "@weave/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { withCommandMetrics } from "../observability/Metrics.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  decodeProjectCommandRejection,
  encodeProjectCommandRejection,
  planProjectCommand,
  type ProjectCommand,
} from "../orchestration-v2/ProjectCommands.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import type { DeletionScope } from "../orchestration-v2/deletionScope.ts";
import { planThreadDeletion } from "../orchestration-v2/ThreadDeletion.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeIsManagedWorktreePath } from "../worktreesDirectory.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import { makeIsWorktreeContainer } from "./worktreeContainer.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { actingFor, callerHome, theServer } from "../profiles/callerHome.ts";

export interface ProjectCreateInput extends ProjectCreatePayload {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
}

export interface ProjectUpdateInput extends ProjectUpdatePayload {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
}

export interface ProjectBootstrapInput extends ProjectCreateInput {}

export interface ProjectDeleteInput {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
  readonly force?: boolean;
  /** Erases the words of its threads too. Only for a person, who was asked about exactly these. */
  readonly erase?: { readonly confirmed: string };
}

export class ProjectNotFoundError extends Schema.TaggedError<ProjectNotFoundError>()(
  "ProjectNotFoundError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project ${this.projectId} was not found.`;
  }
}

export class ProjectConflictError extends Schema.TaggedError<ProjectConflictError>()(
  "ProjectConflictError",
  {
    projectId: ProjectId,
    workspaceRoot: Schema.String,
    conflictingProjectId: ProjectId,
  },
) {
  override get message(): string {
    return `Workspace ${this.workspaceRoot} already belongs to project ${this.conflictingProjectId}.`;
  }
}

export class ProjectNotEmptyError extends Schema.TaggedError<ProjectNotEmptyError>()(
  "ProjectNotEmptyError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project ${this.projectId} is not empty.`;
  }
}

/** Threads came or went after the person was asked, so nobody confirmed erasing these. */
export class ProjectThreadsChangedError extends Schema.TaggedError<ProjectThreadsChangedError>()(
  "ProjectThreadsChangedError",
  { projectId: ProjectId, confirmedAreDeleted: Schema.Boolean },
) {
  override get message(): string {
    return this.confirmedAreDeleted
      ? "Another thread was added meanwhile, so the project stays. The threads you confirmed are deleted."
      : "The project's threads have changed since you were asked. Nothing was deleted.";
  }
}

/** A change the project's rules refuse, such as an invalid script ID: the caller's input is wrong, nothing failed. */
export class ProjectInvalidError extends Schema.TaggedError<ProjectInvalidError>()(
  "ProjectInvalidError",
  { projectId: ProjectId, detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ProjectOperationError extends Schema.TaggedError<ProjectOperationError>()(
  "ProjectOperationError",
  {
    operation: Schema.Literals([
      "normalize-workspace",
      "read-project",
      "list-projects",
      "list-threads",
      "delete-thread",
      "preview-deletion",
      "dispatch-project-command",
    ]),
    projectId: Schema.optional(ProjectId),
    workspaceRoot: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Project operation '${this.operation}' failed${this.projectId === undefined ? "" : ` for ${this.projectId}`}.`;
  }
}

/** All an agent learns of a project that another profile uses too. */
export const PROJECT_USED_ELSEWHERE =
  "This project is used elsewhere too, so only the user can delete, archive or move it, or change its scripts and defaults.";

export type ProjectServiceError =
  | ProjectNotFoundError
  | ProjectConflictError
  | ProjectNotEmptyError
  | ProjectThreadsChangedError
  | ProjectInvalidError
  | ProjectOperationError;

export class ProjectService extends Context.Service<
  ProjectService,
  {
    readonly create: (input: ProjectCreateInput) => Effect.Effect<Project, ProjectServiceError>;
    readonly bootstrap: (
      input: ProjectBootstrapInput,
    ) => Effect.Effect<
      { readonly project: Project; readonly created: boolean },
      ProjectServiceError
    >;
    readonly update: (input: ProjectUpdateInput) => Effect.Effect<Project, ProjectServiceError>;
    readonly delete: (input: ProjectDeleteInput) => Effect.Effect<Project, ProjectServiceError>;
    /** What a deletion would erase, from the same rows that it reads. */
    readonly previewDeletion: (
      input: { readonly projectId: ProjectId } | { readonly threadIds: ReadonlyArray<ThreadId> },
    ) => Effect.Effect<
      {
        readonly threadCount: number;
        readonly hasSideChats: boolean;
        readonly hasSubagents: boolean;
        readonly hasForks: boolean;
        readonly confirmed: Readonly<Record<string, string>>;
      },
      ProjectServiceError
    >;
    readonly getById: (
      projectId: ProjectId,
      options?: { readonly includeDeleted?: boolean },
    ) => Effect.Effect<Option.Option<Project>, ProjectOperationError>;
    readonly getByWorkspaceRoot: (
      workspaceRoot: string,
      options?: { readonly includeDeleted?: boolean },
    ) => Effect.Effect<Option.Option<Project>, ProjectOperationError>;
    /**
     * Where to scan `cwd`'s workspace inventory. A thread's removed managed worktree scans its
     * project, which turn start recreates the worktree from; anything else, or a failure, is `cwd`.
     */
    readonly workspaceScanDirectory: (cwd: string) => Effect.Effect<string>;
    readonly snapshot: Effect.Effect<ProjectSnapshot, ProjectOperationError>;
    /**
     * A page of active projects in creation order, each with its repository
     * identity resolved, so a caller can match projects by repository.
     */
    readonly listPage: (input: {
      readonly cursor: number;
      readonly limit: number;
    }) => Effect.Effect<
      { readonly projects: ReadonlyArray<Project>; readonly nextCursor: number | null },
      ProjectOperationError
    >;
    /** Refuses an agent what takes effect for every thread in a project of several profiles. */
    readonly requireOnlyHere: (projectId: ProjectId) => Effect.Effect<void, ProjectServiceError>;
    readonly getShell: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<OrchestrationProjectShell>, ProjectOperationError>;
    readonly listShells: (options?: {
      readonly projectIds?: ReadonlyArray<ProjectId>;
    }) => Effect.Effect<ReadonlyArray<OrchestrationProjectShell>, ProjectOperationError>;
  }
>()("weave/project/ProjectService") {}

export const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const threadProjections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const legacyImporter = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const isManagedWorktreePath = yield* makeIsManagedWorktreePath;
  const isWorktreeContainer = yield* makeIsWorktreeContainer.pipe(
    Effect.provide(ProcessRunner.layer),
  );
  const projectLocks = yield* KeyedLock.make<ProjectId>();
  const workspaceLocks = yield* KeyedLock.make<string>();
  const readSettings = (projectId?: ProjectId) =>
    serverSettings.settingsOfCaller.pipe(
      Effect.mapError(
        (cause) =>
          new ProjectOperationError({
            operation: "read-project",
            ...(projectId === undefined ? {} : { projectId }),
            cause,
          }),
      ),
    );

  const toProject = (
    row: ProjectStore.ProjectRow,
    enrichment: ProjectEnrichmentService.ProjectEnrichment | null,
  ): Project => ({
    id: row.projectId,
    title: row.title,
    workspaceRoot: row.workspaceRoot,
    repositoryIdentity: enrichment?.repositoryIdentity ?? null,
    faviconPath: row.faviconPath ?? enrichment?.faviconPath ?? null,
    defaultModelSelection: row.defaultModelSelection,
    defaultThreadEnvMode: row.defaultThreadEnvMode,
    autoPull: row.autoPull,
    projectIcon: row.projectIcon,
    scripts: row.scripts,
    pinnedAt: row.pinnedAt,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  });

  const hydrate = Effect.fn("ProjectService.hydrate")(function* (
    row: ProjectStore.ProjectRow,
    settings?: ServerSettingsValue,
  ) {
    const enrichment =
      row.deletedAt === null
        ? yield* projectEnrichment.getAvailable(row.workspaceRoot)
        : yield* projectEnrichment.peek(row.workspaceRoot);
    const project = toProject(row, enrichment);
    return {
      ...project,
      ...resolveProjectDefaults(settings ?? (yield* readSettings(row.projectId)), project),
    };
  });

  const readRow = (projectId: ProjectId, options?: { readonly includeDeleted?: boolean }) =>
    projects
      .get(projectId, options)
      .pipe(
        Effect.mapError(
          (cause) => new ProjectOperationError({ operation: "read-project", projectId, cause }),
        ),
      );

  const normalizeWorkspaceRoot = (input: {
    readonly projectId?: ProjectId;
    readonly workspaceRoot: string;
    readonly createIfMissing?: boolean;
  }) =>
    workspacePaths
      .normalizeWorkspaceRoot(input.workspaceRoot, {
        createIfMissing: input.createIfMissing ?? false,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProjectOperationError({
              operation: "normalize-workspace",
              ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
              workspaceRoot: input.workspaceRoot,
              cause,
            }),
        ),
      );

  const rejectWorktreeContainer = Effect.fn("ProjectService.rejectWorktreeContainer")(function* (
    projectId: ProjectId,
    workspaceRoot: string,
  ) {
    if (!(yield* isWorktreeContainer(workspaceRoot))) return;
    return yield* new ProjectInvalidError({
      projectId,
      detail: `${workspaceRoot} holds a repository's worktrees but is not a checkout itself. Add one of its worktrees as the project instead.`,
    });
  });

  const commit = Effect.fn("ProjectService.commit")(function* (command: ProjectCommand) {
    const { projectId } = command;
    const dispatchError = (cause: unknown) =>
      new ProjectOperationError({ operation: "dispatch-project-command", projectId, cause });
    const workspaceRoot = command.type === "project.delete" ? undefined : command.workspaceRoot;
    const planAndCommit = Effect.gen(function* () {
      const project = Option.getOrUndefined(yield* readRow(projectId, { includeDeleted: true }));
      const workspaceOwner =
        workspaceRoot === undefined
          ? undefined
          : Option.getOrUndefined(
              yield* projects
                .findActiveByWorkspaceRoot(workspaceRoot)
                .pipe(Effect.mapError(dispatchError)),
            );
      const now = yield* DateTime.now;
      const eventId = yield* idAllocator.allocate
        .event({ commandId: command.commandId })
        .pipe(Effect.mapError(dispatchError));
      const planned = planProjectCommand({
        command,
        state: { project, workspaceOwner },
        eventId,
        now,
      });
      if (Result.isSuccess(planned)) {
        const accepted = {
          commandId: command.commandId,
          projectId,
          commandType: command.type,
          acceptedAt: now,
          event: planned.success,
        };
        const defaults =
          command.type !== "project.delete" &&
          (command.type === "project.create"
            ? projectCreateHasDefaults(command)
            : command.defaultModelSelection !== undefined ||
              command.scripts !== undefined ||
              command.defaultThreadEnvMode !== undefined ||
              command.autoPull !== undefined)
            ? command
            : undefined;
        const { receipt } = yield* defaults !== undefined
          ? serverSettings.withProjectDefaultsWrite(
              projectId,
              command.commandId,
              defaults,
              (writeDefaults: Effect.Effect<void, ServerSettingsError>) =>
                eventSink.commitProjectCommand({ ...accepted, writeDefaults }),
            )
          : eventSink.commitProjectCommand(accepted);
        return receipt;
      }
      return yield* eventSink.commitRejectedProjectCommand({
        commandId: command.commandId,
        projectId,
        commandType: command.type,
        rejectedAt: now,
        error: encodeProjectCommandRejection(planned.failure),
      });
    });
    const receipt = yield* projectLocks
      .withLock(
        projectId,
        workspaceRoot === undefined
          ? planAndCommit
          : workspaceLocks.withLock(workspaceRoot, planAndCommit),
      )
      .pipe(Effect.mapError(dispatchError));
    if (receipt.projectId !== projectId || receipt.commandType !== command.type) {
      return yield* dispatchError(
        `Command ${command.commandId} was already used by ${receipt.commandType} for ${receipt.projectId}.`,
      );
    }
    // Retries re-plan against their own effects; the first receipt determines the outcome.
    if (receipt.status === "accepted") return;
    const rejection = Option.getOrUndefined(decodeProjectCommandRejection(receipt.error));
    switch (rejection?._tag) {
      case "ProjectWorkspaceConflictError":
        return yield* new ProjectConflictError({
          projectId,
          workspaceRoot: rejection.workspaceRoot,
          conflictingProjectId: rejection.conflictingProjectId,
        });
      case "ProjectCommandMissingProjectError":
        return yield* new ProjectNotFoundError({ projectId });
      case "ProjectCommandInvariantError":
        return yield* new ProjectInvalidError({ projectId, detail: rejection.detail });
      default:
        return yield* dispatchError(
          rejection ?? receipt.error ?? "The command was previously rejected.",
        );
    }
  }, withCommandMetrics);

  const readCommitted = Effect.fn("ProjectService.readCommitted")(function* (
    projectId: ProjectId,
    settings?: ServerSettingsValue,
  ) {
    const row = yield* readRow(projectId, { includeDeleted: true });
    if (Option.isNone(row)) {
      return yield* new ProjectOperationError({
        operation: "read-project",
        projectId,
        cause: "The accepted project command did not produce a project row.",
      });
    }
    return yield* hydrate(row.value, settings);
  });

  const getById: ProjectService["Service"]["getById"] = Effect.fn("ProjectService.getById")(
    function* (projectId, options) {
      const row = yield* readRow(projectId, options);
      return Option.isNone(row) ? Option.none() : Option.some(yield* hydrate(row.value));
    },
  );

  const workspaceScanDirectory = Effect.fn("ProjectService.workspaceScanDirectory")(
    function* (cwd: string) {
      if (yield* fileSystem.exists(cwd).pipe(Effect.orElseSucceed(() => true))) return cwd;
      if (!(yield* isManagedWorktreePath(cwd))) return cwd;
      const snapshot = yield* Effect.flatten(
        threadProjections.readShellSnapshot({ worktreePath: cwd }),
      ).pipe(actingFor(theServer("finds the project of a folder, whichever thread uses it")));
      const thread = [...snapshot.threads, ...snapshot.archivedThreads].find(
        (candidate) => candidate.branch !== null,
      );
      if (thread === undefined) return cwd;
      return Option.getOrUndefined(yield* readRow(thread.projectId))?.workspaceRoot ?? cwd;
    },
    (effect, cwd) => Effect.orElseSucceed(effect, () => cwd),
  );

  const getByWorkspaceRoot: ProjectService["Service"]["getByWorkspaceRoot"] = Effect.fn(
    "ProjectService.getByWorkspaceRoot",
  )(function* (workspaceRoot, options) {
    const normalized = yield* normalizeWorkspaceRoot({ workspaceRoot });
    const row = yield* (
      options?.includeDeleted === true
        ? projects
            .list({ includeDeleted: true })
            .pipe(
              Effect.map((rows) =>
                Option.fromUndefinedOr(rows.find((row) => row.workspaceRoot === normalized)),
              ),
            )
        : projects.findActiveByWorkspaceRoot(normalized)
    ).pipe(
      Effect.mapError((cause) => new ProjectOperationError({ operation: "list-projects", cause })),
    );
    return Option.isNone(row) ? Option.none() : Option.some(yield* hydrate(row.value));
  });

  /** Refuses an agent once a thread of another profile is in the project. */
  const readThreadsToChange = Effect.fn("ProjectService.readThreadsToChange")(
    function* (projectId: ProjectId) {
      const snapshot = yield* threadProjections
        .getShellSnapshot({ projectId })
        .pipe(actingFor(theServer("a project and its threads of every profile change together")));
      const threads = [...snapshot.threads, ...snapshot.archivedThreads];
      const { getThreadHome, hasProfiles } = threadProjections;
      const caller = yield* callerHome(getThreadHome, hasProfiles);
      if (
        caller !== undefined &&
        (yield* hasProfiles) &&
        threads.some(({ homeProfileId }) => homeProfileId !== caller.homeProfileId)
      )
        return yield* new ProjectInvalidError({ projectId, detail: PROJECT_USED_ELSEWHERE });
      return threads;
    },
    (effect, projectId) =>
      Effect.mapError(effect, (cause) =>
        cause._tag === "ProjectInvalidError"
          ? cause
          : new ProjectOperationError({ operation: "list-threads", projectId, cause }),
      ),
  );

  /** What goes with a project. Refused if threads of another profile are among it. */
  const readDeletionScope = Effect.fn("ProjectService.readDeletionScope")(function* (
    projectId: ProjectId,
  ) {
    yield* readThreadsToChange(projectId);
    return yield* threadProjections
      .getDeletionScope({ projectId })
      .pipe(
        Effect.mapError(
          (cause) => new ProjectOperationError({ operation: "list-threads", projectId, cause }),
        ),
      );
  });

  const create: ProjectService["Service"]["create"] = Effect.fn("ProjectService.create")(
    function* (input) {
      const workspaceRoot = yield* normalizeWorkspaceRoot({
        projectId: input.projectId,
        workspaceRoot: input.workspaceRoot,
        createIfMissing: input.createWorkspaceRootIfMissing ?? false,
      });
      yield* rejectWorktreeContainer(input.projectId, workspaceRoot);
      yield* commit({
        type: "project.create",
        commandId: input.commandId,
        projectId: input.projectId,
        title: input.title,
        workspaceRoot,
        ...(input.defaultModelSelection === undefined
          ? {}
          : { defaultModelSelection: input.defaultModelSelection }),
        ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
      });
      yield* projectEnrichment.invalidate([workspaceRoot]);
      const settings = projectCreateHasDefaults(input)
        ? undefined
        : yield* readSettings(input.projectId).pipe(
            Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
          );
      return yield* readCommitted(input.projectId, settings);
    },
  );

  const update: ProjectService["Service"]["update"] = Effect.fn("ProjectService.update")(
    function* (input) {
      const existing = yield* readRow(input.projectId);
      if (Option.isNone(existing)) {
        return yield* new ProjectNotFoundError({ projectId: input.projectId });
      }
      const previousRoot = existing.value.workspaceRoot;
      const workspaceRoot =
        input.workspaceRoot === undefined
          ? previousRoot
          : yield* normalizeWorkspaceRoot({
              projectId: input.projectId,
              workspaceRoot: input.workspaceRoot,
            });
      if (workspaceRoot !== previousRoot) {
        yield* rejectWorktreeContainer(input.projectId, workspaceRoot);
      }
      // These take effect for every thread in the project; a title and an icon only show.
      if (
        workspaceRoot !== previousRoot ||
        input.archived === true ||
        input.scripts !== undefined ||
        input.defaultModelSelection !== undefined ||
        input.defaultThreadEnvMode !== undefined ||
        input.autoPull !== undefined
      )
        yield* readThreadsToChange(input.projectId);
      yield* commit({
        type: "project.meta.update",
        commandId: input.commandId,
        projectId: input.projectId,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(workspaceRoot === previousRoot ? {} : { workspaceRoot }),
        ...(input.defaultModelSelection === undefined
          ? {}
          : { defaultModelSelection: input.defaultModelSelection }),
        ...(input.autoPull === undefined ? {} : { autoPull: input.autoPull }),
        ...(input.projectIcon === undefined ? {} : { projectIcon: input.projectIcon }),
        ...(input.faviconPath === undefined ? {} : { faviconPath: input.faviconPath }),
        ...(input.defaultThreadEnvMode === undefined
          ? {}
          : { defaultThreadEnvMode: input.defaultThreadEnvMode }),
        ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
        ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
        ...(input.archived === undefined ? {} : { archived: input.archived }),
      });
      if (workspaceRoot !== previousRoot || input.faviconPath !== undefined) {
        yield* projectEnrichment.invalidate([previousRoot, workspaceRoot]);
      }
      return yield* readCommitted(input.projectId);
    },
  );

  const bootstrap: ProjectService["Service"]["bootstrap"] = Effect.fn("ProjectService.bootstrap")(
    function* (input) {
      const existing = yield* getByWorkspaceRoot(input.workspaceRoot);
      if (Option.isSome(existing)) return { project: existing.value, created: false };
      return { project: yield* create(input), created: true };
    },
  );

  const deleteChildThread = Effect.fn("ProjectService.deleteChildThread")(function* (
    input: ProjectDeleteInput,
    threadId: ThreadId,
  ) {
    yield* legacyImporter.ensureTranscript(threadId);
    const projection = yield* threadProjections.getThreadRecords(threadId, [
      "runs",
      "attempts",
      "nodes",
      "runtimeRequests",
      "subagents",
      "providerSessions",
    ]);
    if (projection.thread.deletedAt !== null) return;
    const command = {
      type: "thread.delete" as const,
      commandId: CommandId.make(`${input.commandId}:delete-thread:${threadId}`),
      threadId,
      ...(input.erase === undefined ? {} : { erase: input.erase }),
    };
    const now = yield* DateTime.now;
    const plan = yield* planThreadDeletion({
      command,
      projection,
      attachmentIds: yield* threadProjections.getThreadAttachmentIds(threadId),
      now,
      idAllocator,
    });
    const committed = yield* eventSink.commitCommand({
      commandId: command.commandId,
      commandType: command.type,
      threadId,
      acceptedAt: now,
      events: plan.events,
      effects: plan.effects,
    });
    if (
      committed.receipt.threadId !== command.threadId ||
      committed.receipt.commandType !== command.type
    ) {
      return yield* Effect.fail("The thread deletion command ID belongs to a different command.");
    }
    if (committed.receipt.status === "rejected") {
      return yield* Effect.fail(
        committed.receipt.error ?? "Thread deletion was previously rejected.",
      );
    }
  });

  // Delete children durably before the project so a failed cascade can be retried.
  const deleteEach = (input: ProjectDeleteInput, threads: DeletionScope["threads"]) =>
    Effect.forEach(
      threads,
      (thread) =>
        threadCommands.withLock(thread.id, deleteChildThread(input, thread.id)).pipe(
          Effect.mapError(
            (cause) =>
              new ProjectOperationError({
                operation: "delete-thread",
                projectId: input.projectId,
                cause,
              }),
          ),
        ),
      { concurrency: 1, discard: true },
    );

  const deleteChildThreads = Effect.fn("ProjectService.deleteChildThreads")(function* (
    input: ProjectDeleteInput,
  ) {
    const { projectId } = input;
    const { threads: projectThreads, confirmed } = yield* readDeletionScope(projectId);
    if (projectThreads.length > 0 && input.force !== true) {
      return yield* new ProjectNotEmptyError({ projectId });
    }
    if (input.erase !== undefined && input.erase.confirmed !== confirmed)
      return yield* new ProjectThreadsChangedError({ projectId, confirmedAreDeleted: false });
    yield* deleteEach(input, projectThreads);
    const { threads: late } = yield* readDeletionScope(projectId);
    // Helpers go along unasked, and a provider may have reported one meanwhile. Nothing else may.
    if (late.some(({ part }) => part !== "helper") || (late.length > 0 && input.force !== true))
      return yield* new ProjectThreadsChangedError({
        projectId,
        confirmedAreDeleted: projectThreads.length > 0,
      });
    yield* deleteEach(input, late);
  });

  // Best-effort cleanup releases disabled instances kept alive by overrides; crashes have no replay to revisit deletion.
  const clearProjectSettingsOverrides = (projectId: ProjectId) =>
    serverSettings
      .pruneProjectSettingsOverrides((id) => (id === projectId ? "deleted" : "active"))
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `Failed to clear settings overrides for deleted project ${projectId}.`,
            cause,
          ),
        ),
      );

  const deleteProject: ProjectService["Service"]["delete"] = Effect.fn("ProjectService.delete")(
    function* (input) {
      const { projectId } = input;
      const { workspaceRoot, isFirstDelete } = yield* threadCommands.withDeletionLock(
        Effect.gen(function* () {
          // Under the lock, or the same deletion sent twice would compare its threads with none.
          // Deleted rows too, so retries replay receipts and other command ids fail as not found.
          const existing = yield* readRow(projectId, { includeDeleted: true });
          if (Option.isNone(existing)) return yield* new ProjectNotFoundError({ projectId });
          const { workspaceRoot, deletedAt } = existing.value;
          const isFirstDelete = deletedAt === null;
          yield* eventSink
            .whileDeletingProject(
              projectId,
              Effect.gen(function* () {
                if (isFirstDelete) yield* deleteChildThreads(input);
                yield* commit({ type: "project.delete", commandId: input.commandId, projectId });
              }),
            )
            .pipe(
              Effect.catchTags({
                SqlError: (cause) =>
                  new ProjectOperationError({ operation: "delete-thread", projectId, cause }),
              }),
            );
          return { workspaceRoot, isFirstDelete };
        }),
      );
      if (isFirstDelete) {
        yield* clearProjectSettingsOverrides(projectId);
      }
      yield* projectEnrichment.invalidate([workspaceRoot]);
      return yield* readCommitted(projectId);
    },
  );

  const enrichShell = (shell: OrchestrationProjectShell, settings: ServerSettingsValue) =>
    projectEnrichment.getAvailable(shell.workspaceRoot).pipe(
      Effect.map((enrichment) => ({
        ...shell,
        ...resolveProjectDefaults(settings, shell),
        repositoryIdentity: enrichment.repositoryIdentity,
      })),
    );

  const getShell: ProjectService["Service"]["getShell"] = Effect.fn("ProjectService.getShell")(
    function* (projectId) {
      const shell = yield* projects
        .getShell(projectId)
        .pipe(
          Effect.mapError(
            (cause) => new ProjectOperationError({ operation: "read-project", projectId, cause }),
          ),
        );
      return Option.isNone(shell)
        ? shell
        : Option.some(yield* enrichShell(shell.value, yield* readSettings(projectId)));
    },
  );

  const listShells: ProjectService["Service"]["listShells"] = Effect.fn(
    "ProjectService.listShells",
  )(function* (options) {
    const shells = yield* projects
      .listShells(options)
      .pipe(
        Effect.mapError(
          (cause) => new ProjectOperationError({ operation: "list-projects", cause }),
        ),
      );
    const settings = yield* readSettings();
    return yield* Effect.forEach(shells, (shell) => enrichShell(shell, settings), {
      concurrency: 16,
    });
  });

  const listRows = projects
    .list()
    .pipe(
      Effect.mapError((cause) => new ProjectOperationError({ operation: "list-projects", cause })),
    );

  const snapshot = Effect.gen(function* () {
    const rows = yield* listRows;
    const settings = yield* readSettings();
    const hydrated = yield* Effect.forEach(rows, (row) => hydrate(row, settings), {
      concurrency: 8,
    });
    return {
      projects: hydrated,
      updatedAt: DateTime.formatIso(yield* DateTime.now),
    } satisfies ProjectSnapshot;
  });

  const listPage: ProjectService["Service"]["listPage"] = Effect.fn("ProjectService.listPage")(
    function* ({ cursor, limit }) {
      const rows = (yield* listRows).filter((project) => project.deletedAt === null);
      const settings = yield* readSettings();
      const projects = yield* Effect.forEach(
        rows.slice(cursor, cursor + limit),
        (row) =>
          hydrate(row, settings).pipe(
            Effect.filterOrElse(
              (project) => project.repositoryIdentity !== null,
              (project) =>
                projectEnrichment
                  .readRepositoryIdentity(project.workspaceRoot)
                  .pipe(Effect.map((repositoryIdentity) => ({ ...project, repositoryIdentity }))),
            ),
          ),
        { concurrency: 8 },
      );
      return { projects, nextCursor: cursor + limit < rows.length ? cursor + limit : null };
    },
  );

  return ProjectService.of({
    create,
    bootstrap,
    update,
    delete: deleteProject,
    previewDeletion: Effect.fn("ProjectService.previewDeletion")(function* (input) {
      const ofProject =
        "projectId" in input
          ? [[input.projectId, yield* readDeletionScope(input.projectId)] as const]
          : null;
      const answer = Effect.gen(function* () {
        const scopes: ReadonlyArray<readonly [string, DeletionScope]> =
          ofProject ??
          // Of the threads that are named, only those the caller may know.
          (yield* Effect.forEach(
            "threadIds" in input
              ? (Object.keys(
                  yield* threadProjections.getThreadTitles(input.threadIds),
                ) as Array<ThreadId>)
              : [],
            (threadId) =>
              threadProjections
                .getDeletionScope({ threadId })
                .pipe(Effect.map((scope) => [threadId, scope] as const)),
          ));
        const going = new Map(
          scopes.flatMap(([, { threads }]) => threads.map(({ id, part }) => [id, part] as const)),
        );
        for (const [named] of scopes)
          if (going.has(named as ThreadId)) going.set(named as ThreadId, "thread");
        const parts = [...going.values()];
        return {
          threadCount: parts.filter((part) => part === "thread").length,
          hasSideChats: parts.includes("side-chat"),
          hasSubagents: parts.includes("helper"),
          hasForks: yield* threadProjections.staysInForks([...going.keys()]),
          confirmed: Object.fromEntries(scopes.map(([id, { confirmed }]) => [id, confirmed])),
        };
      });
      return yield* answer.pipe(
        Effect.mapError(
          (cause) =>
            new ProjectOperationError({
              operation: "preview-deletion",
              ...("projectId" in input ? { projectId: input.projectId } : {}),
              cause,
            }),
        ),
      );
    }),
    getById,
    getByWorkspaceRoot,
    workspaceScanDirectory,
    snapshot,
    listPage,
    requireOnlyHere: Effect.fn("ProjectService.requireOnlyHere")(function* (projectId) {
      yield* readThreadsToChange(projectId);
    }),
    getShell,
    listShells,
  });
});

export const layer = Layer.effect(ProjectService, make).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
);
