import * as Schema from "effect/Schema";

import { EnvironmentId, NonNegativeInt, ProjectId, ThreadId } from "./baseSchemas.ts";
import { XwingEnvironmentId } from "./xwingEnvironments.ts";

export const WorkMapStage = Schema.Literals([
  "briefed",
  "implementing",
  "in_review",
  "fixing",
  "ready_to_land",
  "batch_and_verify",
  "landed",
  "your_qa",
]);
export type WorkMapStage = typeof WorkMapStage.Type;

export const WorkMapPieceState = Schema.Literals([
  "working",
  "waiting",
  "blocked",
  "waits_on_you",
  "failing",
  "done",
  "not_started",
  "stalled",
  "unknown",
]);
export type WorkMapPieceState = typeof WorkMapPieceState.Type;

export const WorkMapLaneState = Schema.Literals([
  "working",
  "waiting",
  "idle",
  "idle_tree",
  "waits_on_you",
  "failing",
  "unknown",
]);
export type WorkMapLaneState = typeof WorkMapLaneState.Type;

export const WorkMapPieceKind = Schema.Literals(["xwing", "worktree", "branch"]);
export type WorkMapPieceKind = typeof WorkMapPieceKind.Type;

export const WorkMapParticipantRole = Schema.Literals([
  "lead",
  "implementation",
  "review",
  "test",
  "other",
]);
export type WorkMapParticipantRole = typeof WorkMapParticipantRole.Type;

export const WorkMapParticipantStatus = Schema.Literals([
  "running",
  "waiting",
  "completed",
  "failed",
  "idle",
]);
export type WorkMapParticipantStatus = typeof WorkMapParticipantStatus.Type;

export const WorkMapGateSignal = Schema.Struct({
  status: Schema.Literals(["running", "passed", "failed"]),
  command: Schema.String,
  source: Schema.Literals(["xwing_event", "command"]),
  at: Schema.String,
  /** True when the gate ran against the current commit on a clean tree. */
  fresh: Schema.Boolean,
  exitCode: Schema.optional(Schema.Int),
});
export type WorkMapGateSignal = typeof WorkMapGateSignal.Type;

export const WorkMapReviewSignal = Schema.Struct({
  status: Schema.Literals(["running", "waiting", "completed", "failed"]),
  at: Schema.String,
  /** True when the review completed after the latest implementation run or code mutation. */
  fresh: Schema.Boolean,
  threadId: ThreadId,
});
export type WorkMapReviewSignal = typeof WorkMapReviewSignal.Type;

export const WorkMapLandSignal = Schema.Struct({
  source: Schema.Literals(["xwing_event", "command", "git_ancestry", "git_cherry"]),
  at: Schema.String,
  commit: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
});
export type WorkMapLandSignal = typeof WorkMapLandSignal.Type;

export const WorkMapGitSignal = Schema.Struct({
  branch: Schema.String,
  base: Schema.optional(Schema.String),
  headRevision: Schema.optional(Schema.String),
  ahead: NonNegativeInt,
  behind: NonNegativeInt,
  dirty: Schema.Boolean,
  published: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
  pinned: Schema.optional(Schema.Boolean),
});
export type WorkMapGitSignal = typeof WorkMapGitSignal.Type;

export const WorkMapPullRequestLink = Schema.Struct({
  url: Schema.String,
  title: Schema.optional(Schema.String),
  host: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.String),
  number: Schema.optional(Schema.Int),
  state: Schema.optional(Schema.String),
  source: Schema.Literals(["xwing_manifest", "xwing_event", "thread_link"]),
});
export type WorkMapPullRequestLink = typeof WorkMapPullRequestLink.Type;

export const WorkMapTicketLink = Schema.Struct({
  value: Schema.String,
  title: Schema.optional(Schema.String),
  source: Schema.Literals(["xwing_manifest"]),
});
export type WorkMapTicketLink = typeof WorkMapTicketLink.Type;

export const WorkMapPieceParticipant = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  role: WorkMapParticipantRole,
  status: WorkMapParticipantStatus,
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  waitingOnUserCount: NonNegativeInt,
  waitingOnUserSince: Schema.NullOr(Schema.String),
});
export type WorkMapPieceParticipant = typeof WorkMapPieceParticipant.Type;

export const WorkMapLaneLeadRef = Schema.Struct({
  /** Present when this lane's lead thread lives on another linked environment. */
  environmentId: Schema.optional(EnvironmentId),
  threadId: ThreadId,
  title: Schema.String,
});
export type WorkMapLaneLeadRef = typeof WorkMapLaneLeadRef.Type;

export const WorkMapServerPiece = Schema.Struct({
  key: Schema.String,
  laneLead: WorkMapLaneLeadRef,
  kind: WorkMapPieceKind,
  xwingEnvironmentId: Schema.optional(XwingEnvironmentId),
  xwingNumber: Schema.optional(Schema.Number),
  xwingName: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
  projectId: Schema.NullOr(ProjectId),
  repositoryName: Schema.String,
  repositorySource: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  title: Schema.String,
  stage: WorkMapStage,
  state: WorkMapPieceState,
  waitsOn: Schema.NullOr(Schema.String),
  blocked: Schema.Boolean,
  sinceMs: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
  participants: Schema.Array(WorkMapPieceParticipant),
  git: Schema.optional(WorkMapGitSignal),
  gate: Schema.optional(WorkMapGateSignal),
  review: Schema.optional(WorkMapReviewSignal),
  land: Schema.optional(WorkMapLandSignal),
  pullRequests: Schema.Array(WorkMapPullRequestLink),
  tickets: Schema.Array(WorkMapTicketLink),
  updatedAt: Schema.String,
});
export type WorkMapServerPiece = typeof WorkMapServerPiece.Type;

export const WorkMapServerLane = Schema.Struct({
  leadThreadId: ThreadId,
  delegatedFrom: Schema.optional(
    Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
      title: Schema.String,
    }),
  ),
  title: Schema.String,
  projectId: ProjectId,
  state: WorkMapLaneState,
  sinceMs: Schema.NullOr(Schema.Number),
  updatedAt: Schema.String,
  activeChildCount: NonNegativeInt,
  finishedChildCount: NonNegativeInt,
});
export type WorkMapServerLane = typeof WorkMapServerLane.Type;

export const WorkMapDegradedReason = Schema.Struct({
  source: Schema.String,
  reason: Schema.String,
  detail: Schema.String,
});
export type WorkMapDegradedReason = typeof WorkMapDegradedReason.Type;

export const WorkMapSnapshotInput = Schema.Struct({
  /** Lookback window for recently landed or settled work, in hours (default 24). */
  windowHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 168 }))),
  /** Scope to a single thread family (used by thread Links / Details views). */
  threadId: Schema.optionalKey(ThreadId),
});
export type WorkMapSnapshotInput = typeof WorkMapSnapshotInput.Type;

/** Deterministic, VCS-anchored work map snapshot produced by one Weavewing server. */
export const WorkMapEnvironmentSnapshot = Schema.Struct({
  generatedAt: NonNegativeInt,
  xwingAvailable: Schema.Boolean,
  lanes: Schema.Array(WorkMapServerLane),
  pieces: Schema.Array(WorkMapServerPiece),
  degraded: Schema.Array(WorkMapDegradedReason),
});
export type WorkMapEnvironmentSnapshot = typeof WorkMapEnvironmentSnapshot.Type;
