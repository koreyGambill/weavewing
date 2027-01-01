import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  CommandId,
  ForwardCompatibleNullable,
  ForwardCompatibleOptional,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProfileId,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { CalendarDate } from "./calendar.ts";
import { ScopedProjectRef, ScopedThreadRef } from "./environment.ts";
import { GoalCheckTestReport } from "./goalCheckTestReport.ts";

export { GoalCheckTestReport } from "./goalCheckTestReport.ts";

/** A globally unique group identifier. Generate a UUID before creating or importing a group. */
export const GroupId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("GroupId"));
export type GroupId = typeof GroupId.Type;

export const GroupKind = Schema.Literals(["group", "initiative", "goal"]);
export const GroupStatus = Schema.Literals([
  "active",
  "paused",
  "blocked",
  "needs_you",
  "done",
  "dropped",
]);
/**
 * A goal's recorded status; null derives it from linked threads. `paused` and `blocked` keep the
 * goal open and carry a reason. `needs_you` is only for an explicit ask of the user, and its reason
 * says what for.
 */
export const GoalStatus = Schema.NullOr(
  Schema.Literals(["active", "paused", "blocked", "needs_you", "done", "dropped"]),
);
/** Why a goal is paused, blocked or dropped, or what it needs from the user. */
export const GoalStatusReason = TrimmedNonEmptyString.check(Schema.isMaxLength(280));
/** Recorded goal statuses that require a reason. */
export const goalStatusNeedsReason = (status: string | null): status is "paused" | "blocked" =>
  status === "paused" || status === "blocked";
/** Recorded goal statuses that show a reason, so one is accepted. */
export const goalStatusTakesReason = (status: string | null) =>
  goalStatusNeedsReason(status) || status === "needs_you" || status === "dropped";
export const GroupMembershipRelation = Schema.Literals(["member", "watches"]);
export type GroupMembershipRelation = typeof GroupMembershipRelation.Type;
/** What a watcher of a goal or arc can hear of. */
export const GoalWatchEvent = Schema.Literals([
  "needs_you",
  "blocked",
  "unblocked",
  "paused",
  "resumed",
  "done",
  "dropped",
  "landed",
  "released",
  "installed",
  "decision",
]);
export type GoalWatchEvent = typeof GoalWatchEvent.Type;
/**
 * Without `events` a watch hears of all of them. A `once` watch ends after its first update; a
 * failed report does not count. Every watch ends seven days after its goal or arc closes.
 */
export const GoalWatchInput = Schema.Struct({
  events: Schema.optionalKey(Schema.Array(GoalWatchEvent).check(Schema.isNonEmpty())),
  once: Schema.optionalKey(Schema.Boolean),
});
export type GoalWatchInput = typeof GoalWatchInput.Type;
/** The id tells a watch from one set later in its place. */
export const GoalWatch = Schema.Struct({ id: Schema.String, ...GoalWatchInput.fields });
export type GoalWatch = typeof GoalWatch.Type;
export const GroupNotes = Schema.String.check(Schema.isMaxLength(2_000));
/** What a goal is for, as something wanted. It says nothing about what exists. */
export const GoalPurpose = Schema.String.check(Schema.isMaxLength(500));
const BriefRef = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));
export const GroupMembershipId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("GroupMembershipId"),
);
export const GroupTrackerLinkId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("GroupTrackerLinkId"),
);
export type GroupTrackerLinkId = typeof GroupTrackerLinkId.Type;

export const GroupName = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
export const MAX_GROUP_TRACKER_LINKS = 50;
const TrackerLinkText = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
export const TrackerLinkUrl = TrackerLinkText.check(
  Schema.makeFilter(
    (value) => {
      try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.host !== "";
      } catch {
        return false;
      }
    },
    { expected: "an HTTP or HTTPS URL" },
  ),
);

const TrackerLinkFields = {
  tracker: TrackerLinkText,
  target: Schema.Literals(["group", "project", "ticket"]),
  key: TrackerLinkText,
  url: Schema.optionalKey(TrackerLinkUrl),
  title: Schema.optionalKey(TrackerLinkText),
};

/** An uninterpreted reference to a tracker record. */
export const GroupTrackerLinkInput = Schema.Struct({
  id: GroupTrackerLinkId,
  ...TrackerLinkFields,
});
export const GroupTrackerLink = Schema.Struct({
  ...GroupTrackerLinkInput.fields,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GroupTrackerLink = typeof GroupTrackerLink.Type;

const GroupPersonOrThread = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("thread"), ...ScopedThreadRef.fields }),
]);
/**
 * Attribution comes from the authenticated transport or the parent of an inherited membership.
 * `program` names an outside program that called without a thread. Its kind is `system`, because
 * clients that predate it refuse a whole snapshot over a kind they do not know.
 */
export const GroupMembershipActor = Schema.Union([
  ...GroupPersonOrThread.members,
  Schema.Struct({ kind: Schema.Literal("system"), program: TrimmedNonEmptyString }),
]);
export type GroupMembershipActor = typeof GroupMembershipActor.Type;

/** A group history event records who initiated it. `system` without a program is Weavewing itself. */
export const GroupHistoryActor = Schema.Union([
  ...GroupPersonOrThread.members,
  Schema.Struct({
    kind: Schema.Literal("system"),
    program: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type GroupHistoryActor = typeof GroupHistoryActor.Type;
/** What people read for a `system` actor. A program picks its name, so the label says what it is. */
export const systemActorLabel = (
  { program }: Extract<GroupHistoryActor, { kind: "system" }>,
  withoutProgram: string,
) => (program === undefined ? withoutProgram : `${program} (outside program)`);

export const GoalDecisionId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("GoalDecisionId"),
);
export type GoalDecisionId = typeof GoalDecisionId.Type;
export const MAX_GOAL_DECISIONS = 32;
export const GoalDecisionSource = Schema.Struct({
  ...ScopedThreadRef.fields,
  messageId: Schema.optionalKey(MessageId),
  questionRef: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^Q[1-9][0-9]{0,29}$/))),
});
export type GoalDecisionSource = typeof GoalDecisionSource.Type;
const DecisionDetail = TrimmedNonEmptyString.check(Schema.isMaxLength(1000));
export const GoalDecisionInput = Schema.Struct({
  kind: Schema.Literals(["product", "design", "engineering"]),
  choice: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  rationale: DecisionDetail,
  alternative: Schema.optionalKey(DecisionDetail),
  reconsiderWhen: Schema.optionalKey(DecisionDetail),
  decidedBy: Schema.Literals(["user", "agent"]),
  source: Schema.optionalKey(GoalDecisionSource),
});
export type GoalDecisionInput = typeof GoalDecisionInput.Type;

/** The actor is authoritative for who recorded this version. Attribution is a report, never an authorization. */
export const GoalDecision = Schema.Struct({
  ...GoalDecisionInput.fields,
  id: GoalDecisionId,
  version: PositiveInt,
  recordedBy: GroupHistoryActor,
  recordedAt: IsoDateTime,
  withdrawn: Schema.Boolean,
});
export type GoalDecision = typeof GoalDecision.Type;

export const MAX_GROUP_DOCUMENT_LINKS = 32;
export const GroupDocumentLinkId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("GroupDocumentLinkId"),
);
export const GroupDocumentChoice = Schema.Literals(["reference", "summary", "full"]);
export const ExternalGroupDocumentLabel = TrimmedNonEmptyString.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^[^/\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+\.md$/iu),
);
export const ExternalGroupDocumentReference = Schema.Struct({
  kind: Schema.Literal("external-reference"),
  ...ScopedProjectRef.fields,
  id: Schema.String.check(Schema.isUUID()),
  label: Schema.optionalKey(ExternalGroupDocumentLabel),
});

export const LocalGroupDocumentSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("project"),
    ...ScopedProjectRef.fields,
    path: TrimmedNonEmptyString.check(
      Schema.isMaxLength(1024),
      Schema.makeFilter(
        (path) =>
          /\.md$/i.test(path) &&
          !/[\\:\x00-\x1f]/.test(path) &&
          path.split("/").every((part) => part.length > 0 && part !== "~" && !/[. ]$/.test(part)),
        { expected: "a project-relative Markdown path" },
      ),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("artifact"),
    thread: ScopedThreadRef,
    id: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/)),
  }),
]);
export const GroupDocumentSource = Schema.Union([
  LocalGroupDocumentSource,
  ExternalGroupDocumentReference,
]);
const DocumentLoadingFields = {
  choice: GroupDocumentChoice,
  userPinned: Schema.optionalKey(Schema.Boolean),
};
export type GroupDocumentSource = typeof GroupDocumentSource.Type;

export const GroupDocumentLink = Schema.Struct({
  id: GroupDocumentLinkId,
  source: GroupDocumentSource,
  revision: PositiveInt,
  attachmentRevision: Schema.optionalKey(PositiveInt),
  ...DocumentLoadingFields,
  userChoice: Schema.optionalKey(GroupDocumentChoice),
});

export type GroupDocumentLink = typeof GroupDocumentLink.Type;

export const GroupConfirmation = Schema.Struct({ at: IsoDateTime, by: GroupPersonOrThread });
export type GroupConfirmation = typeof GroupConfirmation.Type;

export const GoalCheckId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("GoalCheckId"));
export type GoalCheckId = typeof GoalCheckId.Type;
export const GoalCheckKind = Schema.Literals([
  "implementation",
  "test",
  "review",
  "security",
  "docs",
  "landing",
  "verification",
  "other",
]);
export type GoalCheckKind = typeof GoalCheckKind.Type;
export const GoalCheckStatus = Schema.Literals([
  "pending",
  "running",
  "passed",
  "failed",
  "waived",
  "skipped",
]);
export type GoalCheckStatus = typeof GoalCheckStatus.Type;
const CheckDetail = TrimmedNonEmptyString.check(Schema.isMaxLength(1000));
export const GoalCheckInput = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  kind: GoalCheckKind,
  status: GoalCheckStatus,
  testReport: Schema.optionalKey(GoalCheckTestReport),
  summary: Schema.optionalKey(CheckDetail),
  reason: Schema.optionalKey(CheckDetail),
  revision: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  url: Schema.optionalKey(TrackerLinkUrl),
  findings: Schema.optionalKey(Schema.Array(CheckDetail).check(Schema.isMaxLength(12))),
  decisionIds: Schema.optionalKey(
    Schema.Array(GoalDecisionId).check(Schema.isMaxLength(MAX_GOAL_DECISIONS)),
  ),
});
export type GoalCheckInput = typeof GoalCheckInput.Type;
const GoalCheckAttemptOutcome = Schema.Literal("inconclusive").annotate({
  description:
    "Optional outcome of the attempt. Use with status pending, matching revision, and reason.",
});
export const GoalCheckRecordInput = Schema.Struct({
  ...GoalCheckInput.fields,
  attemptOutcome: Schema.optionalKey(GoalCheckAttemptOutcome),
});
const CheckRecording = Schema.Struct({ actor: GroupHistoryActor, at: IsoDateTime });
export const GoalCheck = Schema.Struct({
  ...GoalCheckInput.fields,
  attemptOutcome: Schema.optionalKey(GoalCheckAttemptOutcome),
  attemptReason: Schema.optionalKey(CheckDetail),
  attemptVersion: Schema.optionalKey(PositiveInt),
  attemptRecording: Schema.optionalKey(CheckRecording),
  reportRecording: Schema.optionalKey(CheckRecording),
  id: GoalCheckId,
  version: PositiveInt,
  recordedBy: GroupHistoryActor,
  recordedAt: IsoDateTime,
  withdrawn: Schema.Boolean,
  userDefined: Schema.optionalKey(Schema.Literal(true)),
});
export type GoalCheck = typeof GoalCheck.Type;
export const MAX_GOAL_CHECKS = 48;
export const MAX_SOURCE_CHECK_SNAPSHOTS = 8;

/** Read-only source evidence. Local check IDs, status and permissions never derive from it. */
export const SourceCheckSnapshot = Schema.Struct({
  sourceEnvironmentId: ScopedThreadRef.fields.environmentId,
  sourceLabel: TrimmedNonEmptyString,
  relayedBy: Schema.optionalKey(
    Schema.Struct({
      environmentId: ScopedThreadRef.fields.environmentId,
      label: TrimmedNonEmptyString,
    }),
  ),
  sourceGoalId: GroupId,
  capturedAt: IsoDateTime,
  checks: Schema.NonEmptyArray(GoalCheck).check(Schema.isMaxLength(MAX_GOAL_CHECKS)),
});
export type SourceCheckSnapshot = typeof SourceCheckSnapshot.Type;

/** Group metadata. A null parent places the group at the root of its home project. */
export const GoalReviewId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("GoalReviewId"));
export type GoalReviewId = typeof GoalReviewId.Type;
const GoalReviewQuestion = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const ReviewWhy = TrimmedNonEmptyString.check(Schema.isMaxLength(400));
export const MAX_OPEN_GOAL_REVIEWS = 10;
/** Over a goal's whole life, whatever became of them, because each may keep pictures. */
export const MAX_GOAL_REVIEWS = 100;
/** An offered review as the goal lists it. The rest is read once it is opened. */
export const OpenGoalReview = Schema.Struct({
  id: GoalReviewId,
  question: GoalReviewQuestion,
  offeredAt: IsoDateTime,
});
export type OpenGoalReview = typeof OpenGoalReview.Type;

/** What a look at a finished goal found. `unsure` is an honest "I can't tell". */
export const GoalLookVerdict = Schema.Literals(["fine", "wrong", "unsure"]);
export type GoalLookVerdict = typeof GoalLookVerdict.Type;
const GoalLookKind = Schema.Literals(["first", "second"]);
const GoalLookId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
/** An agent wrote the texts, so show them as plain text. */
export const GoalLookAnswer = Schema.Struct({
  lookId: GoalLookId,
  look: GoalLookKind,
  at: IsoDateTime,
  verdict: GoalLookVerdict,
  sentence: TrimmedNonEmptyString.check(Schema.isMaxLength(280)),
  evidence: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).check(
    Schema.isMaxLength(5),
  ),
});
export type GoalLookAnswer = typeof GoalLookAnswer.Type;
/** The look that waits or runs. A client is not told of its start, so it cannot tell which. */
export const GoalPendingLook = Schema.Struct({
  id: GoalLookId,
  look: GoalLookKind,
  /** The day it counts for. A second look counts for the day of the first. */
  day: CalendarDate,
  dueAt: IsoDateTime,
  /** Absent while it waits. */
  startedAt: Schema.optionalKey(IsoDateTime),
  /** The user asked for this look, so the goal page says that it is under way. */
  asked: Schema.optionalKey(Schema.Literal(true)),
  /** An agent reopened the goal while this doubt was open, and the user was told. */
  reopened: Schema.optionalKey(Schema.Boolean),
});
export type GoalPendingLook = typeof GoalPendingLook.Type;

/** The check that the user was looking at when they decided. The server refuses it for any other. */
const GoalCheckSeen = Schema.Struct({ id: GoalLookId, revision: NonNegativeInt });
export type GoalCheckSeen = typeof GoalCheckSeen.Type;

const KeepCheckingFields = {
  /** The one sentence that must stay true. */
  promise: TrimmedNonEmptyString.check(Schema.isMaxLength(280)),
  /** Where to look for it. */
  look: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  /**
   * One folder or file with results that a look may read beside the project, such as the nightly
   * check's. Only the user names it.
   */
  results: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  /** The last day with a daily look. */
  until: CalendarDate,
};
export const MAX_GOAL_LOOK_ANSWERS = 7;
export const MAX_GOAL_LOOK_DAYS = 14;
/**
 * The daily look at a finished goal. Days are dates on the server's clock. Only a second look that
 * agrees with the first makes the state `wrong`; `paused` waits for the user to start it again.
 */
export const GoalKeepChecking = Schema.Struct({
  /** New whenever the user starts it over, so nothing from before counts. */
  id: GoalLookId,
  /** Counts the changes of its settings, and its pause. Nothing else makes a user's edit stale. */
  revision: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  ...KeepCheckingFields,
  /** The goal's name when the user started this, so that a later rename changes no post about it. */
  goalName: Schema.optionalKey(Schema.String),
  /** Where `results` led when the user started this. A look is refused once it leads elsewhere. */
  resultsTarget: Schema.optionalKey(Schema.String),
  /** The project's folder when the user started this. A look is refused once it is another. */
  projectPath: Schema.optionalKey(Schema.String),
  state: Schema.Literals(["quiet", "second-look", "wrong", "unsure", "paused"]),
  /** The day the state began. */
  since: CalendarDate,
  /** The latest ones, oldest first. */
  answers: Schema.Array(GoalLookAnswer).check(Schema.isMaxLength(MAX_GOAL_LOOK_ANSWERS)),
  /** One verdict a day, oldest first. A day without a look is `unsure`. */
  days: Schema.Array(Schema.Struct({ day: CalendarDate, verdict: GoalLookVerdict })).check(
    Schema.isMaxLength(MAX_GOAL_LOOK_DAYS),
  ),
  falseAlarms: Schema.Array(
    Schema.Struct({ at: IsoDateTime, reason: Schema.String.check(Schema.isMaxLength(280)) }),
  ),
  pending: Schema.optionalKey(GoalPendingLook),
  /** The day the goal was last finished again. No look was due between its reopening and then. */
  resumed: Schema.optionalKey(CalendarDate),
});
export type GoalKeepChecking = typeof GoalKeepChecking.Type;
/** Names the check a decision is about, so that the server refuses it for a later one. */
export const seenCheck = ({ id, revision }: GoalKeepChecking) => ({ id, revision });

/** The answer that shows why a goal is red. */
export const brokenFinding = ({ answers }: GoalKeepChecking) =>
  answers.findLast(({ verdict }) => verdict === "wrong");

/** What a watching agent found on a goal that no longer holds, as a message about it carries it. */
export const GoalLookFinding = Schema.Struct({
  sentence: GoalLookAnswer.fields.sentence,
  evidence: GoalLookAnswer.fields.evidence,
  /** What the user said must stay true. */
  promise: KeepCheckingFields.promise,
});
export type GoalLookFinding = typeof GoalLookFinding.Type;

/** The finding a goal shows now, or undefined while it holds. */
export function goalLookFinding({
  status,
  keepChecking,
}: {
  readonly status: string | null;
  readonly keepChecking?: GoalKeepChecking | undefined;
}): GoalLookFinding | undefined {
  if (status !== "done" || keepChecking?.state !== "wrong") return undefined;
  const found = brokenFinding(keepChecking);
  return (
    found && {
      sentence: found.sentence,
      evidence: found.evidence,
      promise: keepChecking.promise,
    }
  );
}

const COMPLETION_REPORT_KINDS = [
  "implementation",
  "review",
  "test",
  "landing",
  "release",
  "install",
  "other",
] as const;

export const GoalPhaseName = TrimmedNonEmptyString.check(Schema.isMaxLength(40));
const GoalReportKind = Schema.Literals([...COMPLETION_REPORT_KINDS, "design", "research"]);

/** A phase an agent intends. It holds no state: only a recorded result takes it out of the plan. */
export const GoalPlannedPhase = Schema.Struct({
  name: GoalPhaseName,
  kind: GoalReportKind,
  /** Who is meant to do it, when that is not the agent at work. */
  by: Schema.optionalKey(Schema.Literals(["fresh_agent", "other_model"])),
});
export type GoalPlannedPhase = typeof GoalPlannedPhase.Type;

export const MAX_GOAL_PLANNED_PHASES = 8;
const GoalPlannedPhases = Schema.Array(GoalPlannedPhase).check(
  Schema.isMaxLength(MAX_GOAL_PLANNED_PHASES),
);
/** What an agent last said is ahead, and when. What has a result since is still in it. */
export const GoalPlan = Schema.Struct({
  at: IsoDateTime,
  phases: GoalPlannedPhases,
  /** Absent when an agent planned on its own. An agent's word for the user's wish is only a report. */
  decidedBy: Schema.optionalKey(Schema.Literal("user")),
  /** The user wants no plan here, so an agent may set one only when the user asks for it. */
  cleared: Schema.optionalKey(Schema.Literal(true)),
});
export type GoalPlan = typeof GoalPlan.Type;

export const Group = Schema.Struct({
  id: GroupId,
  name: GroupName,
  parentId: Schema.NullOr(GroupId),
  homeProject: ScopedProjectRef,
  /** Only at the top level: whatever is inside belongs to the same profile. Absent means the first. */
  homeProfileId: Schema.optionalKey(ProfileId),
  kind: GroupKind,
  order: NonNegativeInt,
  /** Only on goals, while one is set. */
  purpose: Schema.optionalKey(GoalPurpose),
  notes: GroupNotes,
  notesEditedAt: Schema.NullOr(IsoDateTime),
  status: ForwardCompatibleNullable(GroupStatus),
  statusChangedAt: Schema.NullOr(IsoDateTime),
  userResumedAt: Schema.optionalKey(IsoDateTime),
  /** Present only while a goal is paused or blocked. */
  statusReason: Schema.optionalKey(GoalStatusReason),
  /** The goal a blocked goal waits for. Its completion makes this goal active again. */
  waitsForGoalId: Schema.optionalKey(GroupId),
  /** Names the goal's latest wait, over or not, so news of an earlier one can be told apart. */
  waitId: Schema.optionalKey(Schema.String),
  leadThread: Schema.NullOr(ScopedThreadRef),
  briefRef: Schema.NullOr(BriefRef),
  /** Latest version per decision. Previous versions live in initiative history. */
  decisions: Schema.optionalKey(
    Schema.Array(GoalDecision).check(Schema.isMaxLength(MAX_GOAL_DECISIONS)),
  ),
  checks: Schema.optionalKey(Schema.Array(GoalCheck).check(Schema.isMaxLength(MAX_GOAL_CHECKS))),
  sourceCheckSnapshots: Schema.optionalKey(
    Schema.Array(SourceCheckSnapshot).check(Schema.isMaxLength(MAX_SOURCE_CHECK_SNAPSHOTS)),
  ),
  documentLinks: Schema.optionalKey(
    Schema.Array(GroupDocumentLink).check(Schema.isMaxLength(MAX_GROUP_DOCUMENT_LINKS)),
  ),
  documentLinkRevision: Schema.optionalKey(PositiveInt),
  trackerLinks: Schema.Array(GroupTrackerLink).check(Schema.isMaxLength(MAX_GROUP_TRACKER_LINKS)),
  /** Changes with every report on the goal, so an open page knows to read its phases again. */
  reportedSequence: Schema.optionalKey(NonNegativeInt),
  /** When an agent last reported work on it. */
  reportedAt: Schema.optionalKey(IsoDateTime),
  /** Offers for the user's eye that nobody has answered. They never wait for the user. */
  openReviews: Schema.optionalKey(Schema.Array(OpenGoalReview)),
  /**
   * On a goal the user keeps checking. While the goal is open again nobody looks, but what was
   * found stays. A client that cannot read it shows none.
   */
  keepChecking: ForwardCompatibleOptional(GoalKeepChecking),
  /** Kept while Planned phases is off, when nothing shows it. */
  plan: ForwardCompatibleOptional(GoalPlan),
  /** When and by whom a goal was last confirmed or updated. Absent until the first one. */
  confirmed: Schema.optionalKey(GroupConfirmation),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Group = typeof Group.Type;

/** One independently ordered appearance of a thread in a group. */
export const GroupMembership = Schema.Struct({
  id: GroupMembershipId,
  groupId: GroupId,
  thread: ScopedThreadRef,
  relation: GroupMembershipRelation,
  /**
   * Set while the thread is told of changes; a member can watch too. A `watches` link made before
   * watches delivered anything has none, and tells its thread nothing.
   */
  watch: Schema.optionalKey(GoalWatch),
  order: NonNegativeInt,
  addedBy: GroupHistoryActor,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GroupMembership = typeof GroupMembership.Type;

/** Subscribe for a complete snapshot and subsequent replacements, scoped to one environment. */
export const GroupProjection = Schema.Struct({
  sequence: NonNegativeInt,
  groups: Schema.Array(Group),
  memberships: Schema.Array(GroupMembership),
  /** The goals came with their plans, because Planned phases was on when the server sent them. */
  goalPlans: Schema.optionalKey(Schema.Literal(true)),
});
export type GroupProjection = typeof GroupProjection.Type;

/** An older server ignores both fields, and an older app sends neither; either way the list is full. */
export const GroupSubscribeInput = Schema.Struct({
  /** The client can apply changes to the list it holds. */
  changes: Schema.optionalKey(Schema.Literal(true)),
  /** The sequence of the list it holds from before. Only with `changes`. */
  afterSequence: Schema.optionalKey(NonNegativeInt),
  /** That list has `goalPlans`. The server sends a full one when it no longer fits. */
  goalPlans: Schema.optionalKey(Schema.Literal(true)),
});
export type GroupSubscribeInput = typeof GroupSubscribeInput.Type;

/** What changed since `afterSequence`: new and changed rows as they are now, and the ids of gone ones. */
export const GroupChanges = Schema.Struct({
  kind: Schema.Literal("changes"),
  afterSequence: NonNegativeInt,
  sequence: NonNegativeInt,
  groups: Schema.Array(Group),
  memberships: Schema.Array(GroupMembership),
  removedGroupIds: Schema.Array(GroupId),
  removedMembershipIds: Schema.Array(GroupMembershipId),
});
export type GroupChanges = typeof GroupChanges.Type;

/**
 * Whatever has a `kind` is no full list. Changes that miss a field would otherwise pass for one, and
 * the client would replace its list with the few rows in them.
 */
const FullGroupList = Schema.Struct({
  ...GroupProjection.fields,
  kind: Schema.optionalKey(Schema.Never),
});
export const GroupStreamItem = Schema.Union([GroupChanges, FullGroupList]);
export type GroupStreamItem = typeof GroupStreamItem.Type;

/**
 * Start a new thread in the group. With `parentThreadId` it also joins that thread's plain groups
 * and, when the group is a plain one, the only open initiative that thread is a member of.
 */
export const GroupThreadSource = Schema.Struct({
  groupId: GroupId,
  parentThreadId: Schema.optionalKey(ThreadId),
});
export type GroupThreadSource = typeof GroupThreadSource.Type;

export const GoalCompletionRef = Schema.Struct({
  goalId: GroupId,
  completionSequence: PositiveInt,
});
export type GoalCompletionRef = typeof GoalCompletionRef.Type;

/** Something a review or test found, and where it stands. `left_out` stays unfixed on purpose. */
export const GoalFindingState = Schema.Literals(["not_fixed", "fixed", "left_out"]);
export type GoalFindingState = typeof GoalFindingState.Type;
const FindingReason = TrimmedNonEmptyString.check(Schema.isMaxLength(280));
export const GoalFinding = Schema.Struct({
  /** Its number within the goal, given for good when it is stored. The server ignores a sent one. */
  number: Schema.optionalKey(PositiveInt),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(280)),
  state: GoalFindingState,
  reason: Schema.optionalKey(FindingReason),
});
export type GoalFinding = typeof GoalFinding.Type;

/** A later result's word on an earlier finding, by the number Weavewing gave it within its goal. */
export const GoalFindingUpdate = Schema.Struct({
  finding: PositiveInt,
  state: GoalFindingState,
  reason: Schema.optionalKey(FindingReason),
});
export type GoalFindingUpdate = typeof GoalFindingUpdate.Type;

/** A picture or file a report names: the copy Weavewing kept, or its path on the agent's computer. */
export const GoalResultFile = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  attachmentId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  /** An artifact of the reporting thread. */
  artifactId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  path: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
});
export type GoalResultFile = typeof GoalResultFile.Type;
export const MAX_GOAL_RESULT_FILES = 12;

const GoalEvidenceSubject = TrimmedNonEmptyString.check(Schema.isMaxLength(60));

/** A report is an assertion by the event actor. A link or a successful result does not verify it. */
export const GoalEvidenceReport = Schema.Struct({
  kind: GoalReportKind,
  /** What the phase is called, shown instead of its kind, such as "Skeptical review". */
  name: Schema.optionalKey(GoalPhaseName),
  /** What it shows, such as "Phone screens". A newer report on the same subject replaces it. */
  subject: Schema.optionalKey(GoalEvidenceSubject),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
  result: Schema.optionalKey(Schema.Literals(["passed", "failed", "skipped", "partial"])),
  revision: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  destination: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  url: Schema.optionalKey(TrackerLinkUrl),
  correctsSequence: Schema.optionalKey(PositiveInt),
  /** Only from a review or a test. */
  findings: Schema.optionalKey(Schema.Array(GoalFinding).check(Schema.isMaxLength(20))),
  fixes: Schema.optionalKey(Schema.Array(GoalFindingUpdate).check(Schema.isMaxLength(40))),
  /**
   * The earlier findings a review or test said are fixed or not, set by the server. Absent on one
   * from before reviewers were asked, of which nobody can say what it left unchecked.
   */
  rechecked: Schema.optionalKey(Schema.Array(PositiveInt).check(Schema.isMaxLength(40))),
  files: Schema.optionalKey(
    Schema.Array(GoalResultFile).check(Schema.isMaxLength(MAX_GOAL_RESULT_FILES)),
  ),
});
export type GoalEvidenceReport = typeof GoalEvidenceReport.Type;

/**
 * Whether a report can belong to a completion. Clients that predate the other kinds read completion
 * reports and cannot decode one they do not know, so those kinds stay with a goal's phases.
 */
export const isCompletionReportKind = (kind: GoalEvidenceReport["kind"]) =>
  COMPLETION_REPORT_KINDS.some((known) => known === kind);

/** Without `completionSequence`, what one agent turn reports about its phase of a goal. */
export const GoalEvidence = Schema.Struct({
  goalId: GroupId,
  completionSequence: Schema.optionalKey(PositiveInt),
  report: GoalEvidenceReport,
});
export type GoalEvidence = typeof GoalEvidence.Type;

const ReviewFact = TrimmedNonEmptyString.check(Schema.isMaxLength(160));
const MAX_REVIEW_FACTS = 6;
const MAX_REVIEW_FILES = 12;
const MAX_REVIEW_RESULTS = 6;
/** `digest` is of the content when offered, by which the same thing is known under any name. */
export const GoalReviewFile = Schema.Struct({
  ...GoalResultFile.fields,
  /** Whose file it is, when a result of another thread brought it. */
  thread: Schema.optionalKey(ScopedThreadRef),
  digest: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
});
export type GoalReviewFile = typeof GoalReviewFile.Type;
/** What an agent asks the user's eye for, with what there is to look at. */
export const GoalReviewOffer = Schema.Struct({
  question: GoalReviewQuestion,
  /** Why only the user can answer it. */
  why: Schema.optionalKey(ReviewWhy),
  files: Schema.Array(GoalReviewFile).check(Schema.isMaxLength(MAX_REVIEW_FILES)),
  /** Results from the goal's page, as they were when offered. */
  results: Schema.Array(
    Schema.Struct({
      sequence: PositiveInt,
      kind: GoalEvidenceReport.fields.kind,
      headline: Schema.String,
      result: GoalEvidenceReport.fields.result,
    }),
  ).check(Schema.isMaxLength(MAX_REVIEW_RESULTS)),
  proven: Schema.Array(ReviewFact).check(Schema.isMaxLength(MAX_REVIEW_FACTS)),
  unproven: Schema.Array(ReviewFact).check(Schema.isMaxLength(MAX_REVIEW_FACTS)),
});
export type GoalReviewOffer = typeof GoalReviewOffer.Type;

const Share = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
/** A spot on one of the review's files, from its left and top edges, and what is off there. */
export const GoalReviewPin = Schema.Struct({
  file: NonNegativeInt,
  x: Share,
  y: Share,
  note: Schema.String.check(Schema.isMaxLength(1_000)),
});
export type GoalReviewPin = typeof GoalReviewPin.Type;
export const MAX_GOAL_REVIEW_PINS = 20;

export const GoalReviewAnswer = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("good") }),
  Schema.Struct({
    kind: Schema.Literal("off"),
    pins: Schema.Array(GoalReviewPin).check(Schema.isMaxLength(MAX_GOAL_REVIEW_PINS)),
    note: Schema.String.check(Schema.isMaxLength(4_000)),
  }),
  Schema.Struct({ kind: Schema.Literal("no_need") }),
]);
export type GoalReviewAnswer = typeof GoalReviewAnswer.Type;

export const GoalReview = Schema.Struct({
  id: GoalReviewId,
  offeredAt: IsoDateTime,
  offeredBy: Schema.Struct({
    thread: ScopedThreadRef,
    title: Schema.String,
    glyphSeed: Schema.NullOr(NonNegativeInt),
    subagent: Schema.Boolean,
  }),
  offer: GoalReviewOffer,
  state: Schema.Literals(["open", "answered", "withdrawn"]),
  closedAt: Schema.NullOr(IsoDateTime),
  answer: Schema.NullOr(GoalReviewAnswer),
});
export type GoalReview = typeof GoalReview.Type;
export const GoalReviewsInput = Schema.Struct({ goalId: GroupId });
export type GoalReviewsInput = typeof GoalReviewsInput.Type;
export const GoalReviews = Schema.Struct({ reviews: Schema.Array(GoalReview) });
export type GoalReviews = typeof GoalReviews.Type;

/** How many of a goal's newest phases a page holds until earlier ones are asked for. */
export const GOAL_PHASE_PAGE = 20;
export const MAX_GOAL_PHASES = 2_000;
export const GoalPhasesInput = Schema.Struct({
  goalId: GroupId,
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_GOAL_PHASES })),
  ),
});
export type GoalPhasesInput = typeof GoalPhasesInput.Type;

export const GoalPhaseKind = Schema.Literals([
  ...GoalEvidenceReport.fields.kind.literals,
  /** Something the user said: an answer or a decision. */
  "you",
]);
export type GoalPhaseKind = typeof GoalPhaseKind.Type;

/** What an agent reported about its own phase. Nothing here is checked by Weavewing. */
export const GoalPhaseResult = Schema.Struct({
  sequence: NonNegativeInt,
  at: IsoDateTime,
  thread: Schema.NullOr(ScopedThreadRef),
  /** Reported for a finished goal, where a delivery without an outcome has always meant it is done. */
  completion: Schema.Boolean,
  report: GoalEvidenceReport,
  /** What took its place: a newer report on its subject, or a correction by the same thread or not. */
  replaced: Schema.optionalKey(
    Schema.Struct({
      at: IsoDateTime,
      corrected: Schema.optionalKey(Schema.Literals(["by_itself", "by_another"])),
      result: GoalEvidenceReport.fields.result,
    }),
  ),
  /** Unnamed and from an earlier turn than the last build that did not fail. */
  beforeBuild: Schema.optionalKey(Schema.Boolean),
});
export type GoalPhaseResult = typeof GoalPhaseResult.Type;

export const GoalPhaseContributor = Schema.Struct({
  thread: ScopedThreadRef,
  title: Schema.String,
  /** Started by another thread, rather than by the user. */
  subagent: Schema.Boolean,
  /** The thread's chosen symbol; null for the one its id gives. */
  glyphSeed: Schema.NullOr(NonNegativeInt),
  model: Schema.NullOr(Schema.String),
  kind: GoalPhaseKind,
  /** `waiting` while its turn has stopped on the user. */
  state: Schema.Literals(["running", "waiting", "finished", "stopped"]),
  turns: PositiveInt,
  workedMs: NonNegativeInt,
  /** The start of its last message in the phase, where that ended a turn. */
  report: Schema.NullOr(Schema.Struct({ text: Schema.String, partial: Schema.Boolean })),
  /** Pictures shown in its last messages. */
  files: Schema.Array(GoalResultFile),
  /** All its turns here ended before the last build that did not fail. */
  beforeBuild: Schema.optionalKey(Schema.Boolean),
});
export type GoalPhaseContributor = typeof GoalPhaseContributor.Type;

/**
 * What stands behind a decision that an agent recorded as the user's: a message of the user's, no
 * named source, a source someone else wrote, or one that is gone or reached no turn in time.
 */
export const GoalDecisionSourceState = Schema.Literals([
  "yours",
  "unnamed",
  "not_yours",
  "unavailable",
]);
export type GoalDecisionSourceState = typeof GoalDecisionSourceState.Type;

export const GoalPhaseAnswer = Schema.Struct({
  question: Schema.NullOr(Schema.String),
  text: Schema.String,
  thread: Schema.NullOr(ScopedThreadRef),
  messageId: Schema.NullOr(MessageId),
  /** An agent wrote this down about the user, so it must not read as the user's own words. */
  reportedByAgent: Schema.Boolean,
  /** The decision that `text` records, where an agent wrote it down, and what stands behind it. */
  decision: Schema.optionalKey(
    Schema.Struct({
      id: GoalDecisionId,
      version: PositiveInt,
      source: GoalDecisionSourceState,
    }),
  ),
});

/** A finding as it stands now. The phase that found it keeps it; only its mark moves. */
export const GoalPhaseFinding = Schema.Struct({
  ...GoalFinding.fields,
  number: PositiveInt,
  /** The later phase that gave it its state; null while that is its own phase. */
  settledBy: Schema.NullOr(Schema.String),
  /** The phase whose reviewer last said that it is fixed. */
  checkedBy: Schema.optionalKey(Schema.String),
});
export type GoalPhaseFinding = typeof GoalPhaseFinding.Type;

/** An earlier phase's finding as a later review met it. */
export const GoalEarlierFinding = Schema.Struct({
  ...GoalPhaseFinding.fields,
  /** It got its state only after this review. */
  later: Schema.Boolean,
  /** What this review last said of it, unless a newer fix came after the review began. */
  said: Schema.optionalKey(Schema.Literals(["not_fixed", "fixed"])),
});
export type GoalEarlierFinding = typeof GoalEarlierFinding.Type;

/** One stretch of work on a goal, worked out from what is recorded whenever it is read. */
export const GoalPhase = Schema.Struct({
  id: Schema.String,
  kind: GoalPhaseKind,
  startedAt: IsoDateTime,
  /** Null while someone still works on it. */
  endedAt: Schema.NullOr(IsoDateTime),
  contributors: Schema.Array(GoalPhaseContributor),
  results: Schema.Array(GoalPhaseResult),
  findings: Schema.Array(GoalPhaseFinding),
  /**
   * What earlier phases found and nobody had settled before this review. Absent where the reviewer
   * was not asked about them. The counts cover the ones left out of the list too.
   */
  fromEarlier: Schema.optionalKey(
    Schema.Struct({
      findings: Schema.Array(GoalEarlierFinding),
      fixed: NonNegativeInt,
      /** Fixed only after this review. */
      fixedSince: NonNegativeInt,
      notFixed: NonNegativeInt,
    }),
  ),
  /** Results their own agents corrected, kept as evidence of what was said. */
  corrected: Schema.optionalKey(Schema.Array(GoalPhaseResult)),
  answer: Schema.NullOr(GoalPhaseAnswer),
});
export type GoalPhase = typeof GoalPhase.Type;

/** What a phase is called when its agent gave it no name. */
export const GOAL_PHASE_LABEL: Record<GoalPhaseKind, string> = {
  implementation: "Build",
  review: "Review",
  test: "Test",
  design: "Design",
  research: "Research",
  landing: "Land",
  release: "Release",
  install: "Install",
  other: "Work",
  you: "You",
};

/**
 * The newest phases, newest first. `earlier` counts the ones a larger limit would add, and `more`
 * says that turns older still were left out of all of them.
 */
export const GoalPhases = Schema.Struct({
  phases: Schema.Array(GoalPhase),
  /** What is planned and has no result yet, in order. Absent without a plan or with plans off. */
  planned: Schema.optionalKey(Schema.Array(GoalPlannedPhase)),
  earlier: NonNegativeInt,
  more: Schema.Boolean,
});
export type GoalPhases = typeof GoalPhases.Type;

const GroupTarget = { groupId: GroupId };
const MembershipTarget = { ...GroupTarget, threadId: ThreadId };
const OptionalPosition = { order: Schema.optionalKey(NonNegativeInt) };

/** Positions are zero-based insertion indices. An omitted position appends to the destination. */
/** From an agent. The server takes the files' copies and the results' words. */
export const GoalReviewOfferCommand = Schema.Struct({
  type: Schema.Literal("group.offer-review"),
  ...GroupTarget,
  reviewId: GoalReviewId,
  offer: Schema.Struct({
    question: Schema.String.check(Schema.isMaxLength(200)),
    why: Schema.optionalKey(ReviewWhy),
    files: Schema.optionalKey(
      Schema.Array(GoalResultFile).check(Schema.isMaxLength(MAX_REVIEW_FILES)),
    ),
    results: Schema.optionalKey(
      Schema.Array(PositiveInt).check(Schema.isMaxLength(MAX_REVIEW_RESULTS)),
    ),
    proven: Schema.optionalKey(GoalReviewOffer.fields.proven),
    unproven: Schema.optionalKey(GoalReviewOffer.fields.unproven),
  }),
});
export const GoalReviewWithdrawCommand = Schema.Struct({
  type: Schema.Literal("group.withdraw-review"),
  ...GroupTarget,
  reviewId: GoalReviewId,
});
export const GroupCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("group.create"),
    ...GroupTarget,
    /** A goal defaults to its initiative's home project. */
    homeProjectId: Schema.optionalKey(ProjectId),
    /** The profile open in the client, for a new arc or folder at the top level. */
    homeProfileId: Schema.optionalKey(ProfileId),
    name: GroupName,
    parentId: Schema.optionalKey(Schema.NullOr(GroupId)),
    kind: Schema.optionalKey(GroupKind),
    ...OptionalPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("group.rename"),
    ...GroupTarget,
    name: GroupName,
  }),
  Schema.Struct({ type: Schema.Literal("group.set-notes"), ...GroupTarget, notes: GroupNotes }),
  /** An empty purpose clears it. */
  Schema.Struct({
    type: Schema.Literal("group.set-purpose"),
    ...GroupTarget,
    purpose: GoalPurpose,
  }),
  /** Replaces the goal's plan with what is ahead now. An empty list clears it. */
  Schema.Struct({
    type: Schema.Literal("group.set-plan"),
    ...GroupTarget,
    phases: GoalPlannedPhases,
    /** An agent says that the user asked for this. */
    decidedBy: Schema.optionalKey(Schema.Literal("user")),
  }),
  GoalReviewOfferCommand,
  GoalReviewWithdrawCommand,
  /** From the user alone. */
  Schema.Struct({
    type: Schema.Literal("group.answer-review"),
    ...GroupTarget,
    reviewId: GoalReviewId,
    answer: GoalReviewAnswer,
  }),
  /**
   * From the user alone, like the three below. Starts the daily look at a finished goal. With the
   * same promise, look and results it only moves the end of a running one; otherwise it starts over.
   * `seen` is null when the user saw no check.
   */
  Schema.Struct({
    type: Schema.Literal("group.keep-checking"),
    ...GroupTarget,
    ...KeepCheckingFields,
    seen: Schema.NullOr(GoalCheckSeen),
  }),
  Schema.Struct({
    type: Schema.Literal("group.stop-checking"),
    ...GroupTarget,
    seen: GoalCheckSeen,
  }),
  /** Looks at the goal once more without waiting for the daily time. */
  Schema.Struct({
    type: Schema.Literal("group.check-now"),
    ...GroupTarget,
    seen: GoalCheckSeen,
  }),
  /** Says that a goal found wrong is well, and why. */
  Schema.Struct({
    type: Schema.Literal("group.false-alarm"),
    ...GroupTarget,
    seen: GoalCheckSeen,
    /** The look whose answer the user calls false. */
    finding: GoalLookId,
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(280)),
  }),
  Schema.Struct({
    type: Schema.Literal("group.record-check"),
    ...GroupTarget,
    checkId: GoalCheckId,
    expectedVersion: NonNegativeInt,
    check: GoalCheckRecordInput,
  }),
  Schema.Struct({
    type: Schema.Literal("group.withdraw-check"),
    ...GroupTarget,
    checkId: GoalCheckId,
    expectedVersion: PositiveInt,
  }),
  Schema.Struct({
    type: Schema.Literal("group.add-evidence"),
    ...GroupTarget,
    /** Both for a finished goal's completion; neither for a turn's result on its phase. */
    initiativeId: Schema.optionalKey(GroupId),
    completionSequence: Schema.optionalKey(PositiveInt),
    report: GoalEvidenceReport,
  }),
  Schema.Struct({
    type: Schema.Literal("group.record-decision"),
    ...GroupTarget,
    decisionId: GoalDecisionId,
    expectedVersion: NonNegativeInt,
    decision: GoalDecisionInput,
  }),
  Schema.Struct({
    type: Schema.Literal("group.withdraw-decision"),
    ...GroupTarget,
    decisionId: GoalDecisionId,
    expectedVersion: PositiveInt,
  }),
  Schema.Struct({
    type: Schema.Literal("group.attach-document"),
    ...GroupTarget,
    linkId: GroupDocumentLinkId,
    source: GroupDocumentSource,
    ...DocumentLoadingFields,
  }),
  Schema.Struct({
    type: Schema.Literal("group.set-document-loading"),
    ...GroupTarget,
    linkId: GroupDocumentLinkId,
    expectedRevision: PositiveInt,
    ...DocumentLoadingFields,
  }),
  Schema.Struct({
    type: Schema.Literal("group.detach-document"),
    ...GroupTarget,
    linkId: GroupDocumentLinkId,
    expectedRevision: PositiveInt,
  }),
  /** Record that a goal is still right without changing it. Setting notes also confirms. */
  Schema.Struct({ type: Schema.Literal("group.confirm"), ...GroupTarget }),
  Schema.Struct({ type: Schema.Literal("group.set-kind"), ...GroupTarget, kind: GroupKind }),
  Schema.Struct({
    type: Schema.Literal("group.set-status"),
    ...GroupTarget,
    status: Schema.NullOr(GroupStatus),
    /** Required when a goal becomes or stays paused or blocked; rejected otherwise. */
    reason: Schema.optionalKey(GoalStatusReason),
    /** Only with blocked. Omitted keeps what a blocked goal already waits for; null clears it. */
    waitsForGoalId: Schema.optionalKey(Schema.NullOr(GroupId)),
  }),
  /** Report that what a blocked goal waits for happened. It becomes active and its threads start. */
  Schema.Struct({ type: Schema.Literal("group.wait-over"), ...GroupTarget }),
  Schema.Struct({
    type: Schema.Literal("group.set-lead"),
    ...GroupTarget,
    threadId: Schema.NullOr(ThreadId),
  }),
  Schema.Struct({
    type: Schema.Literal("group.set-brief-ref"),
    ...GroupTarget,
    briefRef: Schema.NullOr(BriefRef),
  }),
  Schema.Struct({
    type: Schema.Literal("group.add-tracker-link"),
    ...GroupTarget,
    link: GroupTrackerLinkInput,
  }),
  Schema.Struct({
    type: Schema.Literal("group.remove-tracker-link"),
    ...GroupTarget,
    linkId: GroupTrackerLinkId,
  }),
  Schema.Struct({
    type: Schema.Literal("group.move"),
    ...GroupTarget,
    parentId: Schema.NullOr(GroupId),
    ...OptionalPosition,
  }),
  Schema.Struct({ type: Schema.Literal("group.delete"), ...GroupTarget }),
  Schema.Struct({
    type: Schema.Literal("membership.add"),
    ...MembershipTarget,
    relation: Schema.optionalKey(GroupMembershipRelation),
    /** Only with `watches`, which otherwise hears of everything. A member stays a member. */
    watch: Schema.optionalKey(GoalWatchInput),
    ...OptionalPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("membership.set-relation"),
    ...MembershipTarget,
    relation: GroupMembershipRelation,
  }),
  Schema.Struct({ type: Schema.Literal("membership.remove"), ...MembershipTarget }),
  Schema.Struct({
    type: Schema.Literal("membership.move"),
    ...MembershipTarget,
    toGroupId: GroupId,
    ...OptionalPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("membership.reorder"),
    ...MembershipTarget,
    order: NonNegativeInt,
  }),
]);
export type GroupCommand = typeof GroupCommand.Type;

/** Execute the supplied operations in order and commit the batch as a unit. */
export const ExternalGroupDocumentPath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^(?:\/|~\/)[^\\:\x00-\x1f]+\.md$/i),
);
export const GroupAttachExternalDocumentInput = Schema.Struct({
  commandId: CommandId,
  groupId: GroupId,
  linkId: GroupDocumentLinkId,
  path: ExternalGroupDocumentPath,
});
export type GroupAttachExternalDocumentInput = typeof GroupAttachExternalDocumentInput.Type;

export const GroupDispatchInput = Schema.Struct({
  commandId: CommandId,
  commands: Schema.Array(GroupCommand).check(Schema.isNonEmpty(), Schema.isMaxLength(500)),
});
export type GroupDispatchInput = typeof GroupDispatchInput.Type;

/** Import one browser's legacy groups. The ordered thread ids must target this environment. */
export const GroupImportInput = Schema.Struct({
  commandId: CommandId,
  groups: Schema.Array(
    Schema.Struct({
      groupId: GroupId,
      name: GroupName,
      threadIds: Schema.Array(ThreadId).check(Schema.isMaxLength(1_000)),
      /** Used if the group has no surviving threads in an existing project. */
      fallbackProjectId: Schema.optionalKey(ProjectId),
    }),
  ).check(
    Schema.isMaxLength(200),
    Schema.makeFilter(
      (groups) => groups.reduce((total, group) => total + group.threadIds.length, 0) <= 5_000,
      { expected: "at most 5,000 imported memberships in total" },
    ),
  ),
});
export type GroupImportInput = typeof GroupImportInput.Type;

/** The projection sequence reached by this command, including idempotent retries. */
export const GroupCommandResult = Schema.Struct({
  sequence: NonNegativeInt,
  summaryRevision: Schema.optionalKey(PositiveInt),
  restoredQuestions: Schema.optionalKey(Schema.String),
  checkReporting: Schema.optionalKey(Schema.String),
  ticketReminder: Schema.optionalKey(Schema.String),
  /** After link_ticket, when the goal does not hold the link that was sent. */
  ticketLink: Schema.optionalKey(Schema.String),
  /** After set-plan: the names of the plan this one took the place of. */
  replacedPlan: Schema.optionalKey(Schema.Array(GoalPhaseName)),
  /** After a goal was reopened: the goals still blocked on it, to bring up to date. */
  waitingGoals: Schema.optionalKey(Schema.String),
});
export type GroupCommandResult = typeof GroupCommandResult.Type;

export const GroupHistoryChange = Schema.Union([
  Schema.Struct({
    entity: Schema.Literal("group"),
    before: Schema.NullOr(Group),
    after: Schema.NullOr(Group),
  }),
  Schema.Struct({
    entity: Schema.Literal("membership"),
    before: Schema.NullOr(GroupMembership),
    after: Schema.NullOr(GroupMembership),
  }),
]);
export type GroupHistoryChange = typeof GroupHistoryChange.Type;

/**
 * The run of the actor thread whose turn recorded a change, and the user message that started
 * that run. The server reads both from the authenticated caller's active run; callers never
 * supply them. This is where the change was written down, not the source of a user's decision.
 */
export const GroupHistoryRecordingTurn = Schema.Struct({
  runId: RunId,
  userMessageId: MessageId,
});
export type GroupHistoryRecordingTurn = typeof GroupHistoryRecordingTurn.Type;

export const GroupHistoryEntry = Schema.Struct({
  sequence: NonNegativeInt,
  occurredAt: IsoDateTime,
  actor: GroupHistoryActor,
  /**
   * Only for a thread actor. Absent for users, system changes, older records and agent calls
   * made without an active run.
   */
  recordingTurn: Schema.optionalKey(GroupHistoryRecordingTurn),
  changes: Schema.Array(GroupHistoryChange),
  check: Schema.optionalKey(GoalCheck),
  evidence: Schema.optionalKey(GoalEvidence),
  correctedBySequence: Schema.optionalKey(Schema.NullOr(PositiveInt)),
});

export const MIN_GROUP_SEARCH_LENGTH = 3;
export const MAX_GROUP_SEARCH_HITS = 50;
/** Searches what a goal's history holds and its row does not: the evidence reported on it. */
export const GroupSearchInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(
    Schema.isMinLength(MIN_GROUP_SEARCH_LENGTH),
    Schema.isMaxLength(200),
  ),
});
export type GroupSearchInput = typeof GroupSearchInput.Type;

/** At most `MAX_GROUP_SEARCH_HITS` goals, the one reported on last first. */
export const GroupSearchResult = Schema.Struct({
  hits: Schema.Array(
    Schema.Struct({
      goalId: GroupId,
      /** Names what matched in one line, such as `Evidence: Shipped in 2.4.0.` */
      line: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
    }),
  ),
});
export type GroupSearchResult = typeof GroupSearchResult.Type;

const GoalCheckHistoryRef = Schema.Struct({ goalId: GroupId, checkId: GoalCheckId });

const HistoryFields = {
  checkFor: Schema.optionalKey(GoalCheckHistoryRef),
  evidenceFor: Schema.optionalKey(GoalCompletionRef),
  initiativeId: GroupId,
  beforeSequence: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
};
const oneHistoryFilter = Schema.makeFilter(
  (input: {
    readonly checkFor?: unknown;
    readonly evidenceFor?: unknown;
    readonly reportsSince?: unknown;
  }) =>
    [input.checkFor, input.evidenceFor, input.reportsSince].filter((filter) => filter !== undefined)
      .length <= 1,
  { expected: "at most one history filter" },
);
export const AgentGroupHistoryInput = Schema.Struct(HistoryFields).check(oneHistoryFilter);
export const GroupHistoryInput = Schema.Struct({
  ...HistoryFields,
  /**
   * What agents reported on the arc's goals after this time, at once: of each goal the newest
   * report of every kind, result and subject, with only what a line about it needs. At most the
   * newest 100 of the last 90 days. `nextBeforeSequence` then only says that there were more.
   */
  reportsSince: Schema.optionalKey(IsoDateTime),
}).check(oneHistoryFilter);
export type GroupHistoryInput = typeof GroupHistoryInput.Type;

/** Newest first. Pass nextBeforeSequence as beforeSequence to continue. */
export const GroupHistoryPage = Schema.Struct({
  evidenceFor: Schema.optionalKey(GoalCompletionRef),
  /** From when on it holds reports. A server that does not know the filter leaves it out. */
  reportsSince: Schema.optionalKey(IsoDateTime),
  entries: Schema.Array(GroupHistoryEntry),
  nextBeforeSequence: Schema.NullOr(NonNegativeInt),
  /** As in `GroupProjection`. */
  goalPlans: Schema.optionalKey(Schema.Literal(true)),
});
export type GroupHistoryPage = typeof GroupHistoryPage.Type;

export const GroupOpenGoalsInput = Schema.Struct({ leadThreadId: ThreadId });
export const GroupOpenGoals = Schema.Array(
  Schema.Struct({
    goal: Group,
    memberships: Schema.Array(GroupMembership),
  }),
);
export type GroupOpenGoals = typeof GroupOpenGoals.Type;

export const GroupTicketStatesInput = Schema.Struct({ initiativeId: GroupId });
/** Ticket links of an initiative and its goals. Null when the tracker cannot say. */
export const GroupTicketStates = Schema.Array(
  Schema.Struct({ linkId: GroupTrackerLinkId, done: Schema.NullOr(Schema.Boolean) }),
);
export type GroupTicketStates = typeof GroupTicketStates.Type;

export class GroupError extends Schema.TaggedError<GroupError>()("GroupError", {
  reason: Schema.Literals([
    "group-not-found",
    "profile-not-found",
    "project-not-found",
    "thread-not-found",
    "group-exists",
    "link-exists",
    "tracker-link-limit",
    "completion-not-found",
    "evidence-conflict",
    "finding-not-found",
    "finding-needs-check",
    "evidence-not-member",
    "evidence-attachment",
    "review-question",
    "review-result",
    "review-open",
    "review-answered",
    "review-limit",
    "review-total",
    "review-goal-dropped",
    "review-not-found",
    "review-closed",
    "review-not-yours",
    "review-user-only",
    "review-agent-only",
    "review-empty",
    "checking-user-only",
    "checking-goal-not-done",
    "checking-until-past",
    "checking-results-missing",
    "checking-already",
    "checking-started",
    "checking-stopped",
    "checking-restarted",
    "checking-changed",
    "checking-new-finding",
    "checking-not-found",
    "checking-not-wrong",
    "checking-under-way",
    "document-link-conflict",
    "document-link-already-attached",
    "document-link-limit",
    "document-link-scope",
    "document-not-found",
    "external-document-unavailable",
    "document-link-user-controlled",
    "decision-conflict",
    "decision-limit",
    "check-conflict",
    "check-limit",
    "check-scope",
    "check-reason-required",
    "check-decision-scope",
    "membership-not-found",
    "lead-must-be-member",
    "lead-must-be-top-level",
    "goal-uses-initiative-lead",
    "goal-not-open",
    "plans-off",
    "plan-names",
    "plan-recorded",
    "plan-cleared",
    "goal-required",
    "cycle",
    "invalid-status",
    "invalid-status-reason",
    "invalid-wait",
    "wait-cycle",
    "invalid-watch",
    "goal-not-blocked",
    "goal-requires-initiative",
    "group-parent-required",
    "reorganize-linked",
    "reorganize-delegated",
    "reorganize-above-caller",
    "program-not-allowed",
    "command-id-conflict",
    "storage",
  ]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "group-not-found":
        return "That arc, goal or folder no longer exists in this environment.";
      case "profile-not-found":
        return "This profile no longer exists. Choose another one and try again.";
      case "project-not-found":
        return "The home project does not exist in this environment.";
      case "thread-not-found":
        return "The thread no longer exists in this environment.";
      case "group-exists":
        return "An arc, goal or folder already has this id.";
      case "completion-not-found":
        return "Could not find that completion for this goal.";
      case "evidence-conflict":
        return "Check the latest evidence and submit one report at a time.";
      case "finding-not-found":
        return "This goal has no finding with that number. Use the numbers listed for the goal.";
      case "finding-needs-check":
        return "Only a review or test reports findings. Use fixes for findings this work settled.";
      case "evidence-not-member":
        return "Only a thread that belongs to this goal, or its arc's lead, can report on it.";
      case "review-question":
        return 'question is missing or is not one question. Say in one question what you need the user\'s eye for, ending with a question mark, such as "Does an opened review read clearly?".';
      case "review-result":
        return "This goal has no result with that sequence. Use the sequence that add_evidence returned.";
      case "review-open":
        return "This question is already offered and still open. Withdraw it first to offer it anew.";
      case "review-answered":
        return "The user already answered this. Offer it again only with new evidence, such as a new picture or result.";
      case "review-limit":
        return `A goal can have at most ${MAX_OPEN_GOAL_REVIEWS} open reviews. Withdraw one that no longer matters.`;
      case "review-total":
        return `This goal was already offered ${MAX_GOAL_REVIEWS} reviews, withdrawn ones included, and takes no more. Ask the user in your reply instead.`;
      case "review-goal-dropped":
        return "This goal was dropped, so nothing on it needs a review.";
      case "review-not-found":
        return "Could not find that review on this goal.";
      case "review-closed":
        return "That review was already answered or withdrawn.";
      case "review-not-yours":
        return "Only the thread that offered a review, or the arc's lead, can withdraw it.";
      case "review-user-only":
        return "Only the user can answer a review.";
      case "review-agent-only":
        return "Only an agent can offer or withdraw a review.";
      case "review-empty":
        return "Say what is off, on the picture or below it.";
      case "checking-user-only":
        return "Only the user can start or stop checking a finished goal, or call a false alarm.";
      case "checking-goal-not-done":
        return "Only a finished goal can be kept checked.";
      case "checking-until-past":
        return "Choose an end date that is today or later.";
      case "checking-results-missing":
        return "Choose a results folder or file that exists, by its full path.";
      case "checking-already":
        return "This goal is already being checked.";
      case "checking-started":
        return "A check of this goal was started in the meantime, so nothing was changed.";
      case "checking-stopped":
        return "This check was stopped in the meantime, so nothing was changed.";
      case "checking-restarted":
        return "This check was started over in the meantime, so nothing was changed.";
      case "checking-changed":
        return "This check was changed in the meantime, so nothing was changed now.";
      case "checking-new-finding":
        return "A newer look has answered in the meantime, so nothing was changed. Read what it found first.";
      case "checking-not-found":
        return "This goal is not being checked.";
      case "checking-under-way":
        return "A look at this goal is already under way or waiting.";
      case "checking-not-wrong":
        return "Nothing is reported wrong on this goal now.";
      case "evidence-attachment":
        return "Name a report's files by their path, not by a stored copy.";
      case "document-link-conflict":
        return "The document link has changed. Check its latest revision.";
      case "document-link-already-attached":
        return "This external Markdown file is already linked to this arc or goal.";
      case "document-link-limit":
        return `An arc or goal can hold at most ${MAX_GROUP_DOCUMENT_LINKS} document links.`;
      case "external-document-unavailable":
        return "The external Markdown file is unavailable or in an unsupported location on the hosting machine.";
      case "document-not-found":
        return "No readable file has that path in the project folder or the worktrees of the threads on this work. Check the path.";
      case "document-link-scope":
        return "The document link requires an arc or goal and a source within its scope.";
      case "document-link-user-controlled":
        return "Only the user can change this document’s loading preference or pin.";
      case "decision-conflict":
        return "The decision has changed. Check the latest version before saving.";
      case "check-conflict":
        return "The check has changed. Read its latest version before saving.";
      case "check-limit":
        return `A goal can hold at most ${MAX_GOAL_CHECKS} checks.`;
      case "check-scope":
        return "The goal or check is outside this caller’s edit scope.";
      case "check-reason-required":
        return "Provide a reason to waive a check.";
      case "check-decision-scope":
        return "Check decisions must belong to this goal.";
      case "decision-limit":
        return `A goal can hold at most ${MAX_GOAL_DECISIONS} decisions.`;
      case "tracker-link-limit":
        return `An arc, goal or folder can have up to ${MAX_GROUP_TRACKER_LINKS} tracker links.`;
      case "link-exists":
        return "A tracker link already has this id.";
      case "membership-not-found":
        return "The thread is no longer in this arc, goal or folder.";
      case "goal-required":
        return "This action requires a goal.";
      case "plans-off":
        return "Planned phases is off on this machine. Turn it on in its Settings → Labs.";
      case "plan-names":
        return "Give each planned phase a name of its own.";
      case "plan-recorded":
        return 'A phase in this list already has its result. Leave it out, or give a repeat a new name, such as "Second review".';
      case "plan-cleared":
        return "The user cleared this goal's plan. Plan it again only if the user asked for that, and then pass decidedBy 'user'.";
      case "goal-not-open":
        return "The goal must be open in this environment.";
      case "goal-uses-initiative-lead":
        return "A goal belongs to its arc's lead.";
      case "lead-must-be-top-level":
        return "An arc's lead must be a top-level thread.";
      case "lead-must-be-member":
        return "Add the thread to the arc before setting it as lead.";
      case "cycle":
        return "An arc, goal or folder cannot move inside itself or anything under it.";
      case "invalid-status":
        return "Arcs use active, paused, or done. Goals use active, paused, blocked, needs_you, done, dropped, or a derived status.";
      case "invalid-status-reason":
        return "Paused and blocked goals need a reason, and needs_you and dropped can take one. For another status or an arc, leave reason out and put the text in the notes with set_notes.";
      case "invalid-wait":
        return "Only a blocked goal can wait, and only for another open goal in this environment.";
      case "wait-cycle":
        return "That goal already waits for this one, directly or through other goals.";
      case "invalid-watch":
        return "Only an arc or goal can be watched, with relation watches. An agent can make only itself watch.";
      case "goal-not-blocked":
        return "The goal is not blocked.";
      case "goal-requires-initiative":
        return "A goal must belong to an arc or to a goal in the same arc.";
      case "group-parent-required":
        return "An arc or folder can move only under a folder or to the top level.";
      case "reorganize-linked":
        return "This work was started through a linked environment, so it cannot reorganize this environment's arcs and folders.";
      case "reorganize-delegated":
        return "A delegated helper cannot reorganize arcs and folders. Report the change to your lead, who can make it.";
      case "reorganize-above-caller":
        return "This affects an arc whose lead runs in broader modes than this thread. Ask the user to make the change, or have that lead make it.";
      case "program-not-allowed":
        return "An outside program can only add or remove threads, and not an arc's lead or a thread that watches. Run this from a Weavewing thread, or ask the user.";
      case "command-id-conflict":
        return "This command id has already been used for a different change.";
      case "storage":
        return "Arcs, goals and folders could not be saved or read.";
    }
  }
}
