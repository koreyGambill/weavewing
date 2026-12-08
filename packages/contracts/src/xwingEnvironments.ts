import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { ProjectId } from "./baseSchemas.ts";

// CLI diagnostics stay on the server because stderr can include repository credentials.
export const XwingDiagnosticCause = Schema.Null.pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: (): unknown => undefined,
      encode: () => null,
    }),
  ),
);

/**
 * Xwing's own id for a development environment. It is unrelated to a Weave
 * `EnvironmentId`, which names the server machine that owns the environment.
 */
export const XwingEnvironmentId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8,64}$/)).pipe(
  Schema.brand("XwingEnvironmentId"),
);
export type XwingEnvironmentId = typeof XwingEnvironmentId.Type;

export const XwingEnvironmentStatus = Schema.Literals(["active", "archived"]);
export type XwingEnvironmentStatus = typeof XwingEnvironmentStatus.Type;

export const XwingRepositorySummary = Schema.Struct({
  name: Schema.String,
  /** The source checkout Xwing recorded when the repository was added. */
  sourcePath: Schema.String,
  /** The worktree path inside the environment; dehydrated into `.snapshots/` while archived. */
  path: Schema.String,
  branch: Schema.String,
  /**
   * The checkout directory existed when the server listed it. Always false in an
   * archived environment, whose worktrees are dehydrated in place until restored.
   */
  present: Schema.Boolean,
});
export type XwingRepositorySummary = typeof XwingRepositorySummary.Type;

export const XwingEnvironmentAnnotation = Schema.Struct({
  value: Schema.String,
  title: Schema.optional(Schema.String),
  createdAt: Schema.String,
});
export type XwingEnvironmentAnnotation = typeof XwingEnvironmentAnnotation.Type;

export const XwingEnvironmentCatalogHold = Schema.Struct({
  sessionId: XwingEnvironmentId,
  owner: Schema.String,
  key: Schema.String,
  label: Schema.String,
  detail: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type XwingEnvironmentCatalogHold = typeof XwingEnvironmentCatalogHold.Type;

export const XwingEnvironmentEvent = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  type: Schema.String,
  repository: Schema.optional(Schema.String),
  details: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  agent: Schema.optional(
    Schema.Struct({
      harness: Schema.String,
      session: Schema.optional(Schema.String),
    }),
  ),
});
export type XwingEnvironmentEvent = typeof XwingEnvironmentEvent.Type;

/** One entry of Xwing's environment catalog; it carries no Git state or health. */
export const XwingEnvironmentSummary = Schema.Struct({
  id: XwingEnvironmentId,
  /** The `<n>` in `~/.xwing/envs/<n>`; absent for older environments kept in place. */
  number: Schema.optional(Schema.Number),
  name: Schema.String,
  ticket: Schema.optional(Schema.String),
  status: XwingEnvironmentStatus,
  rootPath: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  archivedAt: Schema.optional(Schema.String),
  repositories: Schema.Array(XwingRepositorySummary),
  tickets: Schema.optional(Schema.Array(XwingEnvironmentAnnotation)),
  pullRequests: Schema.optional(Schema.Array(XwingEnvironmentAnnotation)),
  holds: Schema.optional(Schema.Array(XwingEnvironmentCatalogHold)),
  pinned: Schema.optional(Schema.Boolean),
});
export type XwingEnvironmentSummary = typeof XwingEnvironmentSummary.Type;

export const XwingRepositoryDetail = Schema.Struct({
  name: Schema.String,
  sourcePath: Schema.String,
  path: Schema.String,
  branch: Schema.String,
  base: Schema.String,
  remoteBase: Schema.optional(Schema.String),
  baseRevision: Schema.optional(Schema.String),
  headRevision: Schema.optional(Schema.String),
  ahead: Schema.Number,
  behind: Schema.Number,
  dirty: Schema.Boolean,
  published: Schema.Boolean,
  stale: Schema.Boolean,
  refreshResult: Schema.optional(Schema.String),
  refreshReason: Schema.optional(Schema.String),
});
export type XwingRepositoryDetail = typeof XwingRepositoryDetail.Type;

export const XwingHealthCheck = Schema.Struct({
  status: Schema.String,
  code: Schema.String,
  repository: Schema.optional(Schema.String),
  message: Schema.String,
});
export type XwingHealthCheck = typeof XwingHealthCheck.Type;

export const XwingApplicationRun = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  repository: Schema.String,
  /** Process state as Xwing reports it; `running` does not imply the app is ready. */
  status: Schema.String,
  pid: Schema.optional(Schema.Number),
  exitCode: Schema.optional(Schema.Number),
  startedAt: Schema.optional(Schema.String),
  urls: Schema.Record(Schema.String, Schema.String),
});
export type XwingApplicationRun = typeof XwingApplicationRun.Type;

export const XwingAgentSession = Schema.Struct({
  harness: Schema.String,
  session: Schema.optional(Schema.String),
  firstSeen: Schema.String,
  lastSeen: Schema.String,
});
export type XwingAgentSession = typeof XwingAgentSession.Type;

export const XwingEnvironmentDetail = Schema.Struct({
  id: XwingEnvironmentId,
  number: Schema.optional(Schema.Number),
  name: Schema.String,
  ticket: Schema.optional(Schema.String),
  tickets: Schema.optional(Schema.Array(XwingEnvironmentAnnotation)),
  pullRequests: Schema.optional(Schema.Array(XwingEnvironmentAnnotation)),
  rootPath: Schema.String,
  status: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  lifecycle: Schema.optional(
    Schema.Struct({
      action: Schema.String,
      dueAt: Schema.optional(Schema.String),
      due: Schema.Boolean,
      blocked: Schema.optional(Schema.String),
    }),
  ),
  repositories: Schema.Array(XwingRepositoryDetail),
  health: Schema.Struct({
    status: Schema.String,
    checks: Schema.Array(XwingHealthCheck),
  }),
  /** Most recent retained runs first, at most Xwing's default page. */
  applications: Schema.Struct({
    runs: Schema.Array(XwingApplicationRun),
    truncated: Schema.Boolean,
  }),
  agentSessions: Schema.Array(XwingAgentSession),
});
export type XwingEnvironmentDetail = typeof XwingEnvironmentDetail.Type;

export const XwingEnvironmentsInspectInput = Schema.Struct({
  id: XwingEnvironmentId,
});
export type XwingEnvironmentsInspectInput = typeof XwingEnvironmentsInspectInput.Type;

export const XwingOperation = Schema.Literals(["list", "inspect", "listApplications"]);
export type XwingOperation = typeof XwingOperation.Type;

export class XwingUnavailableError extends Schema.TaggedError<XwingUnavailableError>()(
  "XwingUnavailableError",
  { command: Schema.String, cause: XwingDiagnosticCause },
) {
  override get message(): string {
    return `Xwing is not available: '${this.command}' could not be started. Install Xwing or put it on the server's PATH.`;
  }
}

export class XwingUnsupportedError extends Schema.TaggedError<XwingUnsupportedError>()(
  "XwingUnsupportedError",
  { command: Schema.String, cause: XwingDiagnosticCause },
) {
  override get message(): string {
    return `Xwing '${this.command}' is too old to list environments: Weavewing needs 'xwing env list --sessions'. Update Xwing on this machine.`;
  }
}

export class XwingEnvironmentNotFoundError extends Schema.TaggedError<XwingEnvironmentNotFoundError>()(
  "XwingEnvironmentNotFoundError",
  { environmentId: Schema.String },
) {
  override get message(): string {
    return `Xwing has no active environment ${this.environmentId}; it may have been archived or removed.`;
  }
}

export class XwingCommandError extends Schema.TaggedError<XwingCommandError>()(
  "XwingCommandError",
  {
    operation: XwingOperation,
    exitCode: Schema.NullOr(Schema.Number),
    cause: XwingDiagnosticCause,
  },
) {
  override get message(): string {
    return this.exitCode === null
      ? `Xwing ${this.operation} did not complete.`
      : `Xwing ${this.operation} exited with code ${this.exitCode}.`;
  }
}

export class XwingOutputError extends Schema.TaggedError<XwingOutputError>()("XwingOutputError", {
  operation: XwingOperation,
  line: Schema.Number,
  cause: XwingDiagnosticCause,
}) {
  override get message(): string {
    return `Xwing ${this.operation} printed output this server cannot read (line ${this.line}); Xwing may be newer or older than expected.`;
  }
}

export const XwingListError = Schema.Union([
  XwingUnavailableError,
  XwingUnsupportedError,
  XwingCommandError,
  XwingOutputError,
]);
export type XwingListError = typeof XwingListError.Type;

export const XwingInspectError = Schema.Union([
  XwingUnavailableError,
  XwingEnvironmentNotFoundError,
  XwingCommandError,
  XwingOutputError,
]);
export type XwingInspectError = typeof XwingInspectError.Type;

export const XwingEnvironmentName = Schema.Struct({
  xwingEnvironmentId: XwingEnvironmentId,
  number: Schema.optionalKey(Schema.Number),
  name: Schema.String,
});

/**
 * One repository of an Xwing environment a linked machine captured for a pull: its branch,
 * unpushed commits and uncommitted edits as a bundle the puller downloads once from
 * `download.relativeUrl` on that machine. `problem` says why a requested repository was not
 * captured; a repository the puller did not ask for carries neither.
 */
export const XwingEnvironmentCapturedRepository = Schema.Struct({
  name: Schema.String,
  /** The checkout's `repositoryGroupingKeyOf`, which a puller matches its projects by; null without a Git remote. */
  repositoryKey: Schema.NullOr(Schema.String),
  workspace: Schema.optionalKey(
    Schema.Struct({
      tip: Schema.String,
      branch: Schema.NullOr(Schema.String),
      snapshot: Schema.Boolean,
      download: Schema.Struct({
        relativeUrl: Schema.String,
        sizeBytes: Schema.Number,
        sha256: Schema.String,
      }),
    }),
  ),
  problem: Schema.optionalKey(Schema.String),
});
export type XwingEnvironmentCapturedRepository = typeof XwingEnvironmentCapturedRepository.Type;

export const XwingEnvironmentTransferDownload = Schema.Struct({
  download: Schema.Struct({
    relativeUrl: Schema.String,
    sizeBytes: Schema.Number,
    sha256: Schema.String,
  }),
  filtered: Schema.Array(Schema.String),
});
export type XwingEnvironmentTransferDownload = typeof XwingEnvironmentTransferDownload.Type;

export const XwingEnvironmentTransferReceipt = Schema.Struct({
  merged: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  skipped: Schema.Array(Schema.String),
  filtered: Schema.Array(Schema.String),
});
export type XwingEnvironmentTransferReceipt = typeof XwingEnvironmentTransferReceipt.Type;

export const XwingEnvironmentCapture = Schema.Struct({
  ...XwingEnvironmentName.fields,
  repositories: Schema.Array(XwingEnvironmentCapturedRepository),
  /** Optional env-owned `.evidence` archive (`~/.xwing/evidence/envs/<id>`), remapped on arrival. */
  evidence: Schema.optionalKey(XwingEnvironmentTransferDownload),
  /** Optional env-local `.scratch/` archive (`<env>/.scratch/`), published into `<dest-env>/.scratch/`. */
  scratch: Schema.optionalKey(XwingEnvironmentTransferDownload),
});
export type XwingEnvironmentCapture = typeof XwingEnvironmentCapture.Type;

/** What a pull did with one repository of the linked machine's environment. */
export const XwingEnvironmentPullRepository = Schema.Union([
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literal("pulled"),
    projectId: ProjectId,
    branch: Schema.String,
    worktreePath: Schema.String,
    /** The linked machine's branch name, when it already existed here and this one is new. */
    renamedFrom: Schema.optionalKey(Schema.String),
    /** Whether uncommitted edits came along and are uncommitted here too. */
    uncommittedEdits: Schema.Boolean,
    /** The repository, its branch on the linked machine and the commit that landed. */
    repositoryKey: Schema.optionalKey(Schema.String),
    sourceBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
    tip: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literals(["skipped", "failed"]),
    reason: Schema.String,
  }),
]);
export type XwingEnvironmentPullRepository = typeof XwingEnvironmentPullRepository.Type;

export const XwingEnvironmentPullResult = Schema.Struct({
  source: XwingEnvironmentName,
  /**
   * The environment here, once Xwing prepared it, even when a repository then failed. Nothing is
   * bound to it. Its number and name are absent when Xwing's catalog could not be read.
   */
  environment: Schema.optionalKey(
    Schema.Struct({
      xwingEnvironmentId: XwingEnvironmentId,
      number: Schema.optionalKey(Schema.Number),
      name: Schema.optionalKey(Schema.String),
    }),
  ),
  repositories: Schema.Array(XwingEnvironmentPullRepository),
  /** Env-owned `.evidence` merged into the destination environment's `~/.xwing/evidence/envs/<dest-id>`. */
  evidence: Schema.optionalKey(XwingEnvironmentTransferReceipt),
  /** Env-local `.scratch/` files merged into the destination environment's `<dest-env>/.scratch/`. */
  scratch: Schema.optionalKey(XwingEnvironmentTransferReceipt),
});
export type XwingEnvironmentPullResult = typeof XwingEnvironmentPullResult.Type;
