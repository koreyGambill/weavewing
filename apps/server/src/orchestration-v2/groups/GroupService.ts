import {
  GroupDispatchInput,
  GroupError,
  GroupImportInput,
  GroupMembershipActor,
  GroupMembershipId,
  type GoalReviewFile,
  type GoalReviews,
  type GoalLookAnswer,
  type GoalPendingLook,
  type GoalPlannedPhase,
  type GroupCommand,
  type GroupCommandResult,
  type Group,
  type GroupDocumentLinkId,
  type GroupId,
  type GroupHistoryInput,
  type GroupHistoryPage,
  type GroupSearchInput,
  type GroupSearchResult,
  type GroupOpenGoals,
  type GroupProjection,
  type GroupStreamItem,
  type GroupTicketStates,
  type ProjectId,
  type RunId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { isNetworkPath } from "@weave/shared/path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import {
  NotificationService,
  type ChannelEventInput,
} from "../../notifications/NotificationService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { TicketTracker } from "../../ticketTracker/TicketTracker.ts";
import { ExternalDocumentRegistry } from "../../threadWorkspace/externalDocumentRegistry.ts";
import { questionTargetIsInactive } from "../../waitingItems/waitingContext.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { recordGoalUpdates, recordReviewAnswer } from "./GoalUpdates.ts";
import {
  decideReview,
  GOAL_REVIEW_EVENT,
  isReviewCommand,
  openReviewsAfter,
  readGoalReviews,
  type GoalReviewCommand,
  type SeenFile,
} from "./goalReviews.ts";
import {
  checkingClock,
  decideChecking,
  isCheckingCommand,
  planLook,
  recordLookAnswer,
  type CheckingStep,
} from "./keepChecking.ts";
import { changesLead, GroupDecision, refusesProgram, reorganizesGroups } from "./GroupDecision.ts";
import {
  initiativeLeadPredicate,
  readGroupHistory,
  searchGoalEvidence,
  readGoalInventory,
  readGoal,
  readGoalArc,
  readGroupChanges,
  readGroupCursor,
  readGroupProjection,
  mayCheck,
  readHelpedGoals,
  readHighestFinding,
  readOpenGoals,
  readPhaseResults,
  readRecordingTurn,
  readThreadAccess,
  recordCheckingStep,
  recordGroupChange,
  requireOpenGoal,
  validateGoalEvidence,
} from "./GroupStore.ts";
import {
  agentHome,
  groupsElsewhere,
  makeStoreReads,
  askedHome,
  threadHome,
  threadsElsewhere,
} from "../../profiles/homes.ts";
import { goalLookThreadId } from "./goalLookThread.ts";
import { makePlansOn, readPlanned } from "./goalPlans.ts";
import { renderPhaseReportContext } from "./phaseReportContext.ts";
import {
  openFindings,
  planKey,
  recordedStages,
  withFindingNumbers,
  withRechecks,
  workOf,
} from "./phaseTimeline.ts";
import {
  renderGoalCurationContext,
  renderGoalStanding,
  type GoalCurationContext,
} from "./goalCurationContext.ts";
import { isBitwingTicket, renderTicketReminder, ticketsToSettle } from "./ticketReminder.ts";
import { makeSharedReads } from "./sharedReads.ts";

const TICKET_WAIT = "3 seconds";

/** The arc a goal is in, through any goals above it. */
function arcOf(groups: ReadonlyArray<Group>, goal: Group) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  let group: Group | undefined = goal;
  while (group?.kind === "goal")
    group = group.parentId === null ? undefined : byId.get(group.parentId);
  return group?.kind === "initiative" ? group : undefined;
}

function completionCheckReporting(
  before: GroupProjection,
  after: Pick<GroupProjection, "groups">,
  goalId: GroupId,
  actor: Extract<GroupMembershipActor, { kind: "thread" }>,
) {
  const goal = after.groups.find(({ id }) => id === goalId);
  if (goal?.kind !== "goal" || goal.status !== "done") return undefined;
  const prior = new Map(before.groups.map((group) => [group.id, group]));
  const previous = prior.get(goalId);
  if (previous === undefined || previous.status === "done") return undefined;
  let initiative: Group | undefined = previous;
  while (initiative?.kind === "goal")
    initiative = initiative.parentId === null ? undefined : prior.get(initiative.parentId);
  const isInitiativeLead =
    initiative?.leadThread?.threadId === actor.threadId &&
    initiative.leadThread.environmentId === actor.environmentId;
  const target =
    previous.status === "paused" && isInitiativeLead
      ? { ...previous, status: "active" as const }
      : previous;
  if (questionTargetIsInactive(target, prior)) return undefined;
  const mayReport =
    goal.homeProject.environmentId === actor.environmentId &&
    (isInitiativeLead ||
      before.memberships.some(
        (membership) =>
          membership.groupId === goalId &&
          membership.relation === "member" &&
          membership.thread.threadId === actor.threadId &&
          membership.thread.environmentId === actor.environmentId,
      ));
  if (!mayReport) return undefined;
  const remaining =
    goal.checks?.filter(
      (check) => !check.withdrawn && (check.status === "pending" || check.status === "running"),
    ).length ?? 0;
  if (remaining === 0) return undefined;
  return `Goal ${goalId} was marked done with ${remaining} unresolved ${remaining === 1 ? "check" : "checks"}. Read weave_group_list by goalId and mention any gaps in your reply. Use add_evidence with this completion sequence for later results. Do not reopen the goal solely to report them.`;
}

type ReportFiles = ReadonlyArray<GoalReviewFile>;
type FileStep = (files: ReportFiles) => Effect.Effect<ReportFiles>;
/** What a caller lets the server do with the files a command names. */
export interface GoalFiles {
  /** Stores a copy of each picture. */
  readonly keep?: FileStep | undefined;
  /** Adds the digest of what each file holds now. */
  readonly identify?: FileStep | undefined;
}

export class GroupService extends Context.Service<
  GroupService,
  {
    /**
     * Only a caller the app authenticated as its user may pass the user as `actor`. The server
     * resolves `recordingRunId`, the actor's active run, never a client. It stays out of
     * the retry digest, so a retry from a later run still matches. `files` stores a report's
     * pictures once nothing refuses it, and is the only way for a stored copy to get into one.
     */
    readonly dispatch: (
      input: GroupDispatchInput,
      actor: GroupMembershipActor,
      registeredExternalId?: string,
      recordingRunId?: RunId,
      files?: GoalFiles,
    ) => Effect.Effect<GroupCommandResult, GroupError>;
    readonly importGroups: (
      input: GroupImportInput,
    ) => Effect.Effect<GroupCommandResult, GroupError>;
    readonly scopeThread: (threadId: ThreadId) => Effect.Effect<ScopedThreadRef>;
    readonly withGroupMutationLock: Semaphore.Semaphore["withPermit"];
    readonly list: (
      threadId?: ThreadId,
      includeAncestors?: boolean,
    ) => Effect.Effect<GroupProjection, GroupError>;
    readonly goal: (goalId: GroupId) => Effect.Effect<Group | undefined, GroupError>;
    readonly history: (input: GroupHistoryInput) => Effect.Effect<GroupHistoryPage, GroupError>;
    /** Goals whose reported evidence holds the text, with one line that says what matched. */
    readonly search: (input: GroupSearchInput) => Effect.Effect<GroupSearchResult, GroupError>;
    readonly openGoals: (leadThreadId: ThreadId) => Effect.Effect<GroupOpenGoals, GroupError>;
    /** The lead's open goals as a full checkpoint and as the changes since each was curated. */
    readonly goalCurationContext: (
      leadThreadId: ThreadId,
      turn: { readonly userTurn: boolean },
    ) => Effect.Effect<GoalCurationContext, GroupError>;
    /** A goal's planned phases without a result; none while Planned phases is off. */
    readonly plannedPhases: (
      goal: Pick<Group, "id" | "plan">,
    ) => Effect.Effect<ReadonlyArray<GoalPlannedPhase>, GroupError>;
    /** What asks a thread for this turn's result on the open goals it helps with. */
    readonly phaseReportContext: (threadId: ThreadId) => Effect.Effect<string, GroupError>;
    /** A goal's wanted text, status and recorded stages in words that keep the three apart. */
    readonly goalStanding: (goal: Group) => Effect.Effect<string, GroupError>;
    /** Every review the goal was offered, also once it is done or dropped. */
    readonly reviews: (goalId: GroupId) => Effect.Effect<GoalReviews, GroupError>;
    /**
     * Takes the look that is due on a finished goal the user keeps checking. Two callers never get
     * the same one. Without `look` there is nothing to start now.
     */
    readonly takeDueLook: (
      goalId: GroupId,
    ) => Effect.Effect<{ readonly look?: GoalPendingLook }, GroupError>;
    /**
     * Records what a look found. Call it only for the agent that runs this look; no command and no
     * client reaches it. The first answer counts, and one for a look that is over changes nothing.
     */
    readonly answerLook: (
      goalId: GroupId,
      said: Omit<GoalLookAnswer, "look" | "at">,
    ) => Effect.Effect<{ readonly kind: "recorded" | "repeat" | "late" }, GroupError>;
    readonly ticketStates: (initiativeId: GroupId) => Effect.Effect<GroupTicketStates, GroupError>;
    /**
     * Asks an agent to settle the tickets a finished goal leaves open. Empty with none. A tracker
     * that does not answer in time counts as unreadable, so this never waits long.
     */
    readonly ticketReminder: (goalId: GroupId) => Effect.Effect<string, GroupError>;
    /** The arc's or goal's document links whose file is gone or cannot be read. */
    readonly missingDocuments: (
      groupId: GroupId,
    ) => Effect.Effect<ReadonlyArray<typeof GroupDocumentLinkId.Type>, GroupError>;
    readonly validateGoalAssignment: (goalId: GroupId) => Effect.Effect<void, GroupError>;
    /** The full list now and again after every change, for apps that cannot apply changes. */
    readonly subscribe: () => Stream.Stream<GroupProjection, GroupError>;
    /**
     * What changed since the client's sequence, or the full list, and from then on changes.
     * `goalPlans` says whether the client's list came with the plans of goals.
     */
    readonly subscribeChanges: (
      afterSequence: number | undefined,
      goalPlans?: boolean,
    ) => Stream.Stream<GroupStreamItem, GroupError>;
  }
>()("weave/orchestration-v2/groups/GroupService") {}

const userActor = { kind: "user" } as const;
const isGroupError = Schema.is(GroupError);
const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const GroupRequest = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("dispatch"),
    request: GroupDispatchInput,
    actor: GroupMembershipActor,
  }),
  Schema.Struct({ type: Schema.Literal("import"), request: GroupImportInput }),
]);
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(GroupRequest));

function storageError(cause: unknown) {
  return isGroupError(cause) ? cause : new GroupError({ reason: "storage", cause });
}

function importCommands(
  groups: GroupImportInput["groups"],
  threads: ReadonlyMap<ThreadId, ProjectId>,
  projects: ReadonlySet<ProjectId>,
): Result.Result<ReadonlyArray<GroupCommand>, GroupError> {
  const commands: GroupCommand[] = [];
  for (const group of groups) {
    const counts = new Map<ProjectId, number>();
    const members = [...new Set(group.threadIds)].filter((threadId) => threads.has(threadId));
    for (const threadId of members) {
      const project = threads.get(threadId)!;
      if (projects.has(project)) counts.set(project, (counts.get(project) ?? 0) + 1);
    }
    const home =
      [...counts].sort(([, left], [, right]) => right - left)[0]?.[0] ?? group.fallbackProjectId;
    if (home === undefined) return Result.fail(new GroupError({ reason: "project-not-found" }));
    commands.push({
      type: "group.create",
      groupId: group.groupId,
      homeProjectId: home,
      name: group.name,
    });
    for (const threadId of members)
      commands.push({ type: "membership.add", threadId, groupId: group.groupId });
  }
  return Result.succeed(commands);
}

/** Goals and initiatives this change finished, as events for subscribed channels. */
function finishedEvents(
  before: Pick<GroupProjection, "groups">,
  after: Pick<GroupProjection, "groups">,
  environmentId: string,
  threadTitles: ReadonlyMap<ThreadId, string>,
): ReadonlyArray<ChannelEventInput> {
  const prior = new Map(before.groups.map((group) => [group.id, group]));
  const current = new Map(after.groups.map((group) => [group.id, group]));
  const localThread = (group: Group | undefined) =>
    group?.leadThread?.environmentId === environmentId ? group.leadThread.threadId : null;
  const events: ChannelEventInput[] = [];
  for (const group of after.groups) {
    if (group.status !== "done" || prior.get(group.id)?.status === "done") continue;
    if (group.kind !== "goal" && group.kind !== "initiative") continue;
    const ancestors: Group[] = [];
    for (
      let parent = group.parentId === null ? undefined : current.get(group.parentId);
      parent !== undefined;
      parent = parent.parentId === null ? undefined : current.get(parent.parentId)
    )
      ancestors.push(parent);
    const initiative = ancestors.find((ancestor) => ancestor.kind === "initiative");
    const threadId = localThread(group) ?? (group.kind === "goal" ? localThread(initiative) : null);
    const children = after.groups.filter(
      (child) => child.parentId === group.id && child.kind === "goal",
    );
    const goals = children.filter((child) => child.status === "done");
    const count =
      goals.length === 1
        ? "1 goal"
        : goals.length === children.length
          ? `All ${goals.length} goals`
          : `${goals.length} goals`;
    events.push({
      kind: group.kind === "goal" ? "goal-finished" : "initiative-done",
      subject: (threadId === null ? undefined : threadTitles.get(threadId)) ?? group.name,
      title: group.name,
      ...(group.kind === "initiative" && goals.length > 0
        ? {
            body: `${count} finished: ${goals.map((goal) => goal.name).join(", ")}.`,
          }
        : {}),
      threadId,
      groupId: group.id,
      projectId:
        group.homeProject.environmentId === environmentId ? group.homeProject.projectId : null,
      groupIds: [group.id, ...ancestors.map((ancestor) => ancestor.id)],
    });
  }
  return events;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const loggedUnreadable = new Set<number>();
  const notifications = yield* NotificationService;
  const sink = yield* EventSinkV2;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const identity = yield* ServerEnvironmentIdentity;
  const tracker = yield* TicketTracker;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const externalDocuments = yield* Effect.serviceOption(ExternalDocumentRegistry);
  const settings = yield* ServerSettingsService;
  const plansOn = yield* makePlansOn;
  const environmentId = yield* identity.getEnvironmentId;
  const scope = yield* Effect.scope;

  const list = Effect.fn("GroupService.list")(function* (
    threadId?: ThreadId,
    includeAncestors?: boolean,
  ) {
    return yield* readGroupProjection(
      sql,
      threadId === undefined ? undefined : { environmentId, threadId },
      includeAncestors,
    ).pipe(Effect.mapError(storageError));
  });

  /** The arcs, goals and folders the calling agent may not know of. None for the user. */
  const behindWall = Effect.gen(function* () {
    const caller = yield* agentHome(sql);
    return caller === undefined
      ? new Set<GroupId>()
      : yield* groupsElsewhere(sql, caller.homeProfileId);
  }).pipe(Effect.mapError(storageError));

  /** A group of another profile answers an agent like one that does not exist. */
  const requireReach = Effect.fn("GroupService.requireReach")(function* (groupId: GroupId) {
    if ((yield* behindWall).has(groupId))
      return yield* new GroupError({ reason: "group-not-found" });
  });

  /** The list as the calling agent may see it: the groups and member threads of its profile. */
  const withinWall = Effect.fn("GroupService.withinWall")(function* (
    projection: GroupProjection,
    /** The thread the list is for, when it is for one. */
    receiver?: ThreadId,
  ) {
    const caller =
      (yield* agentHome(sql)) ??
      (receiver === undefined ? undefined : { homeProfileId: yield* threadHome(sql, receiver) });
    if (caller === undefined) return projection;
    const groups = yield* groupsElsewhere(sql, caller.homeProfileId);
    const threads = yield* threadsElsewhere(
      sql,
      caller.homeProfileId,
      projection.memberships.flatMap(({ thread }) =>
        thread.environmentId === environmentId ? [thread.threadId] : [],
      ),
    );
    if (groups.size === 0 && threads.size === 0) return projection;
    return {
      ...projection,
      groups: projection.groups.filter(({ id }) => !groups.has(id)),
      memberships: projection.memberships.filter(
        ({ groupId, thread }) =>
          !groups.has(groupId) &&
          !(thread.environmentId === environmentId && threads.has(thread.threadId)),
      ),
    };
  }, Effect.mapError(storageError));

  /** The groups a thread may be told of are those of its own profile, whoever asks for the text. */
  const elsewhereFor = Effect.fn("GroupService.elsewhereFor")(function* (threadId: ThreadId) {
    return yield* groupsElsewhere(sql, yield* threadHome(sql, threadId));
  }, Effect.mapError(storageError));

  /** Refuses an agent's change that names an arc, goal, folder or thread of another profile. */
  const refuseAcrossWall = Effect.fn("GroupService.refuseAcrossWall")(function* (
    commands: ReadonlyArray<GroupCommand>,
  ) {
    const caller = yield* agentHome(sql).pipe(Effect.mapError(storageError));
    if (caller === undefined) return;
    const groups = yield* behindWall;
    const named = commands.flatMap((command) => [
      command.groupId,
      ...("parentId" in command && command.parentId != null ? [command.parentId] : []),
      ...("toGroupId" in command ? [command.toGroupId] : []),
      ...("waitsForGoalId" in command && command.waitsForGoalId != null
        ? [command.waitsForGoalId]
        : []),
    ]);
    if (named.some((id) => groups.has(id)))
      return yield* new GroupError({ reason: "group-not-found" });
    const threads = yield* threadsElsewhere(
      sql,
      caller.homeProfileId,
      commands.flatMap((command) => [
        ...("threadId" in command && command.threadId !== null ? [command.threadId] : []),
        ...(command.type === "group.attach-document" &&
        command.source.kind === "artifact" &&
        command.source.thread.environmentId === environmentId
          ? [command.source.thread.threadId]
          : []),
      ]),
    ).pipe(Effect.mapError(storageError));
    if (threads.size > 0) return yield* new GroupError({ reason: "thread-not-found" });
  });

  /**
   * How goals leave the server: whole, or without their plans while Planned phases is off. Every
   * answer to a client or an agent goes through it, and what changes goals reads them itself.
   */
  const outgoing = Effect.map(plansOn, (plans) => {
    const group = ({ plan, ...rest }: Group): Group =>
      plans && plan !== undefined ? { ...rest, plan } : rest;
    return {
      plans,
      group,
      projection: (projection: GroupProjection): GroupProjection => ({
        ...projection,
        ...(plans ? { goalPlans: true } : {}),
        groups: projection.groups.map(group),
      }),
    };
  });

  /** Switching plans on or off changes what clients may hold, though no goal changed. */
  const plansSwitched = settings.subscribeChanges.pipe(
    Effect.map((changes) =>
      changes.pipe(
        Stream.mapEffect(() =>
          settings.settingsOfEveryProfile.pipe(
            Effect.map((all) => all.map((entry) => entry.settings.goalPlansEnabled).join()),
            Effect.orElseSucceed(() => ""),
          ),
        ),
        Stream.changes,
      ),
    ),
  );

  const shareRead = makeSharedReads<GroupStreamItem, GroupError>(scope);

  /** What a client at `afterSequence` needs. Decides first, because either read is large. */
  const changesSince = Effect.fn("GroupService.changesSince")(function* (
    afterSequence: number | undefined,
    heldPlans: boolean,
  ) {
    const { plans, group, projection } = yield* outgoing;
    const { through, canContinue } = yield* readGroupCursor(sql, afterSequence ?? 0).pipe(
      Effect.mapError(storageError),
    );
    const full = shareRead("list", through, plans, list().pipe(Effect.map(projection)));
    if (afterSequence === undefined || !canContinue || heldPlans !== plans) return yield* full;
    if (afterSequence === through) {
      return {
        kind: "changes" as const,
        afterSequence,
        sequence: through,
        groups: [],
        memberships: [],
        removedGroupIds: [],
        removedMembershipIds: [],
      } satisfies GroupStreamItem;
    }
    return yield* shareRead(
      afterSequence,
      through,
      plans,
      readGroupChanges(sql, afterSequence).pipe(
        Effect.mapError(storageError),
        Effect.flatMap((changes) =>
          changes === null
            ? full
            : Effect.succeed({ ...changes, groups: changes.groups.map(group) }),
        ),
      ),
    );
  });

  const resultsOf = Effect.fn("GroupService.resultsOf")(function* (goalId: GroupId) {
    const arc = yield* readGoalArc(sql, goalId);
    return arc === undefined ? [] : yield* readPhaseResults(sql, arc.id, goalId);
  }, Effect.mapError(storageError));

  const plannedPhases = Effect.fn("GroupService.plannedPhases")(function* (
    goal: Pick<Group, "id" | "plan">,
  ) {
    return (yield* plansOn) ? yield* readPlanned(sql, goal) : [];
  }, Effect.mapError(storageError));

  /**
   * Refuses to plan again what the present plan already has a result for. A list that repeats it by
   * mistake would show finished work as ahead.
   */
  const checkPlan = Effect.fn("GroupService.checkPlan")(function* (
    { groups }: GroupProjection,
    { groupId, phases }: Extract<GroupCommand, { type: "group.set-plan" }>,
  ) {
    if (!(yield* plansOn)) return yield* new GroupError({ reason: "plans-off" });
    const goal = groups.find(({ id }) => id === groupId);
    if (goal?.plan === undefined) return;
    const ahead = new Set((yield* plannedPhases(goal)).map(planKey));
    const recorded = new Set(goal.plan.phases.map(planKey).filter((key) => !ahead.has(key)));
    if (phases.some((phase) => recorded.has(planKey(phase))))
      return yield* new GroupError({ reason: "plan-recorded" });
  });

  /** Refuses a report that its writer may not make or that does not fit the goal. */
  const checkEvidence = Effect.fn("GroupService.checkEvidence")(function* (
    before: GroupProjection,
    commands: ReadonlyArray<GroupCommand>,
    command: Extract<GroupCommand, { type: "group.add-evidence" }>,
    actor: GroupMembershipActor,
  ) {
    if (commands.length !== 1) return yield* new GroupError({ reason: "evidence-conflict" });
    const { groupId, completionSequence, report } = command;
    const goal = before.groups.find(({ id }) => id === groupId);
    if (goal?.kind !== "goal" || goal.homeProject.environmentId !== environmentId)
      return yield* new GroupError({ reason: "group-not-found" });
    const arc = arcOf(before.groups, goal);
    const initiativeId = command.initiativeId ?? arc?.id;
    if (initiativeId === undefined)
      return yield* new GroupError({ reason: "goal-requires-initiative" });
    const isActor = (thread: ScopedThreadRef | null | undefined) =>
      actor.kind === "thread" &&
      thread?.threadId === actor.threadId &&
      thread.environmentId === actor.environmentId;
    if (
      actor.kind === "thread" &&
      !isActor(arc?.leadThread) &&
      !before.memberships.some(
        (link) => link.groupId === groupId && link.relation === "member" && isActor(link.thread),
      )
    )
      return yield* new GroupError({ reason: "evidence-not-member" });
    if (
      report.files?.some(
        ({ attachmentId, artifactId }) =>
          attachmentId !== undefined || (artifactId !== undefined && actor.kind !== "thread"),
      )
    )
      return yield* new GroupError({ reason: "evidence-attachment" });
    const results = yield* readPhaseResults(sql, initiativeId, groupId);
    const evidence = {
      goalId: groupId,
      ...(completionSequence === undefined ? {} : { completionSequence }),
      report,
    };
    yield* validateGoalEvidence(sql, initiativeId, evidence, environmentId, results);
    return { initiativeId, evidence, results };
  });

  /** The goal with its arc, when this server is the goal's home. */
  const ownGoal = Effect.fn("GroupService.ownGoal")(function* (
    { groups }: GroupProjection,
    goalId: GroupId,
  ) {
    // Its caller's list holds every profile, and a goal can move while a look at it runs.
    yield* requireReach(goalId);
    const goal = groups.find(({ id }) => id === goalId);
    if (goal?.kind !== "goal" || goal.homeProject.environmentId !== environmentId)
      return yield* new GroupError({ reason: "group-not-found" });
    const arc = arcOf(groups, goal);
    if (arc === undefined) return yield* new GroupError({ reason: "goal-requires-initiative" });
    return { goal, arc };
  });

  /** Decides a review's next step. Every way to offer, withdraw or answer one passes here. */
  const checkReview = Effect.fn("GroupService.checkReview")(function* (
    before: GroupProjection,
    commands: ReadonlyArray<GroupCommand>,
    command: GoalReviewCommand,
    actor: GroupMembershipActor,
    {
      kept,
      unread = false,
    }: { readonly kept?: ReportFiles | undefined; readonly unread?: boolean },
  ) {
    if (commands.length !== 1) return yield* new GroupError({ reason: "evidence-conflict" });
    const { groupId } = command;
    const { goal, arc } = yield* ownGoal(before, groupId);
    const isActor = (thread: ScopedThreadRef | null) =>
      actor.kind === "thread" &&
      thread?.threadId === actor.threadId &&
      thread.environmentId === actor.environmentId;
    const leads = isActor(arc.leadThread);
    const offers = command.type === "group.offer-review" ? command.offer : undefined;
    if (offers?.files?.some(({ attachmentId }) => attachmentId !== undefined))
      return yield* new GroupError({ reason: "evidence-attachment" });
    const reviews = yield* readGoalReviews(sql, groupId);
    const entry = yield* decideReview({
      command,
      actor,
      goal,
      leads,
      mayReport:
        leads ||
        before.memberships.some(
          (link) => link.groupId === groupId && link.relation === "member" && isActor(link.thread),
        ),
      kept,
      unread,
      results: offers?.results?.length ? yield* readPhaseResults(sql, arc.id, groupId) : [],
      reviews,
    });
    return { goal, arc, entry, reviews };
  });

  const readable = Effect.fn("GroupService.readable")((file: string) =>
    fs.access(file, { readable: true }).pipe(
      Effect.andThen(fs.stat(file)),
      Effect.map(({ type }) => type === "File"),
      Effect.orElseSucceed(() => false),
    ),
  );

  /** Whether each path is missing from the project folder and from the worktrees of the group's leads and members. */
  const missingProjectFiles = Effect.fn("GroupService.missingProjectFiles")(function* (
    { groups, memberships }: GroupProjection,
    groupId: GroupId,
    projectId: ProjectId,
  ) {
    const byId = new Map(groups.map((group) => [group.id, group]));
    const threads = memberships.flatMap(({ groupId: id, relation, thread }) =>
      id === groupId && relation === "member" ? [thread] : [],
    );
    for (let group = byId.get(groupId); group !== undefined;) {
      if (group.leadThread !== null) threads.push(group.leadThread);
      group = group.parentId === null ? undefined : byId.get(group.parentId);
    }
    const ids = threads.flatMap((thread) =>
      thread.environmentId === environmentId ? [thread.threadId] : [],
    );
    const folders = (yield* sql<{ readonly folder: string }>`
      SELECT workspace_root AS folder FROM projection_projects
      WHERE deleted_at IS NULL AND project_id = ${projectId}
      UNION
      SELECT json_extract(payload_json, '$.worktreePath') AS folder
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND project_id = ${projectId}
        AND thread_id IN (SELECT value FROM json_each(${yield* encodeIds(ids)}))
        AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
    `).map(({ folder }) => folder);
    // Without a folder this server can look in, nothing says the file is missing.
    const unknown = folders.length === 0 || folders.some(isNetworkPath);
    return Effect.fn("GroupService.missingProjectFile")(function* (file: string) {
      if (unknown) return false;
      const found = yield* Effect.forEach(folders, (folder) => readable(path.join(folder, file)), {
        concurrency: 4,
      });
      return !found.includes(true);
    });
  }, Effect.mapError(storageError));

  /**
   * Whether the request attaches a project file that is not there. A request that also changes who
   * works on what is not judged, because the file may be in the worktree of a thread it adds.
   */
  const attachesMissingFile = Effect.fn("GroupService.attachesMissingFile")(function* ({
    commands,
  }: GroupDispatchInput) {
    const attached = commands.flatMap((command) =>
      command.type === "group.attach-document" ? [command] : [],
    );
    if (attached.length === 0 || attached.length < commands.length) return false;
    const projection = yield* list();
    for (const { groupId, source } of attached) {
      if (source.kind !== "project" || source.environmentId !== environmentId) continue;
      const isMissing = yield* missingProjectFiles(projection, groupId, source.projectId);
      if (yield* isMissing(source.path)) return true;
    }
    return false;
  });

  const mutations = yield* Semaphore.make(1);
  const commitGroupChange: typeof sink.commitGroupChange = (change) =>
    mutations.withPermit(sink.commitGroupChange(change));
  const commit = Effect.fn("GroupService.commit")(
    function* (input: typeof GroupRequest.Type, recordingRunId?: RunId, access: GoalFiles = {}) {
      // Read before the transaction, and told only to a caller whose request is otherwise allowed.
      const missingFile = input.type === "dispatch" && (yield* attachesMissingFile(input.request));
      const requestBytes = new TextEncoder().encode(yield* encodeRequest(input));
      const requestDigest = Hex.encode(yield* digest.digest(Digest.sha256, requestBytes));
      const commandId = input.request.commandId;
      let finished: ReadonlyArray<ChannelEventInput> = [];
      let files: ReportFiles | undefined;
      let seen: ReadonlyArray<SeenFile> = [];
      const { keep = Effect.succeed, identify = Effect.succeed } = access;
      if (input.type === "dispatch" && (access.keep ?? access.identify) !== undefined) {
        const { commands } = input.request;
        const command = commands.find((item) => item.type === "group.add-evidence");
        const recorded = yield* sql`
          SELECT 1 FROM orchestration_group_events WHERE command_id = ${commandId}
        `;
        if (command?.report.files !== undefined && recorded.length === 0) {
          yield* checkEvidence(yield* list(), commands, command, input.actor);
          files = yield* keep(command.report.files);
        }
        const offer = commands.find((item) => item.type === "group.offer-review");
        if (offer !== undefined && recorded.length === 0) {
          const check = Effect.fnUntraced(function* (state: Parameters<typeof checkReview>[4]) {
            return yield* checkReview(yield* list(), commands, offer, input.actor, state);
          });
          const { entry } = yield* check({ unread: true });
          if (entry.change.type === "offered") {
            // A new version at the same place is new, so content is read before it is judged, and
            // copied only once nothing refuses it.
            const kept = yield* identify(entry.change.offer.files);
            yield* check({ kept });
            files = yield* identify(yield* keep(kept));
          }
        }
        const answered = commands.find((item) => item.type === "group.answer-review");
        if (answered !== undefined && access.identify && recorded.length === 0) {
          const review = (yield* readGoalReviews(sql, answered.groupId)).find(
            ({ id }) => id === answered.reviewId,
          );
          const changeable = (review?.offer.files ?? []).flatMap(({ digest, ...file }, index) =>
            digest === undefined || file.attachmentId !== undefined ? [] : [{ file, index }],
          );
          // Asked without the old digest, so one that cannot be read now comes back with none.
          const now = yield* identify(changeable.map(({ file }) => file));
          seen = now.map(({ digest = null }, at) => ({ file: changeable[at]!.index, digest }));
        }
      }
      const result = yield* commitGroupChange(
        Effect.gen(function* () {
          const [receipt] = yield* sql<{
            readonly sequence: number;
            readonly request_digest: string;
            readonly check_reporting: string | null;
          }>`
          SELECT sequence, request_digest, json_extract(payload_json, '$.checkReporting') AS check_reporting
          FROM orchestration_group_events WHERE command_id = ${commandId}
        `;
          if (receipt !== undefined) {
            return receipt.request_digest === requestDigest
              ? {
                  sequence: receipt.sequence,
                  committed: false,
                  ...(receipt.check_reporting === null
                    ? {}
                    : { checkReporting: receipt.check_reporting }),
                }
              : yield* new GroupError({ reason: "command-id-conflict" });
          }

          if (input.type === "dispatch") yield* refuseAcrossWall(input.request.commands);
          const before = yield* list();
          const recordingTurn =
            input.type === "dispatch" &&
            input.actor.kind === "thread" &&
            recordingRunId !== undefined
              ? yield* readRecordingTurn(sql, input.actor, recordingRunId, environmentId)
              : undefined;
          const recording = recordingTurn === undefined ? {} : { recordingTurn };
          if (input.type === "dispatch") {
            const command = input.request.commands.find(
              (item) => item.type === "group.add-evidence",
            );
            if (command !== undefined) {
              const { groupId, completionSequence, report } = command;
              const { initiativeId, evidence, results } = yield* checkEvidence(
                before,
                input.request.commands,
                command,
                input.actor,
              );
              const entry = {
                ...evidence,
                report: withFindingNumbers(
                  {
                    ...(completionSequence === undefined ? withRechecks(report) : report),
                    ...(files === undefined ? {} : { files }),
                  },
                  results.filter(
                    ({ sequence, runId, completion, report: earlier }) =>
                      sequence === report.correctsSequence ||
                      (completionSequence === undefined &&
                        !completion &&
                        runId !== null &&
                        runId === recordingTurn?.runId &&
                        workOf(earlier, runId) === workOf(report, runId)),
                  ),
                  report.findings?.length ? yield* readHighestFinding(sql, groupId) : 0,
                ),
              };
              const now = DateTime.formatIso(yield* DateTime.now);
              const sequence = yield* recordGroupChange(sql, {
                type: "groups.dispatched",
                command: { id: commandId, requestDigest },
                before,
                after: before,
                now,
                actor: input.actor,
                evidence: { initiativeId, entry },
                ...recording,
              });
              yield* recordGoalUpdates(sql, {
                outcomes: [],
                before,
                after: before,
                evidence: entry,
                sequence,
                now,
                actor: input.actor,
                environmentId,
              });
              return { committed: true, sequence };
            }
          }
          const reviewed =
            input.type === "dispatch" ? input.request.commands.find(isReviewCommand) : undefined;
          if (input.type === "dispatch" && reviewed !== undefined) {
            const { goal, arc, reviews, ...checked } = yield* checkReview(
              before,
              input.request.commands,
              reviewed,
              input.actor,
              { kept: files },
            );
            const entry =
              checked.entry.change.type === "answered" && seen.length > 0
                ? { ...checked.entry, change: { ...checked.entry.change, seen } }
                : checked.entry;
            const now = DateTime.formatIso(yield* DateTime.now);
            const sequence = yield* recordGroupChange(sql, {
              type: GOAL_REVIEW_EVENT,
              command: { id: commandId, requestDigest },
              before,
              after: before,
              now,
              actor: input.actor,
              review: {
                initiativeId: arc.id,
                entry,
                open: openReviewsAfter(reviews, entry, now),
              },
              ...recording,
            });
            const review = reviews.find(({ id }) => id === entry.reviewId);
            if (entry.change.type === "answered" && review !== undefined)
              yield* recordReviewAnswer(
                sql,
                {
                  before,
                  after: before,
                  sequence,
                  now,
                  actor: input.actor,
                  environmentId,
                  outcomes: [],
                },
                goal,
                review,
                entry.change.answer,
                seen,
              );
            return { committed: true, sequence };
          }
          const checking =
            input.type === "dispatch" ? input.request.commands.find(isCheckingCommand) : undefined;
          if (input.type === "dispatch" && checking !== undefined) {
            if (input.request.commands.length !== 1)
              return yield* new GroupError({ reason: "evidence-conflict" });
            const { goal } = yield* ownGoal(before, checking.groupId);
            const clock = checkingClock(yield* DateTime.now);
            const results = checking.type === "group.keep-checking" ? checking.results : undefined;
            const resultsTarget =
              results === undefined || !path.isAbsolute(results)
                ? undefined
                : yield* fs.realPath(results).pipe(Effect.orElseSucceed(() => undefined));
            const [project] = yield* sql<{ readonly path: string }>`
              SELECT workspace_root AS path FROM projection_projects
              WHERE project_id = ${goal.homeProject.projectId}`;
            const decided = decideChecking({
              command: checking,
              actor: input.actor,
              goal,
              clock,
              freshId: SecureRandom.uuidV4Unsafe,
              resultsTarget,
              projectPath: project?.path,
            });
            if (isGroupError(decided)) return yield* decided;
            return yield* recordCheckingStep(sql, {
              ...decided,
              goal,
              command: { id: commandId, requestDigest },
              before,
              now: clock.now,
              actor: input.actor,
              ...recording,
            });
          }
          const priorLeads = new Map(before.groups.map((group) => [group.id, group.leadThread]));
          const threadIds =
            input.type === "import"
              ? input.request.groups.flatMap((group) => group.threadIds)
              : input.request.commands.flatMap((command) => {
                  if (
                    command.type === "group.attach-document" &&
                    command.source.kind === "artifact"
                  )
                    return [command.source.thread.threadId];
                  if (command.type === "membership.add") return [command.threadId];
                  if (command.type === "group.set-lead" && command.threadId !== null)
                    return [command.threadId];
                  if (command.type === "group.set-kind" && command.kind === "initiative") {
                    const lead = priorLeads.get(command.groupId);
                    if (lead?.environmentId === environmentId) return [lead.threadId];
                  }
                  return [];
                });
          if (input.type === "dispatch" && input.actor.kind === "thread") {
            threadIds.push(input.actor.threadId);
          }
          const threadRows = yield* sql<{
            readonly thread_id: ThreadId;
            readonly project_id: ProjectId;
            readonly top_level: number;
          }>`
            SELECT thread_id, project_id, (${initiativeLeadPredicate(sql)}) AS top_level
            FROM orchestration_v2_projection_threads
            WHERE deleted_at IS NULL
              AND thread_id IN (SELECT value FROM json_each(${yield* encodeIds(threadIds)}))
          `;
          const threads = new Map(
            threadRows.map(({ thread_id, project_id }) => [thread_id, project_id]),
          );
          const topLevelThreads = new Set(
            threadRows.filter(({ top_level }) => top_level === 1).map(({ thread_id }) => thread_id),
          );
          const projectIds =
            input.type === "import"
              ? [
                  ...threads.values(),
                  ...input.request.groups.flatMap((group) =>
                    group.fallbackProjectId === undefined ? [] : [group.fallbackProjectId],
                  ),
                ]
              : input.request.commands.flatMap((command) => {
                  if (
                    command.type === "group.attach-document" &&
                    command.source.kind !== "artifact"
                  )
                    return [command.source.projectId];
                  return command.type === "group.create" && command.homeProjectId !== undefined
                    ? [command.homeProjectId]
                    : [];
                });
          const projects = new Set(
            (yield* sql<{ readonly project_id: ProjectId }>`
            SELECT project_id FROM projection_projects
            WHERE deleted_at IS NULL
              AND project_id IN (SELECT value FROM json_each(${yield* encodeIds(projectIds)}))
          `).map(({ project_id }) => project_id),
          );

          const commands =
            input.type === "import"
              ? yield* Effect.fromResult(importCommands(input.request.groups, threads, projects))
              : input.request.commands;

          const now = DateTime.formatIso(yield* DateTime.now);
          const decision = new GroupDecision(before, now);
          const liveThreads = new Set(threads.keys());
          const current = new Map(before.groups.map((group) => [group.id, group]));
          const threadAccess =
            input.type === "dispatch" &&
            input.actor.kind === "thread" &&
            commands.some(
              (command) =>
                command.type === "group.create" ||
                reorganizesGroups(command, current.get(command.groupId)) ||
                changesLead(command, current.get(command.groupId)),
            )
              ? yield* readThreadAccess(sql, [
                  input.actor.threadId,
                  ...before.groups.flatMap(({ leadThread }) =>
                    leadThread?.environmentId === environmentId ? [leadThread.threadId] : [],
                  ),
                ])
              : new Map();
          const setsPlan = commands.find((command) => command.type === "group.set-plan");
          const replacedPlan = before.groups
            .find(({ id }) => id === setsPlan?.groupId)
            ?.plan?.phases.map(({ name }) => name);
          for (const command of commands) {
            if (command.type === "group.set-plan") yield* checkPlan(before, command);
            const failure = decision.apply(command, {
              environmentId,
              actor: input.type === "dispatch" ? input.actor : userActor,
              projects,
              threads: liveThreads,
              threadProjects: threads,
              topLevelThreads,
              threadAccess,
              freshId: GroupMembershipId.make(yield* random.uuidV4()),
              homeProfileId:
                command.type !== "group.create"
                  ? undefined
                  : input.type === "dispatch" && input.actor.kind === "thread"
                    ? yield* threadHome(sql, input.actor.threadId)
                    : yield* askedHome(sql, command.homeProfileId),
            });
            if (failure !== undefined) return yield* failure;
          }

          const decisionFailure = decision.validateDecisionChanges();
          if (decisionFailure !== undefined) return yield* decisionFailure;
          if (missingFile) return yield* new GroupError({ reason: "document-not-found" });
          const waitOutcomes = decision.settleWaits();
          const after = decision.snapshot();
          const completedGoal =
            input.type === "dispatch" && input.actor.kind === "thread"
              ? commands.find(
                  (command) => command.type === "group.set-status" && command.status === "done",
                )
              : undefined;
          const checkReporting =
            completedGoal?.type === "group.set-status" &&
            input.type === "dispatch" &&
            input.actor.kind === "thread"
              ? completionCheckReporting(before, after, completedGoal.groupId, input.actor)
              : undefined;
          const untitled = finishedEvents(before, after, environmentId, new Map());
          const leadIds = [
            ...new Set(
              untitled.flatMap((event) => (event.threadId === null ? [] : [event.threadId])),
            ),
          ];
          const titles =
            leadIds.length === 0
              ? []
              : yield* sql<{ readonly thread_id: ThreadId; readonly title: string }>`
                SELECT thread_id, title FROM orchestration_v2_projection_threads
                WHERE thread_id IN (SELECT value FROM json_each(${yield* encodeIds(leadIds)}))
              `;
          finished = finishedEvents(
            before,
            after,
            environmentId,
            new Map(titles.map((row) => [row.thread_id, row.title])),
          );
          const actor = input.type === "dispatch" ? input.actor : userActor;
          const sequence = yield* recordGroupChange(sql, {
            type: input.type === "import" ? "groups.imported" : "groups.dispatched",
            command: { id: commandId, requestDigest },
            before,
            after,
            now,
            actor,
            ...recording,
            ...(checkReporting === undefined ? {} : { checkReporting }),
          });
          const kept = new Map(after.groups.map((group) => [group.id, group.keepChecking]));
          for (const goal of before.groups) {
            const state = goal.keepChecking?.state ?? "paused";
            const left = kept.get(goal.id) ?? null;
            const { pending } = goal.keepChecking ?? {};
            const isReopened = left?.pending?.reopened === true && pending?.reopened !== true;
            // A paused check ended for the user before.
            if (state === "paused" || (left !== null && !isReopened) || actor.kind === "user")
              continue;
            yield* recordCheckingStep(sql, {
              goal,
              step: isReopened ? "reopened" : "removed",
              news: {
                kind: isReopened
                  ? "reopened"
                  : after.groups.some(({ id }) => id === goal.id)
                    ? "dropped"
                    : "deleted",
                threadId: actor.kind === "thread" ? actor.threadId : null,
                wasRed: state === "wrong",
              },
              after: left,
              before,
              now,
              actor,
              ...recording,
            });
          }
          // Imported goals bring their history with them; it is not news here.
          if (input.type === "dispatch")
            yield* recordGoalUpdates(sql, {
              outcomes: waitOutcomes,
              before,
              after,
              sequence,
              now,
              actor,
              environmentId,
            });
          return {
            committed: true,
            ...(checkReporting === undefined ? {} : { checkReporting }),
            ...(replacedPlan?.length ? { replacedPlan } : {}),
            sequence,
          };
        }),
      );
      // A channel that cannot take the post must not undo the change that finished the goal.
      yield* Effect.forEach(finished, (event) =>
        notifications.postEvent(event).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not post a finished goal to its channels", {
              kind: event.kind,
              reason: error.reason,
            }),
          ),
        ),
      );
      return result;
    },
    (effect) => effect.pipe(Effect.mapError(storageError)),
  );

  /** Decides and stores a look's step in one transaction. Without an entry the goal stays as is. */
  const stepLook = Effect.fn("GroupService.stepLook")(function* <A>(
    goalId: GroupId,
    decide: (
      goal: Group,
      clock: ReturnType<typeof checkingClock>,
    ) => { readonly entry?: CheckingStep; readonly result: A },
  ) {
    let result: A | undefined;
    yield* commitGroupChange(
      Effect.gen(function* () {
        const before = yield* list();
        const { goal } = yield* ownGoal(before, goalId);
        const clock = checkingClock(yield* DateTime.now);
        const decided = decide(goal, clock);
        result = decided.result;
        if (decided.entry === undefined) return { committed: false, sequence: before.sequence };
        return yield* recordCheckingStep(sql, {
          ...decided.entry,
          goal,
          before,
          now: clock.now,
          actor: { kind: "system" },
        });
      }),
    );
    return result!;
  }, Effect.mapError(storageError));

  const store = GroupService.of({
    withGroupMutationLock: mutations.withPermit,
    scopeThread: Effect.fn("GroupService.scopeThread")((threadId: ThreadId) =>
      Effect.succeed({ threadId, environmentId }),
    ),
    list: Effect.fn("GroupService.sendList")(function* (
      threadId?: ThreadId,
      includeAncestors?: boolean,
    ) {
      const projection = yield* withinWall(yield* list(threadId, includeAncestors), threadId);
      return (yield* outgoing).projection(projection);
    }),
    goal: Effect.fn("GroupService.goal")(function* (goalId: GroupId) {
      const goal = yield* readGoal(sql, goalId);
      if (goal === undefined || (yield* behindWall).has(goalId)) return undefined;
      return (yield* outgoing).group(goal);
    }, Effect.mapError(storageError)),
    history: Effect.fn("GroupService.history")(function* (input: GroupHistoryInput) {
      yield* requireReach(input.initiativeId);
      const page = yield* readGroupHistory(sql, input);
      const { plans, group } = yield* outgoing;
      return {
        ...page,
        ...(plans ? { goalPlans: true as const } : {}),
        entries: page.entries.map((entry) => ({
          ...entry,
          changes: entry.changes.map((change) =>
            change.entity === "membership"
              ? change
              : {
                  ...change,
                  before: change.before && group(change.before),
                  after: change.after && group(change.after),
                },
          ),
        })),
      };
    }, Effect.mapError(storageError)),
    search: Effect.fn("GroupService.search")(function* (input: GroupSearchInput) {
      const hits = yield* searchGoalEvidence(sql, input, loggedUnreadable);
      const hidden = yield* behindWall;
      return { hits: hits.filter(({ goalId }) => !hidden.has(goalId)) };
    }, Effect.mapError(storageError)),
    ticketStates: Effect.fn("GroupService.ticketStates")(function* (initiativeId: GroupId) {
      const { groups } = yield* list();
      const subtree = (parentId: GroupId): Group[] =>
        groups
          .filter((group) => group.kind === "goal" && group.parentId === parentId)
          .toSorted((a, b) => a.order - b.order)
          .flatMap((goal) => [goal, ...subtree(goal.id)]);
      const links = [
        ...groups.filter((group) => group.id === initiativeId),
        ...subtree(initiativeId),
      ].flatMap((group) => group.trackerLinks.filter((link) => link.target === "ticket"));
      return yield* Effect.forEach(
        links,
        (link) =>
          (isBitwingTicket(link) ? tracker.get(link.key) : Effect.succeed(null)).pipe(
            Effect.map((ticket) => ({ linkId: link.id, done: ticket?.terminal ?? null })),
          ),
        { concurrency: 4 },
      );
    }),
    ticketReminder: Effect.fn("GroupService.ticketReminder")(function* (goalId: GroupId) {
      const keys = ticketsToSettle((yield* withinWall(yield* list())).groups, goalId);
      if (keys.length === 0) return "";
      const closed = new Map<string, boolean>();
      const lookups = yield* Effect.forEach(
        keys,
        (key) =>
          tracker.isClosed(key).pipe(
            Effect.map((isClosed) => {
              if (isClosed !== null) closed.set(key, isClosed);
            }),
          ),
        { concurrency: 4, discard: true },
      ).pipe(Effect.forkIn(scope));
      // Stopped in the service's scope, because the caller must not wait for a process to end.
      yield* Fiber.await(lookups).pipe(
        Effect.timeoutOption(TICKET_WAIT),
        Effect.ensuring(Fiber.interrupt(lookups).pipe(Effect.forkIn(scope))),
      );
      return renderTicketReminder(
        keys.filter((key) => closed.get(key) === false),
        keys.filter((key) => !closed.has(key)),
      );
    }),
    missingDocuments: Effect.fn("GroupService.missingDocuments")(function* (groupId: GroupId) {
      const projection = yield* list();
      const group = projection.groups.find(({ id }) => id === groupId);
      if (!group?.documentLinks?.length || group.homeProject.environmentId !== environmentId)
        return [];
      const isMissing = yield* missingProjectFiles(
        projection,
        groupId,
        group.homeProject.projectId,
      );
      const missing = yield* Effect.forEach(
        group.documentLinks,
        Effect.fn("GroupService.missingDocument")(function* ({ id, source }) {
          if (source.kind === "project") return (yield* isMissing(source.path)) ? [id] : [];
          if (source.kind === "artifact" || Option.isNone(externalDocuments)) return [];
          const registered = yield* externalDocuments.value.resolve(source, groupId, id);
          return registered === undefined || (yield* readable(registered.locator.path)) ? [] : [id];
        }),
        { concurrency: 4 },
      );
      return missing.flat();
    }),
    validateGoalAssignment: Effect.fn("GroupService.validateGoalAssignment")((goalId: GroupId) =>
      requireReach(goalId).pipe(
        Effect.andThen(requireOpenGoal(sql, goalId)),
        Effect.mapError(storageError),
      ),
    ),
    openGoals: Effect.fn("GroupService.openGoals")(function* (leadThreadId: ThreadId) {
      const goals = yield* readOpenGoals(sql, { environmentId, threadId: leadThreadId });
      const { group } = yield* outgoing;
      // The user sees every open goal of a lead; only an agent is kept to its profile.
      const beyond = yield* behindWall;
      return goals.flatMap(({ goal, memberships }) =>
        beyond.has(goal.id) ? [] : [{ goal: group(goal), memberships }],
      );
    }, Effect.mapError(storageError)),
    goalCurationContext: Effect.fn("GroupService.goalCurationContext")(function* (
      leadThreadId: ThreadId,
      turn: { readonly userTurn: boolean },
    ) {
      const goals = yield* readGoalInventory(sql, { environmentId, threadId: leadThreadId }).pipe(
        Effect.mapError(storageError),
      );
      const hidden = yield* elsewhereFor(leadThreadId);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      return renderGoalCurationContext(
        goals.filter(({ goal }) => !hidden.has(goal.id)),
        { now, userTurn: turn.userTurn },
      );
    }),
    phaseReportContext: Effect.fn("GroupService.phaseReportContext")(function* (
      threadId: ThreadId,
    ) {
      const hidden = yield* elsewhereFor(threadId);
      const goals = (yield* readHelpedGoals(sql, { environmentId, threadId })).filter(
        ({ id }) => !hidden.has(id),
      );
      const [only] = goals;
      const results =
        only !== undefined && goals.length === 1
          ? yield* readPhaseResults(sql, only.arcId, only.id)
          : [];
      const { unchecked, ...known } = openFindings(results);
      const checks = unchecked.length > 0 && (yield* mayCheck(sql, threadId));
      const goal =
        only !== undefined && goals.length === 1 && (yield* plansOn)
          ? yield* readGoal(sql, only.id)
          : undefined;
      const planned = goal === undefined ? [] : yield* plannedPhases(goal);
      return renderPhaseReportContext(goals, {
        leads: goals.some(({ leads }) => leads),
        ...known,
        ...(checks ? { unchecked } : {}),
        planned,
      });
    }, Effect.mapError(storageError)),
    plannedPhases,
    reviews: Effect.fn("GroupService.reviews")((goalId: GroupId) =>
      requireReach(goalId).pipe(
        Effect.andThen(readGoalReviews(sql, goalId)),
        Effect.map((reviews) => ({ reviews })),
        Effect.mapError(storageError),
      ),
    ),
    takeDueLook: Effect.fn("GroupService.takeDueLook")((goalId: GroupId) =>
      stepLook<{ readonly look?: GoalPendingLook }>(goalId, ({ status, keepChecking }, clock) => {
        if (keepChecking === undefined || status !== "done") return { result: {} };
        const plan = planLook(keepChecking, clock, SecureRandom.uuidV4Unsafe);
        if (plan.kind === "wait") return { result: {} };
        if (plan.kind === "ended") return { entry: { step: "ended", after: null }, result: {} };
        const { next, start, news } = plan;
        return {
          entry: {
            step: start === undefined ? "look-missed" : "look-started",
            after: next,
            ...(news === undefined ? {} : { news: { kind: news, threadId: null } }),
          },
          result: start === undefined ? {} : { look: start },
        };
      }),
    ),
    answerLook: Effect.fn("GroupService.answerLook")((goalId, said) =>
      stepLook<{ readonly kind: "recorded" | "repeat" | "late" }>(
        goalId,
        ({ keepChecking }, { now }) => {
          const answer = recordLookAnswer(
            keepChecking,
            { ...said, at: now },
            SecureRandom.uuidV4Unsafe,
          );
          if (answer.kind !== "recorded") return { result: answer };
          const { kind, next, news } = answer;
          return {
            entry: {
              step: "answered",
              after: next,
              ...(news === undefined
                ? {}
                : { news: { kind: news, threadId: goalLookThreadId(said.lookId) } }),
            },
            result: { kind },
          };
        },
      ),
    ),
    goalStanding: Effect.fn("GroupService.goalStanding")(function* (goal: Group) {
      const results = yield* resultsOf(goal.id);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      return renderGoalStanding(goal, recordedStages(goal, results), now);
    }),
    dispatch: Effect.fn("GroupService.dispatch")(function* (
      request: GroupDispatchInput,
      actor: GroupMembershipActor,
      registeredExternalId?: string,
      recordingRunId?: RunId,
      files?: GoalFiles,
    ) {
      if (refusesProgram(actor, request.commands))
        return yield* new GroupError({ reason: "program-not-allowed" });
      if (
        request.commands.some(
          (command) =>
            command.type === "group.attach-document" &&
            command.source.kind === "external-reference" &&
            command.source.id !== registeredExternalId,
        )
      )
        return yield* new GroupError({ reason: "document-link-scope" });
      yield* refuseAcrossWall(request.commands);
      return yield* commit({ type: "dispatch", request, actor }, recordingRunId, files);
    }),
    importGroups: Effect.fn("GroupService.importGroups")((request: GroupImportInput) =>
      commit({ type: "import", request }),
    ),
    subscribeChanges: (afterSequence, goalPlans = false) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* sink.subscribeGroupChanges;
          const switched = yield* plansSwitched;
          let sent = afterSequence;
          let sentPlans = goalPlans;
          const next = Effect.suspend(() => changesSince(sent, sentPlans)).pipe(
            Effect.tap((item) =>
              Effect.sync(() => {
                sent = item.sequence;
                if (item.kind !== "changes") sentPlans = item.goalPlans === true;
              }),
            ),
          );
          return Stream.concat(
            Stream.fromEffect(next),
            Stream.merge(Stream.fromSubscription(subscription), switched).pipe(
              Stream.mapEffect(() => next),
              // A change can be in the first answer already.
              Stream.filter(
                (item) => item.kind !== "changes" || item.sequence > item.afterSequence,
              ),
            ),
          );
        }),
      ),
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* sink.subscribeGroupChanges;
          const switched = yield* plansSwitched;
          const read = Effect.gen(function* () {
            const { plans, projection } = yield* outgoing;
            return { plans, list: projection(yield* list()) };
          });
          return Stream.concat(
            Stream.fromEffect(read),
            Stream.merge(Stream.fromSubscription(subscription), switched).pipe(
              Stream.mapEffect(() => read),
            ),
          ).pipe(
            Stream.changesWith(
              (left, right) =>
                left.list.sequence === right.list.sequence && left.plans === right.plans,
            ),
            Stream.map(({ list }) => list),
          );
        }),
      ),
  });
  const notFound = () => new GroupError({ reason: "thread-not-found" });
  return makeStoreReads(sql, storageError, notFound).declareStore(store, {
    checksItself: {
      "leaves out hidden groups": ["list", "goal", "history", "search", "ticketReminder"],
      "refuses what names a hidden group": ["dispatch", "reviews", "validateGoalAssignment"],
      "refuses a look at a hidden goal": ["takeDueLook", "answerLook"],
      "is given a goal the caller could read": ["plannedPhases", "goalStanding"],
    },
    absent: { openGoals: [] },
    forServer: [
      "importGroups",
      "ticketStates",
      "missingDocuments",
      "subscribe",
      "subscribeChanges",
    ],
    ofNobody: ["scopeThread", "withGroupMutationLock"],
  });
});

export const layer = Layer.effect(GroupService, make).pipe(
  Layer.provide(Layer.merge(Digest.layerWebCrypto, SecureRandom.layerWebCrypto)),
);
