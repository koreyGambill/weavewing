import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  EnvironmentId,
  GoalCheckId,
  GoalDecisionId,
  GroupId,
  GroupError,
  GroupMembershipId,
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type Group,
  type GroupCommand,
  type GroupDispatchInput,
  type GroupAttachExternalDocumentInput,
  type GoalPhase,
  type GoalPhases,
  type GoalPhasesInput,
  type GroupHistoryInput,
  type GroupHistoryPage,
  type GroupMembership,
  type GroupProjection,
  type GroupTrackerLink,
  GroupTrackerLinkId,
  type ThreadQuestion,
  type ThreadWorkspace,
  type WaitingItemSummary,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { recordServerClock } from "@weave/client-runtime/clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "../../AppRoot";
import "../ChatView";
import "../../index.css";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSession } from "../../state/session";
import { threadFamilies } from "../../state/threads";
import { getRouter } from "../../router";
import { randomUUID } from "../../lib/utils";
import {
  answerRpc,
  emitThreadShell,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  setFakeServerSettings,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { useSideToolPreferences } from "../SideToolFrame";
import { useRightPanelStore } from "../../rightPanelStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { goalContextRecord } from "@weave/shared/composerContextReferences";
import { useWaitingToolStore } from "../questions/waitingToolState";
import { openInitiative } from "./openInitiative";

vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("../../rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: (_id, method) => {
    if (method !== WS_METHODS.serverReportClientActivity) sentRequests.push(method);
  },
}));
/** The requests the app has sent to the host, by method, but not the activity report of every 25 s. */
const sentRequests: string[] = [];

// Each arc in the list works out which goals it lists, once per time it is drawn anew.
const drawnArcs: string[] = [];
vi.mock(import("./arcView.logic"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    listedGoals: (view, options) => {
      drawnArcs.push(view.section.initiative.name);
      return actual.listedGoals(view, options);
    },
  };
});

const timestamp = "2020-01-01T00:00:00.000Z";
// After the fake threads' last activity, so a goal confirmed then is not stale.
const confirmedAt = "2026-03-18T00:00:00.000Z";
const completedNote = "The new navigation is ready.\n\n  Start from the sidebar.";
const laterNote = "Follow-up note added later.";

const setup = Effect.fnUntraced(function* (
  options: {
    scopes?: readonly AuthEnvironmentScope[];
    enabled?: boolean;
    defer?: boolean;
    /** Adds a related initiative sharing the helper and a member thread no shell holds. */
    wider?: boolean;
    catalogue?: boolean;
    /** Marks Other goal confirmed by the helper thread after its last activity. */
    confirmed?: boolean;
    /** Links one ticket to the initiative and one to First goal. */
    tickets?: boolean;
    /** Records First goal as active. */
    active?: boolean;
    completed?: boolean;
    repeated?: boolean | "sparse";
    phases?: readonly GoalPhase[];
    /** The number of a report on First goal that the arc tells of. */
    news?: number;
    evidence?: boolean;
    unchangedNote?: boolean;
    /** Adds a second initiative the lead thread leads, with one goal. */
    secondLead?: boolean;
    /** Leaves the initiative without goals. */
    bare?: boolean;
    empty?: boolean;
    firstName?: string;
    helping?: boolean;
    /**
     * Links the helper to First goal (recorded active) with a question and a task waiting, gives
     * the lead its own question, and marks Other goal needs you with nothing linked waiting.
     */
    requests?: boolean;
    /** Tags two more of the helper's questions with First goal. */
    crowded?: boolean;
    /** Gives First goal a done subgoal, Sub A, and an open one, Sub B. */
    nested?: boolean;
    /** Finishes First goal and nests five subgoals under it, finished except the deepest. */
    deep?: boolean;
    /**
     * Links one helper thread per entry to that goal, its shell in that run status, its current run
     * started at `startedAt` epoch ms when given.
     */
    assigned?: ReadonlyArray<{
      goal: "first" | "other";
      status: "running" | "failed" | "completed";
      startedAt?: number;
    }>;
    /** Saves this lead note on Other goal. */
    otherNotes?: string;
    /** A plan stored on the first goal. */
    plan?: Group["plan"];
    /** Gives the lead an open flag tagged with the initiative itself. */
    initiativeFlag?: boolean | "capped";
    /**
     * Makes the latest history entry a decision on First goal that the lead recorded in its
     * first turn, citing Q3 and the helper's first message as its source.
     */
    decisionSource?: boolean;
    /**
     * Links the lead's working subagent to First goal, whose own subagent waits for approval, and
     * marks one of First goal's checks as in progress.
     */
    approval?: boolean;
    /** Gives First goal two failed checks. */
    failing?: boolean;
    /** Leaves First goal one decision, which was withdrawn. */
    withdrawn?: boolean;
  } = {},
) {
  const previous = getClientSettings();
  const settingsKey = "weave:client-settings:v1";
  const savedSettings = localStorage.getItem(settingsKey);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    initiativesEnabled: options.enabled ?? true,
    onboardingCompletedAt: timestamp,
  });
  const initiativeId = GroupId.make(randomUUID());
  const firstId = GroupId.make(randomUUID());
  const otherId = GroupId.make(randomUUID());
  const tagged = (ref: string, title: string, tag?: GroupId): WaitingItemSummary => ({
    kind: "question",
    ref,
    key: `key-${ref}`,
    title,
    state: "open",
    since: timestamp,
    ...(tag ? { targetGroupId: tag } : {}),
  });
  const waitingOn = (...items: WaitingItemSummary[]) => ({
    shell: {
      waiting: items,
      waitingCounts: {
        question: items.filter((item) => item.kind === "question").length,
        task: items.filter((item) => item.kind === "task").length,
      },
    },
  });
  const lead = {
    ...threadWithHistory("lead", 1),
    title: "Lead thread",
    ...(options.requests ? waitingOn(tagged("Q7", "Which release train?", initiativeId)) : {}),
    ...(options.initiativeFlag
      ? {
          shell: {
            waitingFlags:
              options.initiativeFlag === "capped"
                ? Array.from({ length: 30 }, (_, i) => ({
                    ref: `F${i + 2}` as const,
                    reason: "Other result",
                    state: "open" as const,
                    since: timestamp,
                  }))
                : [
                    {
                      ref: "F1",
                      reason: "Ready to announce the release",
                      state: "open" as const,
                      since: timestamp,
                      targetGroupId: initiativeId,
                    },
                  ],
          },
        }
      : {}),
  };
  const helper = {
    ...threadWithHistory("helper", 1),
    title: "Helper thread",
    ...(options.helping ? { subagentOf: lead.id } : {}),
    ...(options.requests
      ? waitingOn(
          tagged("Q1", "Which callback host?", firstId),
          ...(options.crowded
            ? [
                tagged("Q3", "Which sign-in page?", firstId),
                tagged("Q4", "Which release?", firstId),
              ]
            : []),
          tagged("Q2", "An untagged question"),
          {
            kind: "task",
            ref: "T1",
            key: "key-T1",
            title: "Revoke the old token",
            state: "open",
            since: timestamp,
          },
        )
      : {}),
  };
  const requestId = RuntimeRequestId.make("deploy-request");
  const coordinator = {
    ...threadWithHistory("coordinator", 1),
    title: "Coordinator",
    subagentOf: lead.id,
    shell: { status: "running" as const },
  };
  const deployer: FakeThread = {
    ...threadWithHistory("deployer", 1),
    title: "Deployer",
    subagentOf: coordinator.id,
    shell: {
      pendingRuntimeRequest: {
        id: requestId,
        kind: "command",
        createdAt: DateTime.makeUnsafe(timestamp),
      },
    },
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make("deployer-node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "not_resumable", reason: "Its run ended" },
        createdAt: DateTime.makeUnsafe(timestamp),
        resolvedAt: null,
      },
    ],
  };
  const asking = options.approval ? [coordinator, deployer] : [];
  const workers = (options.assigned ?? []).map(({ status, startedAt }, index) => ({
    ...threadWithHistory(`worker-${index}`, 1),
    title: `Worker ${index}`,
    shell: {
      status,
      ...(startedAt === undefined
        ? {}
        : { activityRunStartedAt: DateTime.makeUnsafe(new Date(startedAt)) }),
    },
  }));
  const group = (id: GroupId, name: string): Group => ({
    id,
    name,
    parentId: initiativeId,
    kind: "goal",
    order: 0,
    homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const initial: { sequence: number; groups: Group[]; memberships: GroupMembership[] } = {
    sequence: 1,
    groups: [
      {
        ...group(initiativeId, "Improve navigation"),
        kind: "initiative",
        parentId: null,
        status: "active",
        leadThread: { environmentId: ENVIRONMENT_ID, threadId: lead.id },
      },
      {
        ...group(firstId, options.firstName ?? "First goal"),
        notes: "The first draft is ready.",
        notesEditedAt: timestamp,
        ...(options.plan ? { plan: options.plan } : {}),
        ...(options.active || options.requests ? { status: "active" as const } : {}),
      },
      {
        ...group(otherId, "Other goal"),
        order: 1,
        ...(options.otherNotes ? { notes: options.otherNotes, notesEditedAt: timestamp } : {}),
        ...(options.requests ? { status: "needs_you" as const, statusChangedAt: timestamp } : {}),
        ...(options.confirmed
          ? {
              confirmed: {
                at: confirmedAt,
                by: { kind: "thread" as const, environmentId: ENVIRONMENT_ID, threadId: helper.id },
              },
            }
          : {}),
      },
    ],
    memberships: [lead.id, helper.id, ...(options.wider ? [ThreadId.make("gone")] : [])].map(
      (threadId, order) => ({
        id: GroupMembershipId.make(randomUUID()),
        groupId: initiativeId,
        order,
        thread: { environmentId: ENVIRONMENT_ID, threadId },
        relation: "member" as const,
        addedBy: { kind: "user" as const },
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    ),
  };
  if (options.requests || options.helping)
    initial.memberships.push({
      ...initial.memberships[1]!,
      id: GroupMembershipId.make(randomUUID()),
      groupId: firstId,
    });
  for (const [index, { goal }] of (options.assigned ?? []).entries())
    initial.memberships.push({
      ...initial.memberships[1]!,
      id: GroupMembershipId.make(randomUUID()),
      groupId: goal === "first" ? firstId : otherId,
      thread: { environmentId: ENVIRONMENT_ID, threadId: workers[index]!.id },
      order: index,
      ...(index === 0
        ? { addedBy: { kind: "thread" as const, environmentId: ENVIRONMENT_ID, threadId: lead.id } }
        : {}),
    });
  if (options.approval) {
    initial.memberships.push({
      ...initial.memberships[1]!,
      id: GroupMembershipId.make(randomUUID()),
      groupId: firstId,
      thread: { environmentId: ENVIRONMENT_ID, threadId: coordinator.id },
    });
    initial.groups[2] = {
      ...initial.groups[2]!,
      checks: [
        {
          id: GoalCheckId.make(randomUUID()),
          title: "Checked on a phone",
          kind: "verification",
          status: "running",
          version: 1,
          recordedBy: { kind: "user" },
          recordedAt: timestamp,
          withdrawn: false,
        },
      ],
    };
  }
  if (options.failing)
    initial.groups[1] = {
      ...initial.groups[1]!,
      checks: ["Opens on a phone", "Keeps the scroll place"].map((title) => ({
        id: GoalCheckId.make(randomUUID()),
        title,
        kind: "verification",
        status: "failed",
        version: 1,
        recordedBy: { kind: "user" },
        recordedAt: timestamp,
        withdrawn: false,
      })),
    };
  if (options.withdrawn)
    initial.groups[1] = {
      ...initial.groups[1]!,
      decisions: [
        {
          id: GoalDecisionId.make(randomUUID()),
          version: 2,
          kind: "product",
          choice: "Ship on Friday",
          rationale: "The release train leaves then.",
          decidedBy: "user",
          recordedBy: { kind: "user" },
          recordedAt: timestamp,
          withdrawn: true,
        },
      ],
    };
  if (options.wider) {
    const relatedId = GroupId.make(randomUUID());
    initial.groups.push({
      ...group(relatedId, "Related work"),
      kind: "initiative",
      parentId: null,
      status: "active",
    });
    initial.memberships.push({
      ...initial.memberships[1]!,
      id: GroupMembershipId.make(randomUUID()),
      groupId: relatedId,
    });
  }
  if (options.catalogue) {
    const otherInitiative = GroupId.make(randomUUID());
    const finishedInitiative = GroupId.make(randomUUID());
    initial.groups.push(
      { ...group(otherInitiative, "Write release notes"), kind: "initiative", parentId: null },
      {
        ...group(finishedInitiative, "Plan the release"),
        kind: "initiative",
        parentId: null,
        status: "done",
      },
      {
        ...group(GroupId.make(randomUUID()), "Review the draft"),
        parentId: otherInitiative,
        updatedAt: "2020-01-03T00:00:00.000Z",
      },
      {
        ...group(GroupId.make(randomUUID()), "Choose a date"),
        parentId: finishedInitiative,
        status: "done",
        updatedAt: "2020-01-02T00:00:00.000Z",
      },
      {
        ...group(GroupId.make(randomUUID()), "Book a room"),
        parentId: finishedInitiative,
        status: "dropped",
      },
    );
    initial.memberships.push({
      ...initial.memberships.at(-1)!,
      id: GroupMembershipId.make(randomUUID()),
      groupId: otherInitiative,
    });
  }
  if (options.secondLead) {
    const secondId = GroupId.make(randomUUID());
    initial.groups.push(
      {
        ...group(secondId, "Related work"),
        kind: "initiative",
        parentId: null,
        order: 1,
        status: "active",
        leadThread: { environmentId: ENVIRONMENT_ID, threadId: lead.id },
      },
      { ...group(GroupId.make(randomUUID()), "Third goal"), parentId: secondId },
    );
  }
  const subgoalIds: GroupId[] = [];
  const subgoal = (name: string, parentId: GroupId, order: number, status: Group["status"]) => {
    const id = GroupId.make(randomUUID());
    subgoalIds.push(id);
    initial.groups.push({ ...group(id, name), parentId, order, status });
    return id;
  };
  if (options.nested) {
    subgoal("Sub A", firstId, 0, "done");
    subgoal("Sub B", firstId, 1, null);
  }
  if (options.deep) {
    initial.groups[1] = { ...initial.groups[1]!, status: "done" };
    let parent = firstId;
    for (let level = 1; level <= 5; level++)
      parent = subgoal(
        level === 5 ? "Deepest open subgoal with a long name" : `Level ${level}`,
        parent,
        0,
        level === 5 ? null : "done",
      );
  }
  if (options.bare) initial.groups = initial.groups.filter((record) => record.kind !== "goal");
  if (options.empty) {
    initial.groups = [];
    initial.memberships = [];
  }
  if (options.tickets) {
    const ticket = (key: string): GroupTrackerLink => ({
      id: GroupTrackerLinkId.make(randomUUID()),
      tracker: "bitwing",
      target: "ticket",
      key,
      url: `https://tracker.example/${key}`,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    initial.groups[0] = { ...initial.groups[0]!, trackerLinks: [ticket("BW-1")] };
    initial.groups[1] = { ...initial.groups[1]!, trackerLinks: [ticket("BW-2")] };
  }
  const beforeCompletion = initial.groups[1]!;
  const completed = {
    ...beforeCompletion,
    status: "done" as const,
    statusChangedAt: confirmedAt,
    notes: completedNote,
  };
  if (options.completed)
    initial.groups[1] = options.unchangedNote ? completed : { ...completed, notes: laterNote };
  const live = yield* SubscriptionRef.make<GroupProjection | null>(options.defer ? null : initial);
  const subscribe = vi.fn(() =>
    Stream.filter(SubscriptionRef.changes(live), (value) => value !== null),
  );
  const commands: GroupCommand[] = [];
  const evidenceIds: string[] = [];
  const reports: GroupHistoryPage["entries"][number][] = [];
  let rejectEvidence = options.evidence;
  const refusal = { next: false };

  let statusChanges = 0;
  const sequenceBump = () => ++statusChanges * 1000;
  const environment = installFakeEnvironment(
    [lead, helper, ...workers, ...asking],
    options.scopes ? { scopes: options.scopes } : {},
  );
  const subscription = answerRpc(WS_METHODS.groupsSubscribe, subscribe);
  const dispatchGroup = (input: GroupDispatchInput) =>
    Effect.gen(function* () {
      const { commandId, commands: batch } = input;
      const previous = (yield* SubscriptionRef.get(live)) ?? initial;
      let groups = [...previous.groups];
      let memberships = [...previous.memberships];
      commands.push(...batch);
      if (refusal.next) {
        refusal.next = false;
        return yield* new GroupError({ reason: "invalid-status-reason" });
      }
      for (const command of batch) {
        if (command.type === "group.add-evidence") {
          evidenceIds.push(commandId);
          if (rejectEvidence) {
            rejectEvidence = false;
            return yield* new GroupError({ reason: "evidence-conflict" });
          }
          const index = reports.findIndex(
            (entry) => entry.sequence === command.report.correctsSequence,
          );
          if (index >= 0)
            reports[index] = { ...reports[index]!, correctedBySequence: 10 + reports.length };
          reports.unshift({
            sequence: 10 + reports.length,
            occurredAt: confirmedAt,
            actor: { kind: "user" },
            changes: [],
            evidence: {
              goalId: command.groupId,
              completionSequence: command.completionSequence!,
              report: command.report,
            },
          });
          return { sequence: reports[0]!.sequence };
        }

        if (command.type === "group.create")
          groups.push({
            ...group(command.groupId, command.name),
            parentId: command.parentId ?? initiativeId,
          });
        if (command.type === "membership.add")
          memberships.push({
            ...initial.memberships[0]!,
            id: GroupMembershipId.make(randomUUID()),
            groupId: command.groupId,
            thread: { environmentId: ENVIRONMENT_ID, threadId: command.threadId },
            relation: command.relation ?? "member",
          });
        if (command.type === "membership.remove")
          memberships = memberships.filter(
            (link) => link.groupId !== command.groupId || link.thread.threadId !== command.threadId,
          );
        const unchanged = new Set(groups);
        groups = groups.map((record) => {
          if (record.id !== command.groupId) return record;
          switch (command.type) {
            case "group.rename":
              return { ...record, name: command.name };
            case "group.set-notes":
              return { ...record, notes: command.notes, notesEditedAt: timestamp };
            case "group.set-status": {
              const { statusReason: _previous, ...rest } = record;
              return {
                ...rest,
                status: command.status,
                statusChangedAt: new Date(Date.parse(timestamp) + sequenceBump()).toISOString(),
                ...(command.reason === undefined ? {} : { statusReason: command.reason }),
              };
            }
            case "group.confirm":
              return {
                ...record,
                confirmed: { at: confirmedAt, by: { kind: "user" as const } },
              };
            case "group.attach-document":
              return {
                ...record,
                documentLinks: [
                  ...(record.documentLinks ?? []),
                  {
                    id: command.linkId,
                    source: command.source,
                    revision: 1,
                    choice: command.choice,
                    userChoice: command.choice,
                  },
                ],
              };
            case "group.set-document-loading":
              return {
                ...record,
                documentLinks: (record.documentLinks ?? []).map((link) =>
                  link.id === command.linkId
                    ? {
                        ...link,
                        revision: link.revision + 1,
                        userChoice: command.choice,
                        userPinned: command.userPinned ?? link.userPinned ?? false,
                      }
                    : link,
                ),
              };
            case "group.detach-document":
              return {
                ...record,
                documentLinks: (record.documentLinks ?? []).filter(
                  (link) => link.id !== command.linkId,
                ),
              };
            case "group.add-tracker-link":
              return {
                ...record,
                trackerLinks: [
                  ...record.trackerLinks,
                  { ...command.link, createdAt: timestamp, updatedAt: timestamp },
                ],
              };
            case "group.remove-tracker-link":
              return {
                ...record,
                trackerLinks: record.trackerLinks.filter((link) => link.id !== command.linkId),
              };

            case "group.set-lead":
              return {
                ...record,
                leadThread: command.threadId
                  ? { environmentId: ENVIRONMENT_ID, threadId: command.threadId }
                  : null,
              };
            default:
              return record;
          }
        });
        // As the server does, so that a reader can tell which group changed.
        const updatedAt = DateTime.formatIso(
          DateTime.makeUnsafe(Date.parse(timestamp) + sequenceBump()),
        );
        groups = groups.map((record) =>
          unchanged.has(record) ? record : { ...record, updatedAt },
        );
      }
      const sequence = previous.sequence + 1;
      yield* SubscriptionRef.set(live, { sequence, groups, memberships });
      return { sequence };
    });
  const dispatch = answerRpc(WS_METHODS.groupsDispatch, dispatchGroup);
  const original = { ...completed, notes: "Original report", statusChangedAt: timestamp };
  const repeatedEntries: GroupHistoryPage["entries"] = [
    {
      sequence: 4,
      occurredAt: confirmedAt,
      actor: { kind: "user" },
      changes: [{ entity: "group", before: beforeCompletion, after: completed }],
    },
    {
      sequence: 3,
      occurredAt: timestamp,
      actor: { kind: "user" },
      changes: [{ entity: "group", before: original, after: beforeCompletion }],
    },
    {
      sequence: 2,
      occurredAt: timestamp,
      actor: { kind: "user" },
      changes: [{ entity: "group", before: beforeCompletion, after: original }],
    },
  ];
  function repeatedPage(beforeSequence?: number): GroupHistoryPage {
    const entries = repeatedEntries.filter(
      (event) => beforeSequence === undefined || event.sequence < beforeSequence,
    );
    if (options.repeated !== "sparse") return { entries, nextBeforeSequence: null };
    return {
      entries: entries.slice(0, 1),
      nextBeforeSequence: entries.length > 1 ? entries[0]!.sequence : null,
    };
  }
  const loadHistory = vi.fn((input: GroupHistoryInput) => {
    const { beforeSequence, evidenceFor, reportsSince } = input;
    if (options.news !== undefined && reportsSince)
      return Effect.succeed<GroupHistoryPage>({
        reportsSince,
        entries: [
          {
            sequence: options.news,
            occurredAt: timestamp,
            actor: { kind: "system" },
            changes: [],
            evidence: {
              goalId: firstId,
              report: { kind: "implementation", summary: "The old news." },
            },
          },
        ],
        nextBeforeSequence: null,
      });
    if (options.evidence && evidenceFor) {
      return Effect.succeed<GroupHistoryPage>({
        evidenceFor,
        entries: reports.filter(
          (entry) =>
            entry.evidence?.completionSequence === evidenceFor.completionSequence &&
            entry.evidence.goalId === evidenceFor.goalId,
        ),
        nextBeforeSequence: null,
      });
    }
    if (options.decisionSource) {
      const recordedBy = {
        kind: "thread" as const,
        environmentId: ENVIRONMENT_ID,
        threadId: lead.id,
      };
      const decided = {
        ...initial.groups[1]!,
        decisions: [
          {
            id: GoalDecisionId.make("0d6f1a52-3c4b-4e8f-9a7d-5b2c1e0f9a83"),
            version: 1,
            kind: "product" as const,
            choice: "Keep the sidebar compact",
            rationale: "It leaves room for the chat.",
            decidedBy: "user" as const,
            source: {
              environmentId: ENVIRONMENT_ID,
              threadId: helper.id,
              messageId: MessageId.make("helper-user-0"),
              questionRef: "Q3",
            },
            recordedBy,
            recordedAt: timestamp,
            withdrawn: false,
          },
        ],
      };
      return Effect.succeed<GroupHistoryPage>({
        entries: [
          {
            sequence: 2,
            occurredAt: timestamp,
            actor: recordedBy,
            recordingTurn: {
              runId: RunId.make("lead-run-0"),
              userMessageId: MessageId.make("lead-user-0"),
            },
            changes: [{ entity: "group", before: initial.groups[1]!, after: decided }],
          },
        ],
        nextBeforeSequence: null,
      });
    }
    return Effect.succeed<GroupHistoryPage>(
      options.repeated
        ? repeatedPage(beforeSequence)
        : options.completed
          ? {
              entries: [
                beforeSequence
                  ? {
                      sequence: 1,
                      occurredAt: confirmedAt,
                      actor: { kind: "thread", environmentId: ENVIRONMENT_ID, threadId: helper.id },
                      changes: [{ entity: "group", before: beforeCompletion, after: completed }],
                    }
                  : {
                      sequence: 2,
                      occurredAt: "2026-03-19T00:00:00.000Z",
                      actor: { kind: "user" },
                      changes: [{ entity: "group", before: completed, after: initial.groups[1]! }],
                    },
              ],
              nextBeforeSequence: beforeSequence ? null : 2,
            }
          : {
              entries: [
                {
                  sequence: beforeSequence ? 1 : 2,
                  occurredAt: timestamp,
                  actor: beforeSequence
                    ? { kind: "system" }
                    : { kind: "thread", environmentId: ENVIRONMENT_ID, threadId: helper.id },
                  changes: [
                    { entity: "group", before: null, after: initial.groups[1]! },
                    ...(options.catalogue
                      ? [{ entity: "group" as const, before: null, after: initial.groups[2]! }]
                      : []),
                  ],
                },
              ],
              nextBeforeSequence: beforeSequence ? null : 2,
            },
    );
  });
  const history = answerRpc(WS_METHODS.groupsHistory, loadHistory);
  const loadPhases = vi.fn(({ limit = 20 }: GoalPhasesInput) => {
    const all = options.phases ?? [];
    return Effect.succeed<GoalPhases>({
      phases: all.slice(0, limit),
      earlier: Math.max(0, all.length - limit),
      more: false,
    });
  });
  const phases = answerRpc(WS_METHODS.groupsGoalPhases, loadPhases);
  const doneTickets = new Set<string>();
  const ticketStates = vi.fn(() =>
    Effect.map(SubscriptionRef.get(live), (projection) =>
      (projection ?? initial).groups
        .filter(({ id, parentId }) => id === initiativeId || parentId === initiativeId)
        .flatMap(({ trackerLinks }) => trackerLinks)
        .filter(({ target }) => target === "ticket")
        .map(({ id, key }) => ({ linkId: id, done: doneTickets.has(key) })),
    ),
  );
  const tickets = answerRpc(WS_METHODS.groupsTicketStates, ticketStates);
  return {
    initiativeId,
    firstId,
    otherId,
    subgoalIds,
    groups: initial.groups,
    /** Set, the host refuses the next change. */
    refusal,
    doneTickets,
    ticketStates,
    /** Tells of a report on First goal, which changes nothing else about it. */
    report: SubscriptionRef.update(live, (value) =>
      value
        ? {
            ...value,
            sequence: value.sequence + 1,
            groups: value.groups.map((group) =>
              group.id === firstId
                ? { ...group, reportedSequence: 99, reportedAt: timestamp }
                : group,
            ),
          }
        : value,
    ),
    bump: SubscriptionRef.update(live, (value) =>
      value ? { ...value, sequence: value.sequence + 1 } : value,
    ),
    lead,
    helper,
    workers,
    commands,
    dispatchGroup,
    evidenceIds,
    loadHistory,
    loadPhases,
    subscribe,
    pageUrl: `/initiatives/${initiativeId}?initiativeEnvironment=${ENVIRONMENT_ID}`,
    goalUrl: (goalId: GroupId) =>
      `/initiatives/${initiativeId}?initiativeEnvironment=${ENVIRONMENT_ID}&goal=${goalId}`,
    publish: SubscriptionRef.set(live, initial),
    /** Switches Planned phases as its host does: the setting, and a new list that says so. */
    switchPlans: (on: boolean) =>
      Effect.andThen(
        SubscriptionRef.update(live, (list) => {
          if (list === null) return list;
          const { goalPlans: _goalPlans, ...rest } = list;
          return on ? { ...rest, goalPlans: true as const } : rest;
        }),
        Effect.sync(() => setFakeServerSettings({ goalPlansEnabled: on })),
      ),
    [Symbol.dispose]() {
      tickets[Symbol.dispose]();
      localStorage.removeItem(`weave:initiative-close-dismissed:${ENVIRONMENT_ID}:${initiativeId}`);
      localStorage.removeItem(`weave:subgoal-offer-dismissed:${ENVIRONMENT_ID}:${firstId}`);
      history[Symbol.dispose]();
      phases[Symbol.dispose]();
      dispatch[Symbol.dispose]();
      subscription[Symbol.dispose]();
      environment[Symbol.dispose]();
      if (savedSettings === null) localStorage.removeItem(settingsKey);
      else localStorage.setItem(settingsKey, savedSettings);
      __setClientSettingsForTests(previous);
    },
  };
});

async function openApp(url: string) {
  await page.viewport(1400, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useToolSidebarStore.persist.clearStorage();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  useRightPanelStore.persist.clearStorage();
  const router = getRouter(createMemoryHistory({ initialEntries: [url] }));
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false });
  await act(() => appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID)));
  return Object.assign(screen, { appRouter: router });
}

/** Records the host's clock as `skewMs` ahead of this one at `clientMs`, until disposed. */
function skewHostClock(clientMs: number, skewMs: number) {
  recordServerClock(ENVIRONMENT_ID, {
    serverTimeMs: clientMs + skewMs,
    requestedAtMs: clientMs,
    receivedAtMs: clientMs,
  });
  return {
    [Symbol.dispose]: () =>
      recordServerClock(ENVIRONMENT_ID, {
        serverTimeMs: undefined,
        requestedAtMs: clientMs,
        receivedAtMs: clientMs,
      }),
  };
}

const arcPage = () => page.getByRole("region", { name: "Arc", exact: true });
/** A line of the arc page's list. */
const arcRow = (name: string) =>
  arcPage().getByRole("treeitem", { name: new RegExp(`^${name}\\b`) });
const arcHeading = (name: string) => arcPage().getByRole("heading", { name, exact: true });
/** The list's lines as they read, in order, without ages. */
const arcLines = () =>
  arcPage()
    .getByRole("treeitem")
    .elements()
    .map((row) =>
      (row as HTMLElement).innerText.replaceAll(/\s*\n\s*/g, " | ").replace(/ \| \d+d ago$/, ""),
    );

/** Turns the side panel, which shows one side of the arc page at a time, to the arc's summary. */
async function openArcSummary(name = "Improve navigation") {
  await arcRow(`About ${name}`).click();
  await expect.element(arcHeading(name)).toBeVisible();
}

/** Opens one tab of an opened goal. */
async function openTab(
  goal: string,
  tab: "Phases" | "Decisions" | "Evidence" | "Threads" | "Documents",
  within: Pick<typeof page, "getByRole"> = page,
) {
  await within
    .getByRole("tablist", { name: `About ${goal}`, exact: true })
    .getByRole("tab", { name: new RegExp(`^${tab}`) })
    .click();
}

/** Opens one section of an arc's More. */
async function openMore(
  arc: string,
  section: string,
  within: Pick<typeof page, "getByRole"> = page,
) {
  const name = `More about ${arc}`;
  const more = within.getByRole("button", { name, exact: true });
  await expect.element(more).toBeVisible();
  if (more.element().getAttribute("aria-expanded") !== "true") await more.click();
  await within
    .getByRole("region", { name, exact: true })
    .getByRole("button", { name: new RegExp(`^${section}`) })
    .click();
}

/** Confirms the question that closing an arc with work left in it asks. */
async function confirmClose(question: string | RegExp) {
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByText(question)).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm" }).click();
}

async function goalAction(name: string, action: string) {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

it.effect("explains missing read access without opening the projection stream", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationReadScope),
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await expect.element(page.getByText("You need read access to view this arc.")).toBeVisible();
      expect(fixture.subscribe).not.toHaveBeenCalled();
    });
  }),
);

/** The Goals button in the row above the composer, which opens the goals area. */
function goalsButton() {
  return page.getByRole("button", { name: /^Goals: / });
}

function goalLine(name: string) {
  return page
    .getByRole("region", { name: "Arc goals" })
    .getByRole("button", { name: new RegExp(`^${name}\\b`) });
}

/** The whole one-line row around a goal's chevron: name, summary, progress and badges. */
async function goalRow(name: string) {
  const line = goalLine(name);
  await expect.element(line).toBeVisible();
  return page.elementLocator(line.element().parentElement!);
}

const openStrip = (fixture: { readonly lead: { readonly id: string }; readonly firstId: string }) =>
  openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`);

it.effect("shares one stream and sends a goal's closure and reopening through the client", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using app = await openStrip(fixture);
      const strip = page.getByRole("region", { name: "Arc goals" });
      await expect.element(goalLine("First goal")).toHaveAttribute("aria-expanded", "true");
      await expect.element(strip.getByText("The first draft is ready.")).toBeVisible();
      expect(fixture.subscribe).toHaveBeenCalledTimes(1);
      await page.getByRole("button", { name: "Actions for First goal" }).click();
      const actions = page.getByRole("group", { name: "First goal" });
      await actions.getByRole("menuitem", { name: "Mark done", exact: true }).click();
      await expect.element(goalLine("First goal")).not.toBeInTheDocument();
      await expect.element(strip.getByText("1 open goal", { exact: true })).toBeVisible();
      const finished = strip.getByRole("button", { name: "1 finished goal" });
      await expect.element(finished).toHaveAttribute("aria-pressed", "false");
      await finished.click();
      await expect
        .element((await goalRow("First goal")).getByRole("img", { name: "Done" }))
        .toBeVisible();
      await goalAction("First goal", "Reopen");
      await expect.element(strip.getByText("2 open goals", { exact: true })).toBeVisible();
      await expect.element(finished).not.toBeInTheDocument();
      expect(fixture.commands.map(({ type }) => type)).toEqual([
        "group.set-status",
        "group.set-status",
      ]);
      expect(app.appRouter.state.location.search).toMatchObject({ focusGoal: fixture.firstId });
      await expect.element(goalsButton()).toHaveAccessibleName("Goals: 2 goals");
      await goalAction("First goal", "Drop");
      await expect.element(goalsButton()).toHaveAccessibleName("Goals: 1 goal");
    });
  }),
);

it.effect("sends a new goal and its new name through the client", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using app = await openStrip(fixture);
      const strip = page.getByRole("region", { name: "Arc goals" });
      await strip.getByRole("button", { name: "Add goal to Improve navigation" }).click();
      let dialog = page.getByRole("dialog", { name: "Add goal" });
      await dialog.getByLabelText("Name").fill("New goal");
      await dialog.getByLabelText("What it is for").fill("Orders should export.");
      await dialog.getByLabelText("Status now").fill("New summary");
      await dialog.getByRole("button", { name: "Add goal" }).click();
      await goalLine("New goal").click();
      await goalAction("New goal", "Edit");
      dialog = page.getByRole("dialog", { name: "Edit goal" });
      await expect.element(dialog.getByLabelText("Name")).toHaveAttribute("maxlength", "512");
      await dialog.getByLabelText("Name").fill("Renamed goal");
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect.element(goalLine("Renamed goal")).toBeVisible();
      expect(fixture.commands.map(({ type }) => type)).toEqual([
        "group.create",
        "group.set-purpose",
        "group.set-notes",
        "group.rename",
      ]);
      expect(app.appRouter.state.location.search).toMatchObject({ focusGoal: fixture.firstId });
    });
  }),
);

it.effect("links a thread to a goal and unlinks it through the client", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using app = await openStrip(fixture);
      const strip = page.getByRole("region", { name: "Arc goals" });
      await goalLine("Other goal").click();
      await goalAction("Other goal", "Link thread");
      const dialog = page.getByRole("dialog", { name: "Link a thread" });
      await dialog.getByRole("combobox", { name: "Thread", exact: true }).click();
      await page.getByRole("option", { name: "Helper thread", exact: true }).click();
      await dialog.getByRole("button", { name: "Link thread" }).click();
      await openTab("Other goal", "Threads", strip);
      const linked = strip.getByRole("region", { name: "Goal threads" });
      await expect
        .element(linked.getByRole("link", { name: "Helper thread", exact: true }))
        .toBeVisible();
      await goalAction("Other goal", "Link thread");
      await expect.element(dialog.getByRole("button", { name: "Link thread" })).toBeDisabled();
      await expect
        .element(dialog.getByRole("combobox", { name: "Relationship" }))
        .toHaveTextContent("Helping");
      await userEvent.keyboard("{Escape}");
      await strip.getByRole("button", { name: "Unlink Helper thread" }).click();
      await expect
        .element(linked.getByRole("link", { name: "Helper thread", exact: true }))
        .not.toBeInTheDocument();
      expect(fixture.commands.map(({ type }) => type)).toEqual([
        "membership.add",
        "membership.remove",
      ]);
      expect(app.appRouter.state.location.search).toMatchObject({ focusGoal: fixture.firstId });
    });
  }),
);

it.effect("opens a revealed goal without taking focus, and keeps it closed once dismissed", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using app = await openApp(
        `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}&source=workmap`,
      );
      const strip = page.getByRole("region", { name: "Arc goals" });
      await expect.element(goalLine("First goal")).toHaveAttribute("aria-expanded", "true");
      expect(strip.element().contains(document.activeElement)).toBe(false);

      await strip.getByRole("button", { name: "Close Goals" }).click();
      await expect.element(strip).not.toBeInTheDocument();
      await vi.waitFor(() =>
        expect(app.appRouter.state.location.search).not.toHaveProperty("focusGoal"),
      );
      expect(app.appRouter.state.location.search).toMatchObject({ source: "workmap" });
      // Leaving and coming back mounts the row again from the URL.
      await act(() =>
        app.appRouter.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: ENVIRONMENT_ID, threadId: fixture.helper.id },
        }),
      );
      await act(() => app.appRouter.history.back());
      await expect.element(goalsButton()).toHaveAttribute("aria-expanded", "false");
      await expect.element(strip).not.toBeInTheDocument();
    });
  }),
);

it.effect("lists each led initiative's goals one line each and opens a goal's notes in place", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ secondLead: true, active: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      const strip = page.getByRole("region", { name: "Arc goals" });
      const summary = goalsButton();
      await expect.element(summary).toHaveAttribute("aria-expanded", "false");
      await summary.click();
      // A recorded active goal counts as open; nothing says a session works on it.
      await expect.element(strip.getByText("3 open goals", { exact: true })).toBeVisible();
      expect(strip.getByText(/working$/).query()).toBeNull();
      await expect.element(strip.getByRole("button", { name: "Open in panel" })).toBeVisible();
      const navigation = strip.getByRole("region", { name: "Improve navigation" });
      const related = strip.getByRole("region", { name: "Related work" });
      await expect.element(navigation.getByRole("button", { name: /^First goal/ })).toBeVisible();
      await expect.element(navigation.getByRole("button", { name: /^Other goal/ })).toBeVisible();
      const relatedDisclosure = related.getByRole("button", { name: "Related work", exact: true });
      await expect.element(relatedDisclosure).toHaveAttribute("aria-expanded", "false");
      await relatedDisclosure.click();
      await expect.element(related.getByRole("button", { name: /^Third goal/ })).toBeVisible();
      const first = goalLine("First goal").element().parentElement!;
      expect(first.getBoundingClientRect().height).toBeLessThanOrEqual(32);
      // The row says what is happening, not the recorded status or a bare age.
      expect(first.querySelector('[data-slot="badge"]')).toBeNull();
      expect(first.textContent).toContain("The first draft is ready.");
      await goalLine("First goal").click();
      expect(first.parentElement!.textContent!.split("The first draft is ready.")).toHaveLength(2);
      await goalLine("First goal").click();
      const other = goalLine("Other goal");
      expect(other.element().parentElement!.textContent).toContain("No thread linked");
      // With nothing recorded, muted lines say so.
      const blank = strip.getByText(/^No work yet\./);
      await expect.element(blank).not.toBeInTheDocument();
      await other.click();
      await expect.element(other).toHaveAttribute("aria-expanded", "true");
      await expect.element(blank).toBeVisible();
      await expect
        .element(strip.getByRole("button", { name: "Actions for Other goal" }))
        .toBeVisible();
      await strip.getByRole("button", { name: "Confirm", exact: true }).click();
      expect(fixture.commands).toEqual([{ type: "group.confirm", groupId: expect.anything() }]);
      await other.click();
      await expect.element(blank).not.toBeInTheDocument();
      // The full view is Work on the initiative, not the Workmap.
      await strip.getByRole("button", { name: "Open in panel" }).click();
      const panel = page.getByRole("complementary", { name: "Side panel" });
      await expect
        .element(panel.getByRole("tab", { name: /Arc/ }))
        .toHaveAttribute("aria-selected", "true");
      await expect.element(strip.getByRole("region", { name: "Improve navigation" })).toBeVisible();
      await panel.getByRole("tab", { name: /Arc/ }).click();
      await expect.element(strip).not.toBeInTheDocument();
    });
  }),
);

it.effect("selects a goal's name without toggling its line and copies the name from its menu", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ secondLead: true, active: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
      const strip = page.getByRole("region", { name: "Arc goals" });
      await goalsButton().click();
      const line = goalLine("First goal");
      await expect.element(line).toHaveAttribute("aria-expanded", "false");
      const name = [...line.element().parentElement!.querySelectorAll("span")].find(
        (span) => span.firstChild instanceof Text && span.firstChild.textContent === "First goal",
      )!;
      expect(name.closest("button")).toBeNull();
      expect(getComputedStyle(name).userSelect).toBe("text");
      const range = document.createRange();
      range.selectNodeContents(name);
      const { width, height } = range.getBoundingClientRect();
      await userEvent.dragAndDrop(name, name, {
        sourcePosition: { x: 1, y: height / 2 },
        targetPosition: { x: width - 1, y: height / 2 },
      });
      expect(window.getSelection()?.toString().trim()).toBe("First goal");
      await expect.element(line).toHaveAttribute("aria-expanded", "false");
      window.getSelection()?.removeAllRanges();
      await userEvent.click(name);
      await expect.element(line).toHaveAttribute("aria-expanded", "true");
      await strip.getByRole("button", { name: "Actions for First goal" }).click();
      await page.getByRole("menuitem", { name: "Copy name", exact: true }).click();
      await expect.element(page.getByText("Copied goal name")).toBeVisible();
      expect(writeText).toHaveBeenCalledWith("First goal");
      await line.click();
      await expect.element(line).toHaveAttribute("aria-expanded", "false");
    });
  }),
);

it.effect(
  "cites a goal into the thread's draft by keyboard without sending or losing the draft",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ secondLead: true, active: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
        const thread = { environmentId: ENVIRONMENT_ID, threadId: fixture.lead.id };
        act(() => useComposerDraftStore.getState().setPrompt(thread, "Please check "));
        const strip = page.getByRole("region", { name: "Arc goals" });
        await goalsButton().click();
        await goalLine("First goal").click();
        const cite = async () => {
          await strip.getByRole("button", { name: "Actions for First goal" }).click();
          const item = page.getByRole("menuitem", { name: "Cite in chat", exact: true });
          await expect.element(item).toBeVisible();
          item.element().focus();
          await userEvent.keyboard("{Enter}");
        };
        await cite();
        await expect.element(page.getByRole("button", { name: "Goal, First goal" })).toBeVisible();
        await vi.waitFor(() =>
          expect(document.activeElement?.closest('[data-testid="composer-editor"]')).not.toBeNull(),
        );
        const draft = () => useComposerDraftStore.getState().getComposerDraft(thread);
        expect(draft()?.prompt).toMatch(/^Please check .*weave-context:\/\/v1\/goal\//);
        expect(draft()?.goals.map((goal) => [goal.groupId, goal.initiative?.name])).toEqual([
          [fixture.firstId, "Improve navigation"],
        ]);
        await cite();
        expect(draft()?.goals).toHaveLength(1);
        expect(fixture.commands).toEqual([]);

        await goalAction("First goal", "Edit");
        const dialog = page.getByRole("dialog", { name: "Edit goal" });
        await dialog.getByLabelText("Name").fill("Renamed goal");
        await dialog.getByRole("button", { name: "Save" }).click();
        await expect
          .element(page.getByRole("button", { name: "Goal, Renamed goal" }))
          .toBeVisible();
        expect(draft()?.goals[0]?.title).toBe("First goal");
      });
    }),
);

it.effect("refuses to send a goal cited from another machine and keeps the draft", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ secondLead: true, active: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      const thread = { environmentId: ENVIRONMENT_ID, threadId: fixture.lead.id };
      const foreign = goalContextRecord({
        environmentId: EnvironmentId.make("environment-elsewhere"),
        groupId: GroupId.make(randomUUID()),
        name: "Elsewhere goal",
      });
      act(() => {
        useComposerDraftStore.getState().setPrompt(thread, "Is this done? ");
        useComposerDraftStore.getState().setGoals(thread, [foreign]);
      });
      await expect.element(page.getByLabelText("Goal, Elsewhere goal")).toBeVisible();
      page.getByTestId("composer-editor").element().focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByText("Cited goal is on another machine")).toBeVisible();
      const draft = useComposerDraftStore.getState().getComposerDraft(thread);
      expect(draft?.prompt).toMatch(/^Is this done\? /);
      expect(draft?.goals).toEqual([foreign]);
    });
  }),
);

it.effect("offers Cite in chat only once a thread is open", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await page.getByRole("button", { name: "Actions for First goal" }).click();
      const item = page.getByRole("menuitem", { name: /^Cite in chat/ });
      await expect
        .element(item)
        .toHaveAccessibleName("Cite in chat Open a thread to cite this goal");
      await expect.element(item).toHaveAttribute("aria-disabled", "true");
    });
  }),
);

it.effect("opens initiatives beside the mounted timeline and keeps the thread on screen", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ wider: true, active: true });
    yield* Effect.promise(async () => {
      const threadUrl = `/${ENVIRONMENT_ID}/${fixture.lead.id}`;
      await using app = await openApp(threadUrl);
      const goals = page.getByRole("region", { name: "Arc goals" });
      await goalsButton().click();
      const timeline = document.querySelector("[data-timeline-root]");
      expect(timeline).not.toBeNull();
      const scope = goals.getByRole("combobox", { name: "Arc scope" });
      await scope.click();
      await page.getByRole("option", { name: "This thread (1)" }).click();
      await expect
        .element(goals.getByRole("button", { name: "Related work", exact: true }))
        .not.toBeInTheDocument();
      await goals.getByRole("button", { name: "Open details for Improve navigation" }).click();

      const tool = arcPage();
      await expect.element(arcRow("Improve navigation")).toHaveAttribute("aria-expanded", "true");
      expect(document.querySelector("[data-timeline-root]")).toBe(timeline);
      expect(app.appRouter.state.location.pathname).toBe(threadUrl);

      const search = tool.getByRole("searchbox", { name: "Search arcs and goals" });
      await search.fill("related");
      await expect.element(arcRow("Improve navigation")).not.toBeInTheDocument();
      await openArcSummary("Related work");
      await expect.element(tool.getByRole("region", { name: "Details" })).toHaveFocus();
      await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
      await expect.element(arcRow("Related work")).toHaveAttribute("aria-selected", "true");
      await expect.element(arcHeading("Related work")).toBeVisible();
      expect(tool.getByRole("link", { name: "Open as page" }).query()).toBeNull();
      expect(document.querySelector("[data-timeline-root]")).toBe(timeline);
      expect(app.appRouter.state.location.pathname).toBe(threadUrl);
    });
  }),
);

it.effect("opens the initiative catalogue with an empty projection", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ empty: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await act(() =>
        useToolSidebarStore.getState().dispatch({
          type: "show",
          view: "work-map",
          section: "work-map:initiative",
        }),
      );
      const tool = page.getByRole("region", { name: "Arc", exact: true });
      await expect.element(tool.getByText("No arcs yet.")).toBeVisible();
      await expect
        .element(tool.getByRole("button", { name: "New thread", exact: true }))
        .not.toBeInTheDocument();
    });
  }),
);

it.effect("browses finished initiatives, recent goals and live sessions in the strip", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      catalogue: true,
      tickets: true,
      assigned: [{ goal: "first", status: "running" }],
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const goals = page.getByRole("region", { name: "Arc goals" });
      const finished = goals.getByRole("region", { name: "Plan the release" });
      await expect
        .element(finished.getByText("1 done · 1 dropped", { exact: false }))
        .toBeVisible();
      await expect
        .element(
          goals
            .getByRole("region", { name: "Improve navigation" })
            .getByText("1 working", { exact: true }),
        )
        .toBeVisible();
      await expect
        .element(goals.getByRole("region", { name: "Write release notes" }).getByText(/working/))
        .not.toBeInTheDocument();
      const status = goals.getByRole("combobox", { name: "Filter by status" });
      await status.click();
      await page.getByRole("option", { name: "Working", exact: true }).click();
      await expect.element(finished).not.toBeInTheDocument();
      await status.click();
      await page.getByRole("option", { name: "All statuses", exact: true }).click();
      await goals.getByRole("button", { name: "Recent goals", exact: true }).click();
      const recent = goals.getByRole("list", { name: "Recent goals" });
      await expect.element(recent.getByText(/^Write release notes · /)).toBeVisible();
      await expect.element(recent.getByText(/^Plan the release · /).first()).toBeVisible();
      const names = [...recent.element().querySelectorAll("button[aria-expanded]")].map(
        (button) => button.getAttribute("aria-label")?.split(",")[0],
      );
      expect(names.slice(0, 2)).toEqual(["Review the draft", "Choose a date"]);
      await recent.getByRole("button", { name: /^First goal/ }).click();
      await openTab("First goal", "Documents", recent);
      await expect
        .element(recent.getByRole("link", { name: "BW-2" }))
        .toHaveAttribute("href", "https://tracker.example/BW-2");
      await openTab("First goal", "Phases", recent);
      await recent.getByRole("button", { name: "Every change", exact: true }).click();
      await expect
        .element(
          recent.getByRole("region", { name: "Every change" }).getByText(/Goal added · First goal/),
        )
        .toBeVisible();
    });
  }),
);

it.effect("browses an assigned goal and a finished arc's goals on the arc page", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      catalogue: true,
      tickets: true,
      assigned: [{ goal: "first", status: "running" }],
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const goals = page.getByRole("region", { name: "Arc goals" });
      await goals.getByRole("button", { name: "Open in panel" }).click();
      const tool = arcPage();
      await arcRow("First goal").click();
      await expect.element(tool.getByText(/The first draft is ready\./).first()).toBeVisible();
      await openTab("First goal", "Documents", tool);
      await expect
        .element(tool.getByRole("link", { name: "BW-2" }))
        .toHaveAttribute("href", "https://tracker.example/BW-2");
      await openTab("First goal", "Phases", tool);
      await tool.getByRole("button", { name: "Every change", exact: true }).click();
      const goalHistory = tool.getByRole("region", { name: "Every change" });
      await expect
        .element(goalHistory.getByText("Goal added · First goal", { exact: false }))
        .toBeVisible();
      await expect.element(goalHistory.getByText(/Other goal/)).not.toBeInTheDocument();

      // A finished arc has nothing else to show, so its goals need no second step.
      await tool.getByRole("button", { name: "All arcs" }).click();
      await arcRow("Plan the release").click();
      await arcRow("Choose a date").click();
      await openTab("Choose a date", "Evidence", tool);
      await expect.element(tool.getByRole("button", { name: "Completion report" })).toBeVisible();
      await tool.getByRole("button", { name: "Plan the release", exact: true }).click();
      await expect.element(arcHeading("Plan the release")).toBeVisible();
    });
  }),
);

it.effect("wraps the full goal title in the lead and helping quick looks", () =>
  Effect.gen(function* () {
    const title = `Verify every release target before enabling ${"LongIdentifier".repeat(9)}`;
    using fixture = yield* setup({ firstName: title, helping: true, requests: true });
    yield* Effect.promise(async () => {
      await using app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await page.viewport(420, 800);
      await goalsButton().click();
      const strip = page.getByRole("region", { name: "Arc goals" });
      const expectWrapped = async (locator: ReturnType<typeof strip.getByText>) => {
        await expect.element(locator).toBeVisible();
        const range = document.createRange();
        range.selectNodeContents(locator.element());
        const lines = Array.from(range.getClientRects());
        const bounds = strip.element().getBoundingClientRect();
        expect(lines.length).toBeGreaterThan(2);
        expect(lines.every(({ left, right }) => left >= bounds.left && right <= bounds.right)).toBe(
          true,
        );
      };
      await expectWrapped(strip.getByText(title, { exact: true }));
      await act(() =>
        app.appRouter.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: ENVIRONMENT_ID, threadId: fixture.helper.id },
        }),
      );
      await goalsButton().click();
      const link = strip.getByRole("link", { name: title, exact: true });
      await expectWrapped(link);
      await link.click();
      await expect
        .element(goalLine("Verify every release target"))
        .toHaveAttribute("aria-expanded", "true");
    });
  }),
);

it.effect("shows no goals strip for a lead whose initiatives have no goals", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ bare: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await expect
        .element(page.getByTestId("sidebar-arc-heading").filter({ hasText: "Improve navigation" }))
        .toBeVisible();
      expect(goalsButton().query()).toBeNull();
    });
  }),
);

it.effect(
  "shows loading and missing states and edits initiative status and metadata in the side panel",
  () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(setup({ defer: true }));
      const app = yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
      yield* Effect.promise(async () => {
        await expect
          .element(page.getByText("Loading arc…", { exact: true }), { timeout: 5000 })
          .toBeVisible();
      });
      yield* fixture.publish;
      yield* Effect.promise(async () => {
        await expect.element(arcRow("Improve navigation"), { timeout: 3500 }).toBeVisible();
        expect(arcPage().element().closest("[data-side-area]")).not.toBeNull();
        await act(() => openInitiative(ENVIRONMENT_ID, fixture.initiativeId, { add: true }));
        const addDialog = page.getByRole("dialog", { name: "Add goal", exact: true });
        await expect.element(addDialog).toBeVisible();
        expect(
          addDialog.getByRole("textbox").first().element().getBoundingClientRect().left -
            addDialog.element().getBoundingClientRect().left,
        ).toBeGreaterThanOrEqual(16);
        await userEvent.keyboard("{Escape}");
        await expect.element(addDialog).not.toBeInTheDocument();
        await openArcSummary();
        const addGoal = page.getByRole("button", { name: "Add goal" });
        await expect.element(addGoal).toBeVisible();
        expect(getComputedStyle(addGoal.element()).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");

        const status = page.getByRole("combobox", { name: "Arc status" });
        await expect.element(status, { timeout: 3500 }).toHaveTextContent("Active");
        expect(status.element().getBoundingClientRect().width).toBeLessThan(
          status.element().closest("header")!.getBoundingClientRect().width / 2,
        );
        await status.click();
        const done = page.getByRole("option", { name: "Done", exact: true });
        await expect.element(done, { timeout: 3500 }).toBeVisible();
        await done.click();
        const question = page.getByRole("alertdialog");
        await expect
          .element(question.getByText(/^2 goals are not finished\. They stay in the arc/))
          .toBeVisible();
        await question.getByRole("button", { name: "Cancel" }).click();
        await expect.element(question).not.toBeInTheDocument();
        await expect.element(status).toHaveTextContent("Active");
        expect(fixture.commands).toEqual([]);
        await status.click();
        await done.click();
        await confirmClose(/^2 goals are not finished/);
        const reopen = page.getByRole("button", { name: "Reopen arc" });
        await expect.element(reopen, { timeout: 3500 }).toBeVisible();
        await reopen.click();
        await expect.element(status, { timeout: 3500 }).toHaveTextContent("Active");
        const saved = page.getByRole("button", { name: "Edit objective" });
        await saved.click();
        const objective = page.getByRole("textbox", { name: "Objective" });
        await expect.element(objective).toHaveAttribute("maxlength", "2000");
        await objective.fill("Verify the full route.");
        await userEvent.tab();
        await expect.element(saved).toHaveTextContent("Verify the full route.");
        await saved.click();
        await objective.fill("Discarded draft");
        await userEvent.keyboard("{Escape}");
        await expect.element(saved).toHaveTextContent("Verify the full route.");
        await page.getByRole("button", { name: "Arc actions" }).click();
        await page.getByRole("menuitem", { name: "Rename arc" }).click();
        const dialog = page.getByRole("dialog", { name: "Rename arc" });
        const name = dialog.getByLabelText("Name");
        await expect.element(name).toBeVisible();
        expect(
          name.element().getBoundingClientRect().left -
            dialog.element().getBoundingClientRect().left,
        ).toBeGreaterThanOrEqual(16);
        await name.fill("Navigation follow-up");
        await dialog.getByRole("button", { name: "Save" }).click();
        await expect
          .element(page.getByRole("heading", { name: "Navigation follow-up" }))
          .toBeVisible();
        expect(fixture.commands.filter((command) => command.type === "group.set-notes")).toEqual([
          {
            type: "group.set-notes",
            groupId: fixture.initiativeId,
            notes: "Verify the full route.",
          },
        ]);
        await act(() =>
          app.appRouter.navigate({ to: "/initiatives/$groupId", params: { groupId: "invalid" } }),
        );
        await expect.element(page.getByText("Arc not found.", { exact: true })).toBeVisible();
        await act(() => updateClientSettings({ initiativesEnabled: false }));
        await expect.element(page.getByText("Arcs are turned off.", { exact: true })).toBeVisible();
      });
    }),
);

it.effect(
  "unfolds an arc into its unfinished goals, each with only what it asks or waits for",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ requests: true, nested: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(fixture.pageUrl);
        const arc = arcRow("Improve navigation");
        await expect.element(arc).toHaveAttribute("aria-expanded", "true");
        // Q7 is about the arc itself, and so is the helper's question that names no goal. Its task
        // counts for the goal it works on.
        // Other goal says it needs the user, but not for what.
        await vi.waitFor(() =>
          expect(arcLines()).toEqual([
            "Improve navigation | 5 | Which release train? | +1",
            "1 of 4 goals done | Summary | Added: First goal",
            "First goal | Which callback host? | +1",
            "Sub B",
            "Other goal | Marked as needing you, without saying why",
            "1 finished",
          ]),
        );
        await expect.element(arcRow("Sub B")).toHaveAttribute("aria-level", "3");
        expect(arcPage().getByText("Needs you", { exact: true }).query()).toBeNull();
        await arcRow("Show 1 finished").click();
        await expect.element(arcRow("Sub A")).toHaveAccessibleName("Sub A, done");

        await arc.click();
        await expect.element(arc).toHaveAttribute("aria-expanded", "false");
        // Every question counts, not every goal: two on First goal, two on the arc, and a mark.
        const name = "Improve navigation, 5 need you, 1 of 4 goals done";
        await expect.element(arc).toHaveAccessibleName(name);
        expect(arcLines()).toEqual(["Improve navigation | 5"]);

        // A search lists what it finds, finished or folded, and still counts the whole arc.
        await arcPage().getByRole("searchbox", { name: "Search arcs and goals" }).fill("sub a");
        await expect.element(arcRow("Sub A")).toBeVisible();
        await expect.element(arcRow("Sub B")).not.toBeInTheDocument();
        await expect.element(arc).toHaveAccessibleName(name);
        expect(arc.element().querySelector('[data-work-status="needs you"]')).not.toBeNull();
      });
    }),
);

it.effect("adds goals found by their evidence below, for the text that stands there now", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true, nested: true });
    const asked: string[] = [];
    const answers = new Map<string, (line: string | null) => void>();
    using _search = answerRpc(WS_METHODS.groupsSearch, ({ query }: { readonly query: string }) =>
      Effect.promise(async () => {
        asked.push(query);
        const line = await new Promise<string | null>((resolve) => answers.set(query, resolve));
        return { hits: line === null ? [] : [{ goalId: fixture.firstId, line }] };
      }),
    );
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      const search = arcPage().getByRole("searchbox", { name: "Search arcs and goals" });
      const status = (text: string) => arcPage().getByText(text, { exact: true });
      const answer = async (query: string, line: string | null) => {
        await vi.waitFor(() => expect(asked).toContain(query));
        await act(() => answers.get(query)!(line));
      };

      await search.fill("2.");
      await expect.element(status("No matching arcs.")).toBeVisible();
      await userEvent.type(search, "4.0");
      await expect.element(status("Searching…")).toBeVisible();
      await expect.element(status("No matching arcs.")).not.toBeInTheDocument();
      await vi.waitFor(() => expect(asked).toEqual(["2.4.0"]));

      // The answer to the earlier text comes after the later text's, and changes nothing.
      await search.fill("2.4.1");
      await answer("2.4.1", "Evidence: Shipped in 2.4.1.");
      const found = arcRow("First goal");
      await expect.element(found).toHaveAccessibleDescription("Evidence: Shipped in 2.4.1.");
      await answer("2.4.0", "Evidence: Shipped in 2.4.0.");
      await expect.element(found).toHaveAccessibleDescription("Evidence: Shipped in 2.4.1.");
      expect(arcLines()).toEqual(["First goal | Improve navigation | Evidence: Shipped in 2.4.1."]);
      await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
      await found.click();
      await expect.element(arcHeading("First goal")).toBeVisible();
      await expect.element(found).toHaveAttribute("aria-selected", "true");

      // What the browser finds itself stays first, and is not listed twice.
      await search.fill("sub b");
      await expect.element(arcRow("Sub B")).toBeVisible();
      const before = arcLines();
      await answer("sub b", "Evidence: Sub B was built.");
      await expect.element(status("Found in evidence")).toBeVisible();
      expect(arcLines().slice(0, before.length)).toEqual(before);
      expect(arcLines()).toHaveLength(before.length + 1);
      await search.fill("first goal");
      await answer("first goal", "Evidence: First goal was built.");
      await expect.element(status("Found in evidence")).not.toBeInTheDocument();

      await search.fill("nowhere");
      await answer("nowhere", null);
      await expect.element(status("No matching arcs.")).toBeVisible();
    });
  }),
);

it.effect("keeps to what the browser finds with a server that cannot search evidence", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true, nested: true });
    using _search = answerRpc(WS_METHODS.groupsSearch, () =>
      Effect.die("Unknown request tag: groups.search"),
    );
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      const search = arcPage().getByRole("searchbox", { name: "Search arcs and goals" });
      await search.fill("sub a");
      await expect.element(arcRow("Sub A")).toBeVisible();
      await search.fill("nowhere");
      await expect.element(arcPage().getByText("No matching arcs.", { exact: true })).toBeVisible();
      expect(page.getByRole("alert").elements()).toEqual([]);
    });
  }),
);

it.effect("counts a goal's other questions in the list and lists them all once it is open", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true, crowded: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await expect.element(arcRow("First goal")).toHaveAccessibleDescription(/\+3$/);
      await arcRow("First goal").click();
      const answers = arcPage().getByRole("button", { name: /^Answer: / });
      await expect.poll(() => answers.elements().length).toBe(3);
    });
  }),
);

it.effect("gives the focus of the narrow page's extra row to its arc once the page is wide", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ nested: true, secondLead: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      const about = arcRow("About Improve navigation");
      await expect.element(about).toBeVisible();
      await act(() => about.element().focus());
      await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
      await expect.element(about).not.toBeInTheDocument();
      await expect.element(arcRow("Improve navigation")).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(arcRow("First goal")).toHaveFocus();
    });
  }),
);

it.effect("walks the arc list by keyboard, opens a goal and returns to its line", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ nested: true, secondLead: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
      const list = arcPage().getByRole("tree", { name: "Arcs and goals" });
      const press = (key: string) => userEvent.keyboard(`{${key}}`);
      await expect.element(arcRow("Improve navigation")).toHaveAttribute("tabindex", "0");
      // The narrow page's extra row stays until the browser reports the new width.
      await expect.element(arcRow("About Improve navigation")).not.toBeInTheDocument();
      await act(() => arcRow("Improve navigation").element().focus());
      await expect.element(arcRow("Improve navigation")).toHaveFocus();
      await press("ArrowDown");
      await expect.element(arcRow("First goal")).toHaveFocus();
      // Moving through the list opens nothing.
      await expect.element(arcHeading("Improve navigation")).toBeVisible();
      await press("ArrowDown");
      await expect.element(arcRow("Sub B")).toHaveFocus();
      expect(list.element().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
      await press("Enter");
      await expect.element(arcHeading("Sub B")).toBeVisible();
      await expect.element(arcPage().getByRole("region", { name: "Details" })).toHaveFocus();
      await press("Escape");
      await expect.element(arcRow("Sub B")).toHaveFocus();
      await expect.element(arcPage()).toBeVisible();

      await press("ArrowLeft");
      await expect.element(arcRow("First goal")).toHaveFocus();
      await press("ArrowLeft");
      await press("ArrowLeft");
      await expect.element(arcRow("Improve navigation")).toHaveAttribute("aria-expanded", "false");
      await press("ArrowDown");
      await expect.element(arcRow("Related work")).toHaveFocus();
      await press("ArrowRight");
      await press("ArrowRight");
      await expect.element(arcRow("Third goal")).toHaveFocus();
      await press("Home");
      await expect.element(arcRow("Improve navigation")).toHaveFocus();
      // Enter shows an arc and unfolds it, then folds it again.
      await press("End");
      await press("ArrowLeft");
      await expect.element(arcRow("Related work")).toHaveFocus();
      await press("Enter");
      await expect.element(arcHeading("Related work")).toBeVisible();
      await expect.element(arcRow("Related work")).toHaveAttribute("aria-expanded", "true");
      await press("Enter");
      await expect.element(arcRow("Related work")).toHaveAttribute("aria-expanded", "false");
    });
  }),
);

it.effect(
  "goes back and forward through what the arc page showed, and remembers it when reopened",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ nested: true });
      yield* Effect.promise(async () => {
        {
          await using app = await openApp(fixture.pageUrl);
          const { history } = app.appRouter;
          const details = arcPage().getByRole("region", { name: "Details" });
          await arcRow("First goal").click();
          await expect.element(arcHeading("First goal")).toBeVisible();
          // The list is another screen here, and the goal's line has focus once it is back.
          expect(arcPage().getByRole("tree").query()).toBeNull();
          await act(() => history.back());
          await expect.element(arcRow("First goal")).toHaveFocus();
          await expect.element(details).not.toBeInTheDocument();
          await act(() => history.forward());
          await expect.element(arcHeading("First goal")).toBeVisible();
          const length = history.length;
          await page.getByRole("button", { name: "All arcs" }).click();
          await expect.element(arcRow("First goal")).toBeVisible();
          expect(history.length).toBe(length);

          await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
          await arcRow("First goal").click();
          await arcRow("Other goal").click();
          await expect.element(arcHeading("Other goal")).toBeVisible();
          await act(() => history.back());
          await expect.element(arcHeading("First goal")).toBeVisible();
          await act(() => history.back());
          await expect.element(arcHeading("Improve navigation")).toBeVisible();
          await act(() => history.forward());
          await expect.element(arcHeading("First goal")).toBeVisible();
        }
        // A reload starts from what the browser has stored, and nothing else.
        const { name, storage } = useToolSidebarStore.persist.getOptions();
        const stored = localStorage.getItem(name!);
        expect(storage).toBeDefined();
        useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
        expect(useToolSidebarStore.getState().arc).toBeNull();
        localStorage.setItem(name!, stored!);
        await useToolSidebarStore.persist.rehydrate();
        const router = getRouter(
          createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${fixture.lead.id}`] }),
        );
        await router.load();
        await using _reopened = await render(<AppRoot router={router} />, { router: false });
        await expect.element(arcHeading("First goal")).toBeVisible();
      });
    }),
);

it.effect("keeps a question in amber on a finished goal and in a closed arc", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireDisposable(
      setup({ requests: true, completed: true, wider: true }),
    );
    yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
    const asks = async (count: number) => {
      const arc = arcRow("Improve navigation");
      await expect.element(arc).toHaveAccessibleName(new RegExp(`\\b${count} need you\\b`));
      const goal = arcRow("First goal");
      await expect.element(goal).toHaveAccessibleName("First goal, done");
      await expect.element(goal).toHaveAccessibleDescription("Which callback host?");
      const color = (element: Element) => getComputedStyle(element).color;
      const probe = document.createElement("span");
      probe.className = "text-warning-foreground";
      document.body.append(probe);
      expect(color(goal.getByText("Which callback host?").element())).toBe(color(probe));
      probe.remove();
    };
    yield* Effect.promise(async () => {
      await asks(5);
      // One thread here cannot be read, so the list says that the number may be short.
      await expect
        .element(
          arcRow("About Improve navigation").getByText(/^Some threads here can't be checked/),
        )
        .toBeVisible();
      await openArcSummary();
      await page.getByRole("combobox", { name: "Arc status" }).click();
      await page.getByRole("option", { name: "Done", exact: true }).click();
      await confirmClose(/^1 goal is not finished, and 5 things need you\./);
      await expect.element(page.getByRole("button", { name: "Reopen arc" })).toBeVisible();
      await page.getByRole("button", { name: "All arcs" }).click();
      // Closing it answers nothing.
      await asks(5);
    });
  }),
);

it.effect("leaves the wide view for an answer, and Back returns to the goal that asked", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true });
    // The thread's chat gets no card for the question, as when a handoff carried it over.
    using _questions = answerRpc(WS_METHODS.threadWorkspaceGet, ({ threadId }) =>
      Effect.succeed<ThreadWorkspace>({ ...emptyWorkspace, threadId, questions: [] }),
    );
    yield* Effect.promise(async () => {
      await using app = await openApp(
        `${fixture.goalUrl(fixture.firstId)}&returnEnvironment=${ENVIRONMENT_ID}&returnThread=${fixture.lead.id}`,
      );
      const { history } = app.appRouter;
      const panel = useToolSidebarStore;
      await expect.element(arcHeading("First goal")).toBeVisible();
      await act(() => panel.getState().dispatch({ type: "maximize" }));
      const from = app.appRouter.state.location.pathname;
      expect(from).not.toContain(fixture.helper.id);
      await arcPage()
        .getByRole("button", { name: /^Answer: / })
        .click();
      await expect
        .poll(() => app.appRouter.state.location.pathname)
        .toBe(`/${ENVIRONMENT_ID}/${fixture.helper.id}`);
      expect(panel.getState().maximized).toBe(false);
      await expect.element(page.getByTestId("composer-editor").first()).toBeInViewport();

      await act(() => history.back());
      await expect.element(arcHeading("First goal")).toBeVisible();
      expect(app.appRouter.state.location.pathname).toBe(from);
      expect(panel.getState()).toMatchObject({ open: true, maximized: true });

      // Where the panel covers the chat, it closes, and Back opens it again.
      await act(() => panel.getState().dispatch({ type: "restore" }));
      await page.viewport(390, 844);
      await arcPage()
        .getByRole("button", { name: /^Answer: / })
        .click();
      await expect.poll(() => app.appRouter.state.location.pathname).toContain(fixture.helper.id);
      await expect.element(page.getByRole("region", { name: "Arc" })).not.toBeInTheDocument();
      // Without a card in the chat, the question opens in the panel.
      await expect.element(page.getByRole("complementary", { name: "Side panel" })).toBeVisible();
      await expect
        .poll(() =>
          [...document.querySelectorAll('[data-waiting-row][aria-expanded="true"]')].map((row) =>
            row.getAttribute("data-waiting-row"),
          ),
        )
        .toEqual([`${ENVIRONMENT_ID}:${fixture.helper.id}:questions:key-Q1`]);
      await act(() => history.back());
      await expect.element(arcHeading("First goal")).toBeVisible();
    });
  }),
);

it.effect("sums an arc up between its name and its goals where the list stands alone", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireDisposable(setup({ failing: true }));
    yield* fixture
      .dispatchGroup({
        commands: [
          { type: "group.set-notes", groupId: fixture.initiativeId, notes: "Find any page fast." },
        ],
      } as never)
      .pipe(Effect.orDie);
    yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
    yield* Effect.promise(async () => {
      await expect.element(arcRow("Other goal")).toBeVisible();
      await vi.waitFor(() =>
        expect(arcLines()).toEqual([
          "Improve navigation",
          "Find any page fast. | 0 of 2 goals done | Summary | Added: First goal",
          "First goal | Check failed: Opens on a phone | +1",
          "Other goal",
        ]),
      );
      // A failed check stands out in red.
      const failed = arcRow("First goal").getByText("Check failed: Opens on a phone");
      expect(failed.element().closest(".text-error-foreground")).not.toBeNull();
      await arcRow("About Improve navigation").click();
      await expect.element(arcHeading("Improve navigation")).toBeVisible();
      // Beside the list the summary shows in full, so the list does not repeat it.
      await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
      await expect.element(arcRow("First goal")).toBeVisible();
      await expect.element(arcRow("About Improve navigation")).not.toBeInTheDocument();
    });
  }),
);

it.effect("clears a search on Escape, goes to its first result, and finds a hidden parent", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ nested: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
      await expect.element(arcRow("First goal")).toBeVisible();
      const search = arcPage().getByRole("searchbox", { name: "Search arcs and goals" });
      for (const key of ["Enter", "ArrowDown"]) {
        await search.fill("sub b");
        await userEvent.keyboard(`{${key}}`);
        await expect.element(arcRow("Sub B")).toHaveFocus();
      }
      // The search finds only the subgoal, but the goal above it comes along.
      await userEvent.keyboard("{ArrowLeft}");
      await expect.element(arcRow("First goal")).toHaveFocus();
      await search.click();
      await userEvent.keyboard("{Escape}");
      await expect.element(search).toHaveValue("");
      await expect.element(search).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      expect(useToolSidebarStore.getState()).toMatchObject({ open: true, maximized: true });
      await expect.element(arcRow("Other goal")).toBeVisible();
    });
  }),
);

it.effect("keeps one row for Tab when the focused one goes, and shows focus in the details", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireDisposable(setup({ nested: true }));
    yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
    yield* Effect.promise(async () => {
      await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
      await expect.element(arcRow("First goal")).toBeVisible();
      await act(() => arcRow("First goal").element().focus());
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(arcRow("Sub B")).toHaveFocus();
    });
    yield* fixture
      .dispatchGroup({
        commands: [{ type: "group.set-status", groupId: fixture.subgoalIds[1]!, status: "done" }],
      } as never)
      .pipe(Effect.orDie);
    yield* Effect.promise(async () => {
      await expect.element(arcRow("Sub B")).not.toBeInTheDocument();
      const list = arcPage().getByRole("tree", { name: "Arcs and goals" });
      expect(list.element().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
      await act(() => arcRow("Other goal").element().focus());
      await userEvent.keyboard("{Enter}");
      const details = arcPage().getByRole("region", { name: "Details" });
      await expect.element(details).toHaveFocus();
      expect(getComputedStyle(details.element()).boxShadow).toMatch(/0px 0px 0px 2px/);
    });
  }),
);

it.effect("opens a moved goal in its new arc, and does not wait for a removed computer", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ secondLead: true });
    yield* Effect.promise(async () => {
      const moved = fixture.groups.find(({ name }) => name === "Third goal")!;
      {
        await using _app = await openApp(fixture.goalUrl(moved.id));
        await expect.element(arcHeading("Third goal")).toBeVisible();
        await expect.element(arcPage().getByRole("button", { name: "Related work" })).toBeVisible();
      }
      await using _app = await openApp(
        `/initiatives/${fixture.initiativeId}?initiativeEnvironment=${EnvironmentId.make(randomUUID())}`,
      );
      await expect
        .element(arcPage().getByText("This arc is on a computer that is no longer in this app."))
        .toBeVisible();
    });
  }),
);

it.effect("reads the history only of arcs it sums up, and again only when they change", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireDisposable(setup({ catalogue: true, secondLead: true }));
    yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
    const named = (name: string) => fixture.groups.find((group) => group.name === name)!;
    /** The arcs whose history was read since the last look, in order. */
    const read = () => {
      const names = fixture.loadHistory.mock.calls.map(
        ([{ initiativeId }]) => fixture.groups.find(({ id }) => id === initiativeId)!.name,
      );
      fixture.loadHistory.mockClear();
      return names;
    };
    const block = (goal: string) =>
      fixture
        .dispatchGroup({
          commands: [
            { type: "group.set-status", groupId: named(goal).id, status: "blocked", reason: goal },
          ],
        } as never)
        .pipe(Effect.orDie);
    yield* Effect.promise(async () => {
      await expect.element(arcRow("Related work")).toBeVisible();
      await expect.poll(() => arcLines()[1]).toContain("Added: First goal");
      expect([...new Set(read())]).toEqual(["Improve navigation"]);
      // It finds a goal in each of the four arcs and unfolds them all.
      const search = arcPage().getByRole("searchbox", { name: "Search arcs and goals" });
      await search.fill("o");
      for (const goal of ["Other goal", "Third goal", "Review the draft", "Choose a date"])
        await expect.element(arcRow(goal)).toBeVisible();
      await search.fill("");
      await expect.element(arcRow("Third goal")).not.toBeInTheDocument();
      await expect.poll(() => arcLines()[1]).toContain("Added: First goal");
      expect(read().filter((name) => name !== "Improve navigation")).toEqual([]);
    });
    yield* block("Third goal");
    yield* Effect.promise(async () => {
      await expect.element(arcRow("Related work")).toHaveAccessibleName(/\b1 blocked\b/);
    });
    yield* block("First goal");
    yield* Effect.promise(async () => {
      await expect.poll(() => fixture.loadHistory.mock.calls.length).toBeGreaterThan(0);
      await expect.element(arcRow("First goal")).toHaveAccessibleDescription("First goal");
      // One read, for the second change: the first was in another arc.
      expect(read()).toEqual(["Improve navigation"]);
    });
  }),
);

it.effect(
  "asks the host for nothing while searching, and then only for the arc that is chosen",
  () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(
        setup({ catalogue: true, secondLead: true, requests: true, wider: true }),
      );
      const related = fixture.groups.find(({ name }) => name === "Third goal")!.parentId!;
      const url = `/initiatives/${related}?initiativeEnvironment=${ENVIRONMENT_ID}`;
      yield* Effect.acquireDisposable(Effect.promise(() => openApp(url)));
      yield* Effect.promise(async () => {
        await expect.element(arcRow("Third goal")).toBeVisible();
        await expect.element(arcRow("Improve navigation")).toHaveAccessibleName(/\b5 need you\b/);
        await expect.poll(() => fixture.loadHistory.mock.calls.length).toBeGreaterThan(0);
        // This host sends every thread, so what asks for the ones it left out is read where it starts.
        using families = vi.spyOn(threadFamilies, "mountMany");
        const fetched = () => families.mock.calls.flatMap(([, , threads]) => threads);
        const search = arcPage().getByRole("searchbox", { name: "Search arcs and goals" });
        sentRequests.length = 0;
        await search.fill("o");
        // Its question shows by the words the list already has.
        await expect
          .element(arcRow("First goal"))
          .toHaveAccessibleDescription("Which callback host? +1");
        await expect.element(arcRow("Review the draft")).toBeVisible();
        await expect.element(arcRow("About Improve navigation")).not.toBeInTheDocument();
        // Whatever the search asked for has left once a later arc's history is here.
        await search.fill("");
        await arcRow("Plan the release").click();
        const asked = () => fixture.loadHistory.mock.calls.map(([input]) => input.initiativeId);
        const planned = fixture.groups.find(({ name }) => name === "Plan the release")!.id;
        await expect.poll(asked).toContain(planned);
        expect(sentRequests.filter((method) => method !== WS_METHODS.groupsHistory)).toEqual([]);
        expect(asked()).not.toContain(fixture.initiativeId);
        expect(fetched()).not.toContain("gone");
        await search.fill("o");
        await expect.element(arcRow("Other goal")).toBeVisible();
        sentRequests.length = 0;

        fixture.loadHistory.mockClear();
        await arcRow("Improve navigation").click();
        await expect.element(arcRow("About Improve navigation")).toBeVisible();
        await expect
          .poll(() => new Set(sentRequests))
          .toEqual(new Set([WS_METHODS.groupsHistory, WS_METHODS.threadWorkspaceGet]));
        expect(new Set(asked())).toEqual(new Set([fixture.initiativeId]));
        expect(fetched()).toContain("gone");
      });
    }),
);

it.effect("says when an arc's latest change could not be read, and reads it again", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      const read = fixture.loadHistory.getMockImplementation()!;
      fixture.loadHistory.mockImplementation(
        () => Effect.fail(new GroupError({ reason: "group-not-found" })) as never,
      );
      await using _app = await openApp(fixture.pageUrl);
      const digest = arcRow("About Improve navigation");
      await expect.element(digest.getByText("Could not load the latest change.")).toBeVisible();
      fixture.loadHistory.mockImplementation(read);
      await digest.getByRole("button", { name: "Retry" }).click();
      await expect.element(digest.getByText("Added: First goal")).toBeVisible();
      // Retrying is not opening the summary.
      await expect.element(digest).toBeVisible();
    });
  }),
);

it.effect("redraws only the arc that a goal changed in", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireDisposable(setup({ catalogue: true, secondLead: true }));
    yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
    const goal = fixture.groups.find(({ name }) => name === "Third goal")!;
    const update = (extra: object) =>
      fixture
        .dispatchGroup({ commands: [{ groupId: goal.id, ...extra }] } as never)
        .pipe(Effect.orDie);
    yield* Effect.promise(async () => {
      await expect.element(arcRow("First goal")).toBeVisible();
      await expect.element(arcRow("Write release notes")).toBeVisible();
      await expect.poll(() => arcLines()[1]).toContain("Added: First goal");
      drawnArcs.length = 0;
    });
    yield* update({ type: "group.set-status", status: "blocked", reason: "Waits for a date" });
    yield* Effect.promise(async () => {
      await expect.element(arcRow("Related work")).toHaveAccessibleName(/\b1 blocked\b/);
      expect(drawnArcs).toEqual(["Related work"]);
    });
  }),
);

it.effect("shows a goal’s recorded changes on its full card without opening another view", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ completed: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      const card = page.getByRole("article", { name: "First goal", exact: true });
      // Nothing reads the history until it is asked for.
      expect(fixture.loadHistory).not.toHaveBeenCalled();
      await openTab("First goal", "Phases", card);
      const toggle = card.getByRole("button", { name: "Every change", exact: true });
      await expect.element(toggle).toBeVisible();
      await toggle.click();
      await expect.element(card.getByRole("list", { name: "Timeline" })).toBeVisible();
      const history = card.getByRole("region", { name: "Every change" });
      await expect.element(history.getByText("You", { exact: true })).toBeVisible();
      const time = history.getByRole("time").first();
      const { dateTime } = time.element() as HTMLTimeElement;
      await expect.element(time).toHaveTextContent(
        DateTime.toDate(DateTime.makeUnsafe(dateTime)).toLocaleString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }),
      );
      await history.getByText("Change details", { exact: true }).click();
      await expect
        .element(history.getByText("The new navigation is ready.", { exact: false }))
        .toBeVisible();
      await history.getByRole("button", { name: "Older" }).click();
      await expect.element(history.getByRole("link", { name: "Helper thread" })).toBeVisible();
      await toggle.click();
      await expect.element(history).not.toBeInTheDocument();
    });
  }),
);

it.effect("goes to a decision's cited source, apart from the turn that recorded it", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ decisionSource: true });
    yield* Effect.promise(async () => {
      const threadUrl = `/${ENVIRONMENT_ID}/${fixture.lead.id}`;
      await using app = await openApp(threadUrl);
      const thread = { environmentId: ENVIRONMENT_ID, threadId: fixture.lead.id };
      act(() => useComposerDraftStore.getState().setPrompt(thread, "Draft in progress"));
      const timeline = document.querySelector("[data-timeline-root]");
      expect(timeline).not.toBeNull();
      await goalsButton().click();
      await goalLine("First goal").click();
      const strip = page.getByRole("region", { name: "Arc goals" });
      await openTab("First goal", "Phases", strip);
      await strip.getByRole("button", { name: "Every change", exact: true }).click();
      const history = strip.getByRole("region", { name: "Every change" });
      const entry = history.getByRole("listitem").first();
      await expect.element(entry.getByRole("link", { name: "Recording turn" })).toBeVisible();
      await entry.getByText("Change details", { exact: true }).click();
      const source = entry.getByText(/^Decision source/).element().parentElement!;
      expect(source.textContent).toBe("Decision source · Q3 · Source message · Helper thread");
      expect(source.querySelectorAll("a")).toHaveLength(3);

      await entry.getByRole("link", { name: "Recording turn" }).click();
      expect(app.appRouter.state.location.pathname).toBe(threadUrl);
      expect(document.querySelector("[data-timeline-root]")).toBe(timeline);

      entry.getByRole("link", { name: "Source message" }).element().focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByText("helper: question 0")).toBeVisible();
      expect(app.appRouter.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/helper`);
      expect(app.appRouter.state.location.hash).toMatch(/^message=/);
      expect(useComposerDraftStore.getState().getComposerDraft(thread)?.prompt).toBe(
        "Draft in progress",
      );
      expect(fixture.commands).toEqual([]);
    });
  }),
);

it.effect("compares separate completions of the same goal without changing the current note", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ completed: true, repeated: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await openTab("First goal", "Evidence");
      await page.getByRole("button", { name: "Completion report", exact: true }).click();
      const report = page.getByRole("region", { name: "Completion report" });
      await expect.element(report.getByText(/The new navigation is ready/)).toBeVisible();
      expect(fixture.loadHistory.mock.calls.every(([input]) => !input.evidenceFor)).toBe(true);
      const evidence = report.getByRole("button", { name: "Evidence", exact: true });
      await evidence.click();
      await expect
        .element(report.getByText("Evidence is unavailable on this server."))
        .toBeVisible();
      await expect
        .element(report.getByRole("button", { name: "Add evidence" }))
        .not.toBeInTheDocument();
      await evidence.click();
      await report.getByRole("button", { name: "Earlier completion" }).click();
      await expect.element(report.getByText("Original report")).toBeVisible();
      await expect.element(report.getByText(/The new navigation is ready/)).not.toBeInTheDocument();
      const earlier = report.getByRole("button", { name: "Earlier completion" });
      await expect.element(earlier).toHaveFocus();
      await expect.element(earlier).toHaveAttribute("aria-disabled", "true");
      using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
      await report.getByRole("button", { name: "Copy report" }).click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("Original report"));
      await report.getByRole("button", { name: "Newer completion" }).click();
      await expect.element(report.getByText(/The new navigation is ready/)).toBeVisible();
      await expect
        .element(page.getByRole("article", { name: "First goal" }).getByText(laterNote))
        .toBeVisible();
    });
  }),
);

it.effect("retries an evidence draft and scopes corrections to the selected completion", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ completed: true, repeated: true, evidence: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await openTab("First goal", "Evidence");
      await page.getByRole("button", { name: "Completion report", exact: true }).click();
      const report = page.getByRole("region", { name: "Completion report" });
      await report.getByRole("button", { name: "Evidence", exact: true }).click();
      const evidence = report.getByRole("region", { name: "Evidence" });
      await expect.element(evidence.getByText("No evidence reported.")).toBeVisible();
      await evidence.getByRole("button", { name: "Add evidence" }).click();
      const summary = evidence.getByRole("textbox", { name: "Evidence summary" });
      await summary.fill("Reported test outcome");
      await evidence.getByText("Details (optional)").click();
      await evidence.getByRole("textbox", { name: "Revision" }).fill("build-27");
      await evidence.getByRole("textbox", { name: "Destination" }).fill("Review laptop");
      const save = evidence.getByRole("button", { name: "Save evidence" });
      await save.click();
      await expect
        .element(evidence.getByRole("alert"))
        .toHaveTextContent("Check the latest evidence and submit one report at a time.");
      await expect.element(summary).toHaveValue("Reported test outcome");
      await save.click();
      await expect.element(evidence.getByText("Reported test outcome")).toBeVisible();
      await evidence.getByRole("button", { name: "Correct entry #10" }).click();
      await evidence
        .getByRole("textbox", { name: "Correction to entry #10" })
        .fill("Revised outcome");
      await save.click();
      await expect.element(evidence.getByText("Corrects entry #10")).toBeVisible();
      await expect.element(evidence.getByText("Corrected by entry #11")).toBeVisible();
      await expect
        .element(evidence.getByRole("button", { name: "Correct entry #10" }))
        .not.toBeInTheDocument();
      await expect.element(evidence.getByText("Reported test outcome")).toBeVisible();
      expect(fixture.evidenceIds).toHaveLength(3);
      expect(fixture.evidenceIds[0]).toBe(fixture.evidenceIds[1]);
      expect(fixture.evidenceIds[2]).not.toBe(fixture.evidenceIds[1]);
      expect(fixture.commands.at(-1)).toEqual({
        type: "group.add-evidence",
        groupId: fixture.firstId,
        initiativeId: fixture.initiativeId,
        completionSequence: 4,
        report: {
          kind: "other",
          summary: "Revised outcome",
          revision: "build-27",
          destination: "Review laptop",
          correctsSequence: 10,
        },
      });
      await report.getByRole("button", { name: "Earlier completion" }).click();
      await report.getByRole("button", { name: "Evidence", exact: true }).click();
      await expect.element(evidence.getByText("No evidence reported.")).toBeVisible();
      expect(fixture.loadHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({
          initiativeId: fixture.initiativeId,
          evidenceFor: { goalId: fixture.firstId, completionSequence: 2 },
        }),
      );
    });
  }),
);

it.effect("skips sparse pages when returning to the newer completion", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ completed: true, repeated: "sparse" });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await openTab("First goal", "Evidence");
      await page.getByRole("button", { name: "Completion report", exact: true }).click();
      const report = page.getByRole("region", { name: "Completion report" });
      const more = report.getByRole("button", { name: "Search older history" });
      await more.click();
      await expect.element(report.getByText("No completion found on this page.")).toBeVisible();
      await expect.element(more).toHaveFocus();
      await more.click();
      await expect.element(report.getByText("Original report")).toBeVisible();
      await report.getByRole("button", { name: "Newer completion" }).click();
      await expect.element(report.getByText(/The new navigation is ready/)).toBeVisible();
    });
  }),
);

it.effect("finds finished goals by note, linked ticket and assigned session in the popup", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      completed: true,
      tickets: true,
      assigned: [{ goal: "first", status: "completed" }],
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const goals = page.getByRole("region", { name: "Arc goals" });
      const search = goals.getByRole("searchbox", { name: "Search arcs and goals" });
      for (const value of ["bw-2", "FOLLOW-UP NOTE", "worker 0"]) {
        await search.fill(value);
        await expect.element(goals.getByRole("button", { name: /^First goal/ })).toBeVisible();
        await expect
          .element(goals.getByRole("button", { name: /^Other goal/ }))
          .not.toBeInTheDocument();
      }
      expect(fixture.loadHistory).not.toHaveBeenCalled();
    });
  }),
);

it.effect("recovers the completion note from older history in Arc and Goals", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ completed: true });
    yield* Effect.promise(async () => {
      await using app = await openApp(fixture.goalUrl(fixture.firstId));
      // Nothing reads the history until it is asked for.
      expect(fixture.loadHistory).not.toHaveBeenCalled();
      await openTab("First goal", "Evidence");
      const disclosure = page.getByRole("button", { name: "Completion report", exact: true });
      await expect.element(disclosure).toBeVisible();
      await disclosure.click();

      const report = page.getByRole("region", { name: "Completion report" });
      await expect.element(report.getByText(laterNote)).not.toBeInTheDocument();
      await report.getByRole("button", { name: "Search older history" }).click();
      await expect.element(report.getByRole("link", { name: "Helper thread" })).toBeVisible();
      await expect.element(report.getByText("Reported outcome")).toBeVisible();
      await report.getByText("Recorded facts", { exact: true }).click();
      await expect.element(report.getByText("History event 1")).toBeVisible();
      expect(report.element().querySelector("time")?.dateTime).toBe(confirmedAt);
      using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
      await report.getByRole("button", { name: "Copy report", exact: true }).click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(completedNote));

      await app.appRouter.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId: fixture.lead.id },
        search: { focusGoal: fixture.firstId },
      });
      const strip = page.getByRole("region", { name: "Arc goals" });
      await openTab("First goal", "Evidence", strip);
      await strip.getByRole("button", { name: "Completion report", exact: true }).click();
      await report.getByRole("button", { name: "Search older history" }).click();
      await expect.element(report.getByRole("link", { name: "Helper thread" })).toBeVisible();
      await goalAction("First goal", "Reopen");
      await expect.element(strip.getByRole("button", { name: "Past completion" })).toBeVisible();
      await expect
        .element(report.getByText("The new navigation is ready.", { exact: false }))
        .toBeVisible();
      await report.getByRole("link", { name: "Helper thread" }).click();
      await expect
        .poll(() => app.appRouter.state.location.pathname)
        .toBe(`/${ENVIRONMENT_ID}/helper`);
    });
  }),
);

it.effect("renders read-only initiative history with the shared UTC preference and actor", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationOperateScope),
    });
    yield* Effect.promise(async () => {
      const previousUtc = useSideToolPreferences.getState().utc;
      using _utc = {
        [Symbol.dispose]: () => useSideToolPreferences.getState().setUtc(previousUtc),
      };
      useSideToolPreferences.getState().setUtc(false);
      await using _app = await openApp(fixture.pageUrl);
      await expect.element(arcRow("Improve navigation"), { timeout: 5000 }).toBeVisible();
      await openArcSummary();
      await expect.element(page.getByRole("button", { name: "Add goal" })).not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Arc actions" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("textbox", { name: "Objective" }))
        .not.toBeInTheDocument();
      await expect.element(page.getByText("No objective yet.")).toBeVisible();
      await expect
        .element(page.getByRole("combobox", { name: "Arc status" }))
        .not.toBeInTheDocument();
      await openMore("Improve navigation", "Tracker links");
      await expect
        .element(page.getByRole("button", { name: "Add tracker link" }))
        .not.toBeInTheDocument();
      await openMore("Improve navigation", "History");
      const history = page.getByRole("region", { name: "More about Improve navigation" });
      await expect.element(history.getByText("Helper thread", { exact: true })).toBeVisible();
      await history.getByRole("button", { name: "UTC" }).click();
      expect(useSideToolPreferences.getState().utc).toBe(true);
      await history.getByRole("button", { name: "Older" }).click();
      await expect.element(history.getByText("System", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "All arcs" }).click();
      await arcRow("First goal").click();
      using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
      await page.getByRole("button", { name: "Actions for First goal" }).click();
      await expect.element(page.getByRole("menuitem", { name: "Edit" })).not.toBeInTheDocument();
      await page.getByRole("menuitem", { name: "Copy name", exact: true }).click();
      await expect.element(page.getByText("Copied goal name")).toBeVisible();
      expect(writeText).toHaveBeenCalledWith("First goal");
    });
  }),
);

it.effect("attaches a hosting-machine Markdown path and detaches its link", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    const attach = vi.fn((input: GroupAttachExternalDocumentInput) =>
      Effect.gen(function* () {
        expect(input.path).toBe("~/private/Synthetic.md");
        return yield* fixture.dispatchGroup({
          commandId: input.commandId,
          commands: [
            {
              type: "group.attach-document",
              groupId: input.groupId,
              linkId: input.linkId,
              choice: "reference",
              source: {
                kind: "external-reference",
                environmentId: ENVIRONMENT_ID,
                projectId: PROJECT_ID,
                id: "bdfb3edb-9fc3-43a5-8bdf-3e6f4099b806",
                label: "Synthetic.md",
              },
            },
          ],
        });
      }),
    );
    using _external = answerRpc(WS_METHODS.groupsAttachExternalDocument, attach);
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await openTab("First goal", "Documents");
      const documents = page.getByRole("region", { name: "First goal documents" });
      await documents.getByRole("button", { name: "Add document" }).click();
      await documents
        .getByRole("textbox", { name: "Markdown path" })
        .fill("~/private/Synthetic.md");
      await expect
        .element(documents.getByText(/External file on the hosting machine/))
        .toBeVisible();
      await documents.getByRole("button", { name: "Attach" }).click();
      await expect.element(documents.getByText("Synthetic.md", { exact: true })).toBeVisible();
      await expect.element(documents.getByText(/private\//)).not.toBeInTheDocument();
      await documents.getByRole("button", { name: "Manage Synthetic.md" }).click();
      await page.getByRole("menuitem", { name: "Detach Synthetic.md" }).click();
      await expect
        .element(documents.getByText("Synthetic.md", { exact: true }))
        .not.toBeInTheDocument();
      expect(attach).toHaveBeenCalledTimes(1);
    });
  }),
);

it.effect("attaches a project document and detaches its link", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await openTab("First goal", "Documents");
      const documents = page.getByRole("region", { name: "First goal documents" });
      await documents.getByRole("button", { name: "Add document" }).click();
      const path = documents.getByRole("textbox", { name: "Markdown path" });
      await path.fill("/docs/design.txt");
      await expect.element(documents.getByRole("button", { name: "Attach" })).toBeDisabled();
      await path.fill("docs/design.md");
      await documents.getByRole("button", { name: "Attach" }).click();
      const document = documents.getByText("docs/design.md", { exact: true });
      await expect.element(document).toBeVisible();
      await documents.getByRole("button", { name: "Manage docs/design.md" }).click();
      await page.getByRole("menuitem", { name: "Pin full text for docs/design.md" }).click();
      await documents.getByRole("button", { name: "Manage docs/design.md" }).click();
      await page.getByRole("menuitem", { name: "Unpin full text for docs/design.md" }).click();
      await documents.getByRole("button", { name: "Manage docs/design.md" }).click();
      await page.getByRole("menuitem", { name: "Full text", exact: true }).click();
      await expect.element(documents.getByText(/Your choice · Full text/)).toBeVisible();
      await documents.getByRole("button", { name: "Manage docs/design.md" }).click();
      await page.getByRole("menuitem", { name: "Detach docs/design.md" }).click();
      await expect.element(document).not.toBeInTheDocument();
      expect(fixture.commands.map(({ type }) => type)).toEqual([
        "group.attach-document",
        "group.set-document-loading",
        "group.set-document-loading",
        "group.set-document-loading",
        "group.detach-document",
      ]);
      expect(fixture.commands.slice(1)).toMatchObject([
        { expectedRevision: 1, choice: "reference", userPinned: true },
        { expectedRevision: 2, choice: "reference", userPinned: false },
        { expectedRevision: 3, choice: "full" },
        { expectedRevision: 4 },
      ]);
    });
  }),
);

it.effect(
  "adds tracker links with or without a URL, removes them, and marks invalid fields inline",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup();
      yield* Effect.promise(async () => {
        await using _app = await openApp(fixture.pageUrl);
        await openArcSummary();
        await openMore("Improve navigation", "Tracker links");
        await page.getByRole("button", { name: "Add tracker link" }).click();
        const dialog = page.getByRole("dialog", { name: "Add tracker link" });
        const tracker = dialog.getByLabelText("Tracker", { exact: true });
        await expect.element(tracker).toBeVisible();
        expect(
          tracker.element().getBoundingClientRect().left -
            dialog.element().getBoundingClientRect().left,
        ).toBeGreaterThanOrEqual(16);
        await expect.element(dialog.getByRole("combobox", { name: "Link type" })).toBeVisible();
        await dialog.getByRole("button", { name: "Add link" }).click();
        const key = dialog.getByLabelText("Key", { exact: true });
        await expect.element(tracker).toHaveAccessibleDescription("Enter the tracker's name.");
        await expect.element(key).toHaveAccessibleDescription("Enter the record's key.");
        await tracker.fill("Example Tracker");
        await key.fill("TASK-7");
        const urlField = dialog.getByLabelText("URL (optional)", { exact: true });
        await urlField.fill("ftp://tracker.example/task-7");
        await dialog.getByRole("button", { name: "Add link" }).click();
        await expect.element(urlField).toHaveAttribute("aria-invalid", "true");
        await expect
          .element(urlField)
          .toHaveAccessibleDescription("Enter an HTTP or HTTPS URL, or leave it empty.");
        expect(fixture.commands).toEqual([]);
        const url = "https://tracker.example/task-7";
        await urlField.fill(url);
        await dialog.getByRole("button", { name: "Add link" }).click();
        const link = page.getByRole("link", { name: "TASK-7" });
        await expect.element(link).toHaveAttribute("href", url);
        await page.getByRole("button", { name: "Remove tracker link TASK-7" }).click();
        await expect.element(link).not.toBeInTheDocument();
        await page.getByRole("button", { name: "Add tracker link" }).click();
        await dialog.getByLabelText("Tracker", { exact: true }).fill("bitwing");
        await dialog.getByLabelText("Key", { exact: true }).fill("BW-123");
        await dialog.getByRole("button", { name: "Add link" }).click();
        await expect.element(page.getByText("BW-123", { exact: true })).toBeVisible();
        expect(fixture.commands.map(({ type }) => type)).toEqual([
          "group.add-tracker-link",
          "group.remove-tracker-link",
          "group.add-tracker-link",
        ]);
        expect(fixture.commands.at(-1)).not.toHaveProperty("link.url");
      });
    }),
);

it.effect(
  "sums an arc up without its goals, with its threads as peers and the rest behind More",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ wider: true, requests: true, completed: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(fixture.pageUrl);
        await openArcSummary();
        const summary = arcPage().getByRole("article", { name: "Improve navigation" });
        await expect.element(summary.getByText("1 of 2 goals done")).toBeVisible();
        await userEvent.click(summary.getByRole("button", { name: "Show the last changes" }));
        const changes = summary.getByRole("list", { name: "Latest changes" });
        await expect
          .element(changes.getByText(/^New note: Follow-up note added later/))
          .toBeVisible();
        expect(changes.getByRole("listitem").elements().length).toBeLessThanOrEqual(5);
        // Beside the list, what goals ask is the other side's. No goal shows a question about the
        // arc itself, so its summary does.
        await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
        await expect.element(arcRow("First goal")).toBeVisible();
        await expect
          .element(summary.getByRole("heading", { name: "Needs you" }))
          .not.toBeInTheDocument();
        await expect
          .element(summary.getByRole("button", { name: "Answer: Which callback host?" }))
          .not.toBeInTheDocument();
        await expect
          .element(summary.getByRole("button", { name: "Answer: Which release train?" }))
          .toBeVisible();

        await openMore("Improve navigation", "Threads", summary);
        const more = summary.getByRole("region", { name: "More about Improve navigation" });
        await expect.element(more.getByRole("link", { name: "Helper thread" })).toBeVisible();
        await expect.element(more.getByRole("link", { name: "Lead thread" })).toBeVisible();
        expect(more.getByText("lead", { exact: true }).query()).toBeNull();
        await expect
          .element(more.getByRole("link", { name: "Open thread" }))
          .not.toBeInTheDocument();
        await more.getByRole("button", { name: "Show 1 settled" }).click();
        await expect.element(more.getByRole("link", { name: "Open thread" })).toBeVisible();
        await openMore("Improve navigation", "Related arcs", summary);
        await expect.element(more.getByText("shares 1 thread")).toBeVisible();
        await more.getByRole("button", { name: "Related work" }).click();
        await expect.element(arcHeading("Related work")).toBeVisible();
      });
    }),
);

it.effect("says first what an arc waits on where its goals are not beside it", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true, crowded: true });
    yield* fixture
      .dispatchGroup({
        commands: [
          {
            type: "group.set-status",
            groupId: fixture.otherId,
            status: "blocked",
            reason: "The store has not approved it.",
          },
        ],
      } as never)
      .pipe(Effect.orDie);
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await openArcSummary();
      const summary = arcPage().getByRole("article", { name: "Improve navigation" });
      const needs = summary.getByRole("list", { name: "Needs you" });
      const answer = (question: string) =>
        needs.getByRole("button", { name: `Answer: ${question}` });
      await expect.element(answer("Which release train?")).toBeVisible();
      const blocked = summary.getByRole("list", { name: "Blocked" });
      await expect.element(blocked.getByText("The store has not approved it.")).toBeVisible();
      const top = (locator: { element(): Element }) =>
        locator.element().getBoundingClientRect().top;
      expect(top(needs)).toBeLessThan(top(blocked));
      expect(top(blocked)).toBeLessThan(
        top(summary.getByRole("heading", { name: "Nothing has happened in the last 24 hours." })),
      );
      expect(needs.getByRole("listitem").elements()).toHaveLength(3);
      await summary.getByRole("button", { name: /^Show all \d+$/ }).click();
      await expect.element(answer("Which release?")).toBeVisible();

      // An answered question fades where it is, so that nothing slides under the pointer.
      const next = answer("Which sign-in page?");
      await next.hover();
      const before = top(next);
      const { shell } = fixture.helper;
      const waiting = shell!.waiting!.filter(({ ref }) => ref !== "Q1");
      const waitingCounts = { ...shell!.waitingCounts!, question: 3 };
      await emitThreadShell({ ...fixture.helper, shell: { ...shell, waiting, waitingCounts } });
      const answered = needs.getByRole("listitem").filter({ hasText: "Which callback host?" });
      await expect.element(answered).toHaveAttribute("inert");
      expect(top(next)).toBe(before);
      await arcPage().getByRole("button", { name: "All arcs" }).hover();
      await expect.element(answered).not.toBeInTheDocument();

      await blocked.getByRole("button", { name: "Other goal" }).click();
      await expect.element(arcHeading("Other goal")).toBeVisible();
    });
  }),
);

it.effect("lists only the goals that need the user, on the arc page and above the composer", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true, nested: true });
    const choose = async (within: Pick<typeof page, "getByRole">, option: string) => {
      await within.getByRole("combobox", { name: "Filter by status" }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await expect.element(arcRow("Sub B")).toBeVisible();
      await choose(arcPage(), "Needs you");
      await expect.element(arcRow("Sub B")).not.toBeInTheDocument();
      await expect.element(arcRow("First goal")).toBeVisible();
      await expect.element(arcRow("Other goal")).toBeVisible();
      await choose(arcPage(), "All statuses");
      await expect.element(arcRow("Sub B")).toBeVisible();
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const strip = page.getByRole("region", { name: "Arc goals" });
      await choose(strip, "Needs you");
      await expect.element(goalLine("Other goal")).toBeVisible();
      await expect.element(strip.getByText("Sub B")).not.toBeInTheDocument();
    });
  }),
);

it.effect("names a failed check at the top of a goal and counts it on Evidence", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ failing: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      const goal = page.getByRole("article", { name: "First goal" });
      const evidence = goal.getByRole("tab", { name: /^Evidence\s*2 failed$/ });
      await expect.element(evidence).toHaveAttribute("aria-selected", "false");
      await goal.getByRole("button", { name: /^Check failed: Opens on a phone/ }).click();
      await expect.element(evidence).toHaveAttribute("aria-selected", "true");
      await expect.element(goal.getByRole("list", { name: "Checks" })).toBeVisible();
    });
  }),
);

it.effect("says who confirmed a goal and confirms a stale one", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ confirmed: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.otherId));
      const goal = (name: string) => arcPage().getByRole("article", { name, exact: true });
      const other = goal("Other goal");
      await expect.element(arcHeading("Other goal")).toBeVisible();
      await expect.element(other.getByText(/^Confirmed .* by Helper thread$/)).toBeVisible();
      await expect.element(other.getByRole("link", { name: "Helper thread" })).toBeVisible();
      expect(other.getByLabelText("Stale goal").query()).toBeNull();

      await page.getByRole("button", { name: "All arcs" }).click();
      await arcRow("First goal").click();
      const first = goal("First goal");
      await expect.element(first.getByLabelText("Stale goal")).toBeVisible();
      await expect.element(first.getByText(/^Updated /)).toBeVisible();
      await first.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect.element(first.getByText(/confirmed .* by you$/)).toBeVisible();
      expect(first.getByLabelText("Stale goal").query()).toBeNull();
      expect(first.getByRole("button", { name: "Confirm", exact: true }).query()).toBeNull();
      expect(fixture.commands).toEqual([{ type: "group.confirm", groupId: fixture.firstId }]);
    });
  }),
);

it.effect(
  "offers to close an arc without tickets once its goals are finished, and again after a reopen",
  () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(setup());
      yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
      yield* Effect.promise(async () => {
        await openArcSummary();
        const banner = page.getByRole("status").filter({ hasText: "Close this arc?" });
        const summary = arcPage().getByRole("button", { name: "Improve navigation", exact: true });
        const act = async (goal: string, action: string) => {
          await page.getByRole("button", { name: "All arcs" }).click();
          await arcRow(goal).click();
          await goalAction(goal, action);
          await summary.click();
          await expect.element(arcHeading("Improve navigation")).toBeVisible();
        };
        await act("First goal", "Mark done");
        await expect.element(banner).not.toBeInTheDocument();
        await act("Other goal", "Drop");
        await expect
          .element(banner.getByText("Every goal is finished. Close this arc?"))
          .toBeVisible();
        await banner.getByRole("button", { name: "Not yet" }).click();
        await expect.element(banner).not.toBeInTheDocument();
        await act("Other goal", "Reopen");
        await expect.element(banner).not.toBeInTheDocument();
        await act("Other goal", "Drop");
        await expect.element(banner).toBeVisible();
        expect(fixture.ticketStates).not.toHaveBeenCalled();
      });
    }),
);

it.effect(
  "offers to close once every ticket and goal is done, until Not yet, a new link or a reopen",
  () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(setup({ tickets: true }));
      fixture.doneTickets.add("BW-1");
      yield* Effect.acquireDisposable(Effect.promise(() => openApp(fixture.pageUrl)));
      yield* Effect.promise(async () => {
        await openArcSummary();
        await expect
          .element(page.getByText("Nothing has happened in the last 24 hours."))
          .toBeVisible();
      });
      fixture.doneTickets.add("BW-2");
      yield* fixture.bump;
      yield* Effect.promise(async () => {
        const summary = arcPage().getByRole("button", { name: "Improve navigation", exact: true });
        for (const [goal, action] of [
          ["First goal", "Mark done"],
          ["Other goal", "Drop"],
        ] as const) {
          await page.getByRole("button", { name: "All arcs" }).click();
          await arcRow(goal).click();
          // The tracker is asked only once every goal is finished, as the offer needs that first.
          expect(fixture.ticketStates).not.toHaveBeenCalled();
          await goalAction(goal, action);
          await summary.click();
          await expect.element(arcHeading("Improve navigation")).toBeVisible();
        }
        const banner = page.getByRole("status").filter({ hasText: "Close this arc?" });
        await expect
          .element(banner.getByText("All 2 linked tickets are done. Close this arc?"))
          .toBeVisible();
        await banner.getByRole("button", { name: "Not yet" }).click();
        await expect.element(banner).not.toBeInTheDocument();
      });
      const reads = fixture.ticketStates.mock.calls.length;
      fixture.doneTickets.delete("BW-2");
      yield* fixture.bump;
      yield* Effect.promise(() =>
        expect.poll(() => fixture.ticketStates.mock.calls.length).toBeGreaterThan(reads),
      );
      fixture.doneTickets.add("BW-2");
      yield* fixture.bump;
      yield* Effect.promise(async () => {
        const banner = page.getByRole("status").filter({ hasText: "Close this arc?" });
        await expect.element(banner).toBeVisible();
        await banner.getByRole("button", { name: "Not yet" }).click();
        await expect.element(banner).not.toBeInTheDocument();
      });
      yield* fixture.bump;
      fixture.doneTickets.add("BW-3");
      yield* Effect.promise(async () => {
        await openMore("Improve navigation", "Tracker links");
        await page.getByRole("button", { name: "Add tracker link" }).click();
        const dialog = page.getByRole("dialog", { name: "Add tracker link" });
        await dialog.getByLabelText("Tracker").fill("bitwing");
        await dialog.getByLabelText("Key").fill("BW-3");
        await dialog.getByLabelText("URL (optional)").fill("https://tracker.example/BW-3");
        await dialog.getByRole("button", { name: "Add link" }).click();
        const banner = page.getByRole("status").filter({ hasText: "Close this arc?" });
        await expect.element(banner.getByText(/^All 3 linked tickets are done/)).toBeVisible();
        fixture.refusal.next = true;
        await banner.getByRole("button", { name: "Close arc" }).click();
        await expect.element(banner.getByRole("alert")).toBeVisible();
        await banner.getByRole("button", { name: "Close arc" }).click();
        await expect.element(page.getByRole("button", { name: "Reopen arc" })).toBeVisible();
        await expect.element(banner).not.toBeInTheDocument();
        expect(fixture.commands.at(-1)).toEqual({
          type: "group.set-status",
          groupId: fixture.initiativeId,
          status: "done",
        });
      });
    }),
);

it.effect("keeps a tagged goal's name selectable apart from its summary on a narrow strip", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await page.viewport(420, 800);
      await goalsButton().click();
      const line = goalLine("First goal");
      await expect.element(line).toHaveAccessibleName("First goal, Needs you: 1 question");
      const row = await goalRow("First goal");
      const summary = row.getByRole("button", { name: /^Q1 Which callback host\?/ });
      await expect.element(summary).toBeVisible();
      const name = [...row.element().querySelectorAll("span")].find(
        (span) => span.firstChild instanceof Text && span.firstChild.textContent === "First goal",
      )!;
      const rowBox = row.element().getBoundingClientRect();
      expect(rowBox.height).toBeLessThanOrEqual(32);
      expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(
        summary.element().getBoundingClientRect().left,
      );
      expect(line.element().getBoundingClientRect().right).toBeLessThanOrEqual(rowBox.right);
      const { height } = name.getBoundingClientRect();
      await userEvent.dragAndDrop(name, summary.element(), {
        sourcePosition: { x: 1, y: height / 2 },
        targetPosition: { x: 4, y: height / 2 },
      });
      expect(window.getSelection()?.toString().trim()).toBe("First goal");
      await expect.element(line).toHaveAttribute("aria-expanded", "false");
      window.getSelection()?.removeAllRanges();
    });
  }),
);

it.effect(
  "marks a stale goal in the arc list, and not one confirmed since the arc's activity",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ confirmed: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(fixture.pageUrl);
        const first = arcRow("First goal");
        await expect.element(first).toHaveAccessibleName(/, stale\b/);
        await expect.element(arcRow("Other goal")).not.toHaveAccessibleName(/stale/);
        const mark = first.element().querySelector("svg.lucide-clock")!;
        await userEvent.hover(mark.parentElement!);
        await expect
          .element(page.getByText("Not confirmed for 24 hours while the arc had activity"))
          .toBeVisible();
        expect(arcRow("Other goal").element().querySelector("svg.lucide-clock")).toBeNull();
      });
    }),
);

it.effect("names the approval a helper's helper waits on before the goal's questions", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ approval: true, requests: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.pageUrl);
      await expect
        .element(arcRow("First goal"))
        .toHaveAccessibleDescription("Deployer wants your approval +2");
      await arcRow("First goal")
        .getByRole("button", { name: "Deployer wants your approval +2" })
        .click();
      await expect
        .poll(() => document.activeElement?.id, { timeout: 5000 })
        .toBe("pending-approval-deploy-request");
    });
  }),
);

it.effect("says once that the user stopped the arc, in its row or else in the heading", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ secondLead: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const goals = page.getByRole("region", { name: "Arc goals" });
      const said = goals.getByText("Stopped by you", { exact: true });
      await expect.element(goals.getByRole("list", { name: "Arcs" })).toBeVisible();
      expect(said.elements()).toHaveLength(0);
      await emitThreadShell({
        ...fixture.lead,
        shell: {
          ...("shell" in fixture.lead ? fixture.lead.shell : {}),
          status: "interrupted",
          latestRunStoppedByUserAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
        },
      });
      // The lead leads both arcs, so each row says it.
      const rows = goals.getByRole("list", { name: "Arcs" }).getByText("Stopped by you");
      await vi.waitFor(() => expect(rows.elements()).toHaveLength(2));
      expect(said.elements()).toHaveLength(2);
      await goals.getByRole("button", { name: "Recent goals", exact: true }).click();
      await expect.element(rows).not.toBeInTheDocument();
      await expect.element(said).toBeVisible();
      await goals.getByRole("button", { name: "By arc", exact: true }).click();
      await vi.waitFor(() => expect(said.elements()).toHaveLength(2));
    });
  }),
);

it.effect("opens the approval that a closed goal's line names, also a second time", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ approval: true, requests: true });
    yield* Effect.promise(async () => {
      const lead = `/${ENVIRONMENT_ID}/${fixture.lead.id}`;
      await using app = await openApp(lead);
      const open = async () => {
        const row = await goalRow("First goal");
        await row.getByRole("button", { name: "Deployer wants your approval +2" }).click();
        await expect
          .poll(() => document.activeElement?.id, { timeout: 5000 })
          .toBe("pending-approval-deploy-request");
      };
      await goalsButton().click();
      await open();
      // The goals are still unfolded there.
      await act(() => app.appRouter.navigate({ to: lead }));
      // Its thread is in memory now, so the card takes focus before the message box would.
      await open();
      await userEvent.keyboard("{Tab}");
      const card = document.getElementById("pending-approval-deploy-request");
      expect(card?.contains(document.activeElement)).toBe(true);
    });
  }),
);

it.effect("counts, lists first and opens the exact approval a helper's helper waits on", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ approval: true, requests: true });
    yield* Effect.promise(async () => {
      await using app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      const strip = page.getByRole("region", { name: "Arc goals" });
      await goalsButton().click();
      await expect
        .element(
          strip.getByText("1 thread waiting on you · 1 task for you · 1 question", { exact: true }),
        )
        .toBeVisible();
      await goalLine("Other goal").click();
      await openTab("Other goal", "Evidence", strip);
      // A check marked in progress stays still while no thread works on its goal.
      await expect.element(strip.getByRole("img", { name: "In progress" })).toBeVisible();
      await goalLine("First goal").click();
      const actions = strip.getByRole("button", { name: /^(Review|Answer): / });
      await expect.poll(() => actions.elements().length).toBe(2);
      expect(actions.elements()[0]!.getAttribute("aria-label")).toBe(
        "Review: Deployer wants your approval",
      );
      // Now and You both name the thread, each with its symbol.
      const named = strip
        .getByText("Deployer wants your approval", { exact: true })
        .elements()
        .filter((element) => element.closest("dl"));
      expect(named.map((element) => element.querySelector("svg") !== null)).toEqual([true, true]);
      await actions.first().click();
      await expect
        .poll(() => document.activeElement?.id, { timeout: 5000 })
        .toBe("pending-approval-deploy-request");
      expect(app.appRouter.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
    });
  }),
);

it.effect("walks a goal's tabs by keyboard and keeps withdrawn decisions", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      withdrawn: true,
      scopes: [AuthOrchestrationReadScope],
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(
        `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`,
      );
      const strip = page.getByRole("region", { name: "Arc goals" });
      await openTab("First goal", "Phases", strip);
      await userEvent.keyboard("{ArrowRight}");
      await expect.element(strip.getByRole("tab", { name: /^Decisions/ })).toHaveFocus();
      await expect.element(strip.getByText("Ship on Friday")).toBeVisible();
      await userEvent.keyboard("{End}");
      await expect.element(strip.getByText("Ship on Friday")).not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      await expect.element(strip).not.toBeInTheDocument();
    });
  }),
);

const emptyWorkspace = {
  revision: 1,
  items: [],
  artifacts: [],
  summaryNotes: "",
  childPreamble: "",
  updatedAt: null,
};
const fullQuestion: ThreadQuestion = {
  id: "key-Q1",
  prompt: "Which callback host should the sign-in page use while we test the new release?",
  options: [
    { id: "staging", label: "The staging host", description: "" },
    { id: "live", label: "The live host", description: "" },
  ],
  recommendedOptionIds: ["staging"],
  multiSelect: false,
  state: "open",
  createdAt: timestamp,
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
};

it.effect("opens a question once, on its card in the chat, with the arc still beside it", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true });
    using _questions = answerRpc(WS_METHODS.threadWorkspaceGet, ({ threadId }) =>
      Effect.succeed<ThreadWorkspace>({
        ...emptyWorkspace,
        threadId,
        questions: threadId === fixture.helper.id ? [{ ...fullQuestion, id: "Q1" }] : [],
      }),
    );
    setFakeServerSettings({ waitingCardsEnabled: true });
    yield* Effect.promise(async () => {
      await using app = await openApp(
        `${fixture.goalUrl(fixture.firstId)}&returnEnvironment=${ENVIRONMENT_ID}&returnThread=${fixture.lead.id}`,
      );
      const { shell } = fixture.helper;
      await expect.element(arcPage().getByRole("button", { name: /^Answer: / })).toBeVisible();
      // As a server sends them, a question's key is its number in the thread.
      const waiting = shell!.waiting!.map((item) => ({ ...item, key: item.ref }));
      await emitThreadShell({ ...fixture.helper, shell: { ...shell, waiting } });
      await arcPage()
        .getByRole("button", { name: /^Answer: / })
        .click();
      await expect.poll(() => app.appRouter.state.location.pathname).toContain(fixture.helper.id);
      await expect
        .element(page.getByRole("heading", { name: fullQuestion.prompt }))
        .toBeInViewport();
      expect(document.querySelector("[data-waiting-row]")).toBeNull();
      await expect.element(arcHeading("First goal")).toBeVisible();
    });
  }),
);

it.effect("names a goal's arc on its thread, which was never added to the arc itself", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true });
    // A helper given a goal joins only that goal, not its arc.
    yield* fixture
      .dispatchGroup({
        commands: [
          {
            type: "membership.remove",
            groupId: fixture.initiativeId,
            threadId: fixture.helper.id,
          },
        ],
      } as never)
      .pipe(Effect.orDie);
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.helper.id}`);
      const chip = page.getByRole("banner").getByRole("button", { name: "Improve navigation" });
      await chip.click();
      await expect
        .element(page.getByRole("menuitem", { name: "Add to Improve navigation" }))
        .not.toBeInTheDocument();
      await page.getByRole("menuitem", { name: "Improve navigation / First goal" }).click();
      await expect.element(arcHeading("First goal")).toBeVisible();
    });
  }),
);

it.effect("names each goal's tagged questions and opens that exact Waiting row", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true });
    using _questions = answerRpc(WS_METHODS.threadWorkspaceGet, ({ threadId }) =>
      Effect.succeed<ThreadWorkspace>({
        ...emptyWorkspace,
        threadId,
        questions: threadId === fixture.helper.id ? [fullQuestion] : [],
      }),
    );
    using _closePanel = {
      [Symbol.dispose]: () => useToolSidebarStore.getState().dispatch({ type: "close" }),
    };
    yield* Effect.promise(async () => {
      await using app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      const strip = page.getByRole("region", { name: "Arc goals" });
      await goalsButton().click();
      await expect
        .element(strip.getByText("1 task for you · 1 question", { exact: true }))
        .toBeVisible();
      await expect.element(strip.getByText("1 marked", { exact: true })).toBeVisible();

      const first = await goalRow("First goal");
      await expect
        .element(first.getByRole("button", { name: "Q1 Which callback host? +1" }))
        .toBeVisible();
      const other = await goalRow("Other goal");
      await expect
        .element(other.getByText("Marked needs you · no question tagged", { exact: true }))
        .toBeVisible();
      expect(other.element().querySelector('[data-slot="badge"]')).toBeNull();
      await expect.element(strip.getByText(/Which release train/)).not.toBeInTheDocument();
      await expect.element(strip.getByText(/An untagged question/)).not.toBeInTheDocument();
      await expect.element(strip.getByText(/Revoke the old token/)).not.toBeInTheDocument();

      await other.click();
      await expect
        .element(strip.getByText(/Marked as needing you, without saying why/))
        .toBeVisible();
      await strip.getByRole("button", { name: "Clear the needs-you mark on Other goal" }).click();
      expect(fixture.commands).toContainEqual({
        type: "group.set-status",
        groupId: fixture.otherId,
        status: null,
      });

      await first.click();
      // The list holds a question's first words; its thread holds the rest and the suggestion.
      await expect.element(strip.getByText(/Suggested: The staging host/)).toBeVisible();
      await strip.getByRole("button", { name: `Answer: ${fullQuestion.prompt}` }).click();
      await expect
        .poll(() => app.appRouter.state.location.pathname)
        .toBe(`/${ENVIRONMENT_ID}/${fixture.helper.id}`);
      const key = `${ENVIRONMENT_ID}:${fixture.helper.id}:questions:key-Q1`;
      expect(useWaitingToolStore.getState()).toMatchObject({ tab: "questions", openKey: key });
      await expect
        .poll(() =>
          [...document.querySelectorAll('[data-waiting-row][aria-expanded="true"]')].map((row) =>
            row.getAttribute("data-waiting-row"),
          ),
        )
        .toEqual([key]);
    });
  }),
);

it.effect("switches the area above the composer between goals and this thread's questions", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      const thread = { environmentId: ENVIRONMENT_ID, threadId: fixture.lead.id };
      act(() => useComposerDraftStore.getState().setPrompt(thread, "Draft in progress"));
      const goals = page.getByRole("region", { name: "Arc goals" });
      const questions = page.getByRole("button", { name: "Questions: 1 question" });
      await expect.element(questions).toBeVisible();
      expect(goalsButton().element().closest("[data-composer-local-controls]")).not.toBeNull();
      expect(questions.element().closest("[data-composer-local-controls]")).not.toBeNull();

      await goalsButton().click();
      await expect.element(goalLine("First goal")).toBeVisible();
      await questions.click();
      await expect.element(goals).not.toBeInTheDocument();
      await expect.element(goalsButton()).toHaveAttribute("aria-expanded", "false");
      await expect
        .element(
          page
            .getByRole("region", { name: "Questions in this thread" })
            .getByRole("button", { name: /^Q7: Which release train\?/ }),
        )
        .toBeVisible();
      await goalsButton().click();
      await expect.element(goalLine("First goal")).toBeVisible();
      await expect
        .element(page.getByRole("region", { name: "Questions in this thread" }))
        .not.toBeInTheDocument();
      expect(useComposerDraftStore.getState().getComposerDraft(thread)?.prompt).toBe(
        "Draft in progress",
      );
    });
  }),
);

async function stripGoalAction(name: string, action: string) {
  const line = goalLine(name);
  if (line.element().getAttribute("aria-expanded") !== "true") await line.click();
  await goalAction(name, action);
}

it.effect(
  "asks before finishing a goal whose last subgoal finished, until Not yet or a reopened one",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ nested: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(
          `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`,
        );
        const strip = page.getByRole("region", { name: "Arc goals" });
        const offer = strip.getByRole("status").filter({ hasText: "Finish First goal too?" });
        const finishCommands = () =>
          fixture.commands.filter(
            (command) =>
              command.type === "group.set-status" &&
              command.groupId === fixture.firstId &&
              command.status === "done",
          );
        await expect.element(goalLine("Sub B")).toBeVisible();
        await openTab("First goal", "Evidence", strip);
        await expect.element(strip.getByText("No checks yet · 1 of 2 parts done")).toBeVisible();
        await expect.element(strip.getByText("3 open goals", { exact: true })).toBeVisible();
        await expect.element(offer).not.toBeInTheDocument();

        await stripGoalAction("Sub B", "Mark done");
        await expect
          .element(offer.getByText("Both parts are done. Finish First goal too?"))
          .toBeVisible();
        expect(finishCommands()).toEqual([]);
        await expect.element(goalLine("First goal")).toBeVisible();

        // Keyboard: Not yet dismisses the offer for this settlement of the subgoals.
        (offer.getByRole("button", { name: "Not yet" }).element() as HTMLElement).focus();
        await userEvent.keyboard("{Enter}");
        await expect.element(offer).not.toBeInTheDocument();
        expect(finishCommands()).toEqual([]);

        // Reopening a subgoal withdraws the offer; settling it again asks again, naming the drop.
        await strip.getByRole("button", { name: "2 finished goals" }).click();
        await stripGoalAction("Sub B", "Reopen");
        await expect.element(strip.getByText("1/2 parts")).toBeVisible();
        await expect.element(offer).not.toBeInTheDocument();
        await stripGoalAction("Sub B", "Drop");
        await expect
          .element(
            offer.getByText("Its parts are settled: 1 done, 1 dropped. Finish First goal too?"),
          )
          .toBeVisible();
        expect(finishCommands()).toEqual([]);
      });
    }),
);

it.effect("waits for a subgoal's own subgoals, and finishes the goal only once confirmed", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ nested: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(
        `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`,
      );
      const strip = page.getByRole("region", { name: "Arc goals" });
      const offer = strip.getByRole("status").filter({ hasText: "Finish First goal too?" });
      const finishCommands = () =>
        fixture.commands.filter(
          (command) =>
            command.type === "group.set-status" &&
            command.groupId === fixture.firstId &&
            command.status === "done",
        );
      await stripGoalAction("Sub B", "Drop");
      await expect.element(offer).toBeVisible();

      const addSubgoal = async (parent: string, name: string) => {
        await stripGoalAction(parent, "Add part");
        const dialog = page.getByRole("dialog");
        await expect.element(dialog.getByText(`Under ${parent}`)).toBeVisible();
        await dialog.getByRole("textbox", { name: "Name" }).fill(name);
        await dialog.getByRole("button", { name: "Add part" }).click();
        await expect.element(goalLine(name)).toBeVisible();
      };
      await addSubgoal("First goal", "Sub C");
      await addSubgoal("Sub C", "Sub D");
      expect(fixture.commands).toContainEqual(
        expect.objectContaining({
          type: "group.create",
          kind: "goal",
          parentId: fixture.firstId,
        }),
      );
      // A finished child does not settle the parent while its own subgoal is still open.
      await stripGoalAction("Sub C", "Mark done");
      await expect.element(strip.getByText("2/4 parts · 1 dropped")).toBeVisible();
      await expect.element(offer).not.toBeInTheDocument();
      await stripGoalAction("Sub D", "Mark done");
      await expect
        .element(
          offer.getByText("Its parts are settled: 3 done, 1 dropped. Finish First goal too?"),
        )
        .toBeVisible();
      expect(finishCommands()).toEqual([]);

      (offer.getByRole("button", { name: "Finish goal" }).element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect.poll(finishCommands).toHaveLength(1);
      await expect.element(offer).not.toBeInTheDocument();
    });
  }),
);

it.effect(
  "keeps a deep open subgoal visible under dimmed finished ancestors in a narrow strip",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ deep: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(
          `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.subgoalIds.at(-1)}`,
        );
        await page.viewport(420, 800);
        const strip = page.getByRole("region", { name: "Arc goals" });
        const deepest = goalLine("Deepest open subgoal");
        await expect.element(deepest).toBeVisible();
        for (const name of ["First goal", "Level 1", "Level 4"])
          await expect.element(goalLine(name)).toHaveAccessibleName(/shown for its open parts/);
        await expect.element(strip.getByText("2 open goals", { exact: true })).toBeVisible();
        // Progress counts every level beneath a goal, so the open deepest subgoal still shows.
        await expect.element((await goalRow("First goal")).getByText("4/5 parts")).toBeVisible();
        await expect.element((await goalRow("Level 1")).getByText("3/4 parts")).toBeVisible();
        await expect.element(strip.getByRole("status")).not.toBeInTheDocument();
        const stripBox = strip.element().getBoundingClientRect();
        const rowBox = (await goalRow("Deepest open subgoal")).element().getBoundingClientRect();
        const level4 = (await goalRow("Level 4")).element().getBoundingClientRect();
        expect(rowBox.right).toBeLessThanOrEqual(stripBox.right);
        // Indent stops growing past four levels, so the deepest row keeps its name readable.
        expect(rowBox.left).toBe(level4.left);
        expect(rowBox.width).toBeGreaterThan(stripBox.width * 0.6);
      });
    }),
);

const statusCommands = (commands: ReadonlyArray<GroupCommand>) =>
  commands.map((command) =>
    command.type === "group.set-status" ? [command.status, command.reason] : [command.type],
  );

it.effect("pauses a goal with a reason it shows and edits", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using _app = await openApp(
        `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`,
      );
      const strip = page.getByRole("region", { name: "Arc goals" });
      await expect.element(goalLine("First goal")).toHaveAttribute("aria-expanded", "true");
      await goalAction("First goal", "Pause…");
      let dialog = page.getByRole("dialog", { name: "Pause goal" });
      await expect.element(dialog.getByRole("button", { name: "Pause" })).toBeDisabled();
      await dialog.getByLabelText("Why is it paused?").fill("  Release freeze  ");
      await dialog.getByRole("button", { name: "Pause" }).click();
      await expect.element(strip.getByText("Paused: Release freeze").first()).toBeVisible();
      await expect
        .element(goalLine("First goal"))
        .toHaveAccessibleName("First goal, Paused: Release freeze");
      await strip.getByRole("button", { name: "Edit reason" }).click();
      dialog = page.getByRole("dialog", { name: "Edit reason" });
      // The label's accessible name includes the field's current text, so find the field by role.
      await expect.element(dialog.getByRole("textbox")).toHaveValue("Release freeze");
      await dialog.getByRole("textbox").fill("Freeze until Monday");
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect.element(strip.getByText("Paused: Freeze until Monday").first()).toBeVisible();
      const first = await goalRow("First goal");
      await expect
        .element(first.getByRole("img", { name: "Paused: Freeze until Monday" }))
        .toBeVisible();
      expect(statusCommands(fixture.commands)).toEqual([
        ["paused", "Release freeze"],
        ["paused", "Freeze until Monday"],
      ]);
    });
  }),
);

it.effect("blocks a paused goal with a reason of its own, and clears it on resume", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using _app = await openApp(
        `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`,
      );
      const strip = page.getByRole("region", { name: "Arc goals" });
      await goalAction("First goal", "Pause…");
      let dialog = page.getByRole("dialog", { name: "Pause goal" });
      await dialog.getByLabelText("Why is it paused?").fill("Release freeze");
      await dialog.getByRole("button", { name: "Pause" }).click();
      const first = await goalRow("First goal");
      await goalAction("First goal", "Mark blocked…");
      dialog = page.getByRole("dialog", { name: "Mark goal blocked" });
      await expect.element(dialog.getByRole("textbox")).toHaveValue("");
      await dialog.getByLabelText("What is it waiting on?").fill("Staging access from ops");
      await dialog.getByRole("button", { name: "Mark blocked" }).click();
      await expect
        .element(strip.getByText("Blocked: Staging access from ops").first())
        .toBeVisible();
      await expect
        .element(first.getByRole("img", { name: "Blocked: Staging access from ops" }))
        .toBeVisible();
      await page.getByRole("button", { name: "Actions for First goal" }).click();
      await expect.element(page.getByRole("menuitem", { name: "Pause…" })).toBeVisible();
      await page.getByRole("menuitem", { name: "Resume", exact: true }).click();
      await expect
        .element(strip.getByText("Blocked: Staging access from ops"))
        .not.toBeInTheDocument();
      await expect
        .element(first.getByRole("img", { name: "Open, nobody is working on it" }))
        .toBeVisible();
      expect(statusCommands(fixture.commands)).toEqual([
        ["paused", "Release freeze"],
        ["blocked", "Staging access from ops"],
        ["active", undefined],
      ]);
    });
  }),
);

it.effect(
  "keeps a blocked goal's reason beside its tagged question without counting it twice",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ requests: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(
          `/${ENVIRONMENT_ID}/${fixture.lead.id}?focusGoal=${fixture.firstId}`,
        );
        const strip = page.getByRole("region", { name: "Arc goals" });
        await expect.element(goalLine("First goal")).toHaveAttribute("aria-expanded", "true");
        await page.getByRole("button", { name: "Actions for First goal" }).click();
        await expect.element(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible();
        await expect.element(page.getByRole("menuitem", { name: /Cite in chat/ })).toBeVisible();
        await page.getByRole("menuitem", { name: "Mark blocked…" }).click();
        const dialog = page.getByRole("dialog", { name: "Mark goal blocked" });
        await dialog.getByLabelText("What is it waiting on?").fill("Staging access from ops");
        await dialog.getByRole("button", { name: "Mark blocked" }).click();
        await expect.element(strip.getByText("Blocked: Staging access from ops")).toBeVisible();
        await expect
          .element(goalLine("First goal"))
          .toHaveAccessibleName(
            "First goal, Needs you: 1 question · Blocked: Staging access from ops",
          );
        await expect
          .element(strip.getByRole("button", { name: "Answer: Which callback host?" }))
          .toBeVisible();
        await expect
          .element(strip.getByText("1 task for you · 1 question", { exact: true }))
          .toBeVisible();
        // The question waits on the user, so it decides the mark of a goal that is also blocked.
        const first = await goalRow("First goal");
        await expect
          .element(first.getByRole("img", { name: /^Needs you: 1 question · Blocked/ }))
          .toBeVisible();
        // Closed, the row still says both, as it did before it opened.
        await goalLine("First goal").click();
        const closed = goalLine("First goal").element().parentElement!;
        await vi.waitFor(() => {
          expect(closed.textContent).toContain("Q1 Which callback host?");
          expect(closed.textContent).toContain("Blocked: Staging access from ops");
        });
      });
    }),
);

it.effect("names a tagged question on a blocked goal's page without the threads label", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ requests: true });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await expect.element(arcHeading("First goal"), { timeout: 5000 }).toBeVisible();
      await goalAction("First goal", "Mark blocked…");
      const dialog = page.getByRole("dialog", { name: "Mark goal blocked" });
      await dialog.getByLabelText("What is it waiting on?").fill("Staging access from ops");
      await dialog.getByRole("button", { name: "Mark blocked" }).click();
      const goal = page.getByRole("article", { name: "First goal" });
      await expect.element(goal.getByText("Blocked: Staging access from ops")).toBeVisible();
      await expect
        .element(goal.getByRole("button", { name: "Answer: Which callback host?" }))
        .toBeVisible();
      await expect.element(goal.getByRole("img", { name: /^Needs you/ })).toBeVisible();
    });
  }),
);

it.effect(
  "keeps an arc's goals in recorded order as their status changes, and moves them from their menu",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ active: true });
      yield* Effect.promise(async () => {
        await using _app = await openApp(fixture.pageUrl);
        const goals = () => arcLines().filter((line) => /^(First|Other) goal/.test(line));
        await expect.element(arcRow("First goal")).toHaveAccessibleName(/^First goal, open\b/);
        await arcRow("Other goal").click();
        await goalAction("Other goal", "Pause…");
        const dialog = page.getByRole("dialog", { name: "Pause goal" });
        await dialog.getByLabelText("Why is it paused?").fill("Release freeze");
        await dialog.getByRole("button", { name: "Pause" }).click();
        await page.getByRole("button", { name: "All arcs" }).click();
        await expect.element(arcRow("Other goal")).toHaveAccessibleName(/^Other goal, paused\b/);
        await expect.element(arcRow("Other goal")).toHaveAccessibleDescription("Release freeze");
        expect(goals()).toEqual(["First goal", "Other goal | Release freeze"]);

        await arcRow("First goal").click();
        await page.getByRole("button", { name: "Actions for First goal" }).click();
        await expect.element(page.getByRole("menuitem", { name: "Move up" })).toBeDisabled();
        await page.getByRole("menuitem", { name: "Move down" }).click();
        await vi.waitFor(() =>
          expect(fixture.commands.at(-1)).toEqual({
            type: "group.move",
            groupId: fixture.firstId,
            parentId: fixture.initiativeId,
            order: 1,
          }),
        );
      });
    }),
);

// Worker 0's run started at this time by its host's clock, which runs 30s ahead of this one.
const runStartedAt = Date.parse("2026-03-17T20:00:00.000Z");
const hostSkewMs = 30_000;
/** Other goal has one helper at work and four that finished; First goal's helper failed. */
const setupWithHelpers = () =>
  setup({
    assigned: [
      { goal: "other", status: "running", startedAt: runStartedAt },
      { goal: "first", status: "failed" },
      ...Array.from({ length: 4 }, () => ({
        goal: "other" as const,
        status: "completed" as const,
      })),
    ],
    otherNotes: "Keyboard paging works; the scroll restore still jumps on long threads.",
  });

it.effect("says what each goal's sessions do now apart from its status", () =>
  Effect.gen(function* () {
    using fixture = yield* setupWithHelpers();
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const strip = page.getByRole("region", { name: "Arc goals" });
      await expect.element(strip.getByText("1 thread working", { exact: true })).toBeVisible();
      await expect.element(strip.getByText("2 open goals", { exact: true })).toBeVisible();
      const names = () =>
        [
          ...strip.element().querySelectorAll("ul ul li > div > button[aria-label][aria-expanded]"),
        ].map((line) => line.getAttribute("aria-label")!.split(",")[0]);
      // Other goal is second by recorded order, but its helper runs now.
      expect(names()).toEqual(["Other goal", "First goal"]);
      await expect
        .element(goalLine("Other goal"))
        .toHaveAccessibleName("Other goal, Working: 1 running");
      const other = await goalRow("Other goal");
      await expect.element(other.getByRole("img", { name: "Working: 1 running" })).toBeVisible();
      await expect.element(other.getByText("Worker 0 running", { exact: true })).toBeVisible();
      {
        // Live elapsed time counts seconds on the host's clock and keeps advancing.
        const elapsed = () =>
          [...goalLine("Other goal").element().parentElement!.querySelectorAll("span")].find(
            (span) => /^\d+s$/.test(span.textContent ?? ""),
          )?.textContent;
        const clientAt = (hostElapsedMs: number) => runStartedAt + hostElapsedMs - hostSkewMs;
        using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
        vi.setSystemTime(clientAt(20_000));
        using _host = skewHostClock(clientAt(20_000), hostSkewMs);
        // With the clock frozen on a whole second, the next tick lands a full second later.
        const tick = { timeout: 3_000 };
        await vi.waitFor(() => expect(elapsed()).toBe("20s"), tick);
        vi.setSystemTime(clientAt(25_000));
        await vi.waitFor(() => expect(elapsed()).toBe("25s"), tick);
      }
      // A failed run is the session's outcome, named with it; the goal stays open, unbadged.
      await expect
        .element(goalLine("First goal"))
        .toHaveAccessibleName("First goal, Open, nobody is working on it");
      const first = await goalRow("First goal");
      await expect
        .element(first.getByText("Worker 1 last run failed", { exact: true }))
        .toBeVisible();
      expect(first.element().querySelector('[data-slot="badge"]')).toBeNull();
      expect(first.element().querySelector('[role="status"]')).toBeNull();
    });
  }),
);

it.effect("lists an opened goal's sessions, one line each", () =>
  Effect.gen(function* () {
    using fixture = yield* setupWithHelpers();
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const strip = page.getByRole("region", { name: "Arc goals" });
      await goalLine("Other goal").click();
      const running = strip.getByRole("link", { name: "Worker 0" });
      await expect.element(running).toBeVisible();
      expect(running.element().querySelector("svg")).not.toBeNull();
      await expect.element(strip.getByText(/^Keyboard paging works/)).toBeVisible();
      // Changing tabs must not move the tabs.
      const more = strip.getByRole("tablist", { name: "About Other goal", exact: true });
      const moreOffset = () =>
        more.element().getBoundingClientRect().top -
        goalLine("Other goal").element().getBoundingClientRect().top;
      const before = moreOffset();
      await openTab("Other goal", "Threads", strip);
      expect(moreOffset()).toBe(before);
      const sessions = strip.getByRole("region", { name: "Goal threads" });
      await expect.element(sessions.getByText("Worker 0")).toBeVisible();
      await expect.element(sessions.getByText(/^running · /)).toBeVisible();
      await expect.element(sessions.getByText(/^last run completed · /).first()).toBeVisible();
      // The live session, then the newest three past runs, each with where it runs and who linked it.
      const lines = () => sessions.element().querySelectorAll("li");
      expect(lines()).toHaveLength(4);
      expect(sessions.element().textContent).toMatch(/added by.*Lead thread/);
      expect(sessions.element().textContent).toMatch(/main · codex · gpt-5\.4/);
      const older = sessions.getByRole("button", { name: "1 older" });
      await expect.element(older).toHaveAttribute("aria-expanded", "false");
      await page.viewport(420, 900);
      expect(strip.element().scrollWidth).toBeLessThanOrEqual(strip.element().clientWidth);
      await older.click();
      expect(lines()).toHaveLength(5);
      await sessions.getByRole("button", { name: "Unlink Worker 5" }).click();
      await vi.waitFor(() =>
        expect(fixture.commands).toEqual([
          { type: "membership.remove", groupId: fixture.otherId, threadId: "worker-5" },
        ]),
      );
    });
  }),
);

it.effect("keeps a goal's status apart from a helper that still runs", () =>
  Effect.gen(function* () {
    using fixture = yield* setupWithHelpers();
    yield* Effect.promise(async () => {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const strip = page.getByRole("region", { name: "Arc goals" });
      await expect.element(strip.getByText("1 thread working", { exact: true })).toBeVisible();
      await goalLine("Other goal").click();
      // The strip sorts current work first, so it offers no moves by recorded order.
      await page.getByRole("button", { name: "Actions for Other goal" }).click();
      const actions = page.getByRole("group", { name: "Other goal" });
      await expect.element(actions.getByRole("menuitem", { name: "Edit" })).toBeVisible();
      expect(actions.getByRole("menuitem", { name: "Move up" }).query()).toBeNull();
      // Pausing shows the pause, as the opened goal does, beside the helper still running.
      await actions.getByRole("menuitem", { name: "Pause…" }).click();
      const pause = page.getByRole("dialog", { name: "Pause goal" });
      await pause.getByLabelText("Why is it paused?").fill("Release freeze");
      await pause.getByRole("button", { name: "Pause" }).click();
      await goalLine("Other goal").click();
      // The row's text ticks each second, so read its element rather than a text locator.
      const paused = () => goalLine("Other goal").element().parentElement!;
      await vi.waitFor(() =>
        expect(
          [...paused().querySelectorAll('[data-slot="badge"]')].map((badge) => badge.textContent),
        ).toEqual(["paused"]),
      );
      expect(paused().textContent).toContain("Worker 0 running");
      expect(paused().querySelector("[data-work-status]")!.getAttribute("data-work-status")).toBe(
        "paused",
      );
      await expect.element(goalLine("Other goal")).toHaveAccessibleName(/Paused: Release freeze/);
      await goalLine("Other goal").click();
      await goalAction("Other goal", "Mark done");
      // A finished goal's running helper neither counts in the header nor spins its marker.
      await expect
        .element(strip.getByText("1 thread working", { exact: true }))
        .not.toBeInTheDocument();
      await strip.getByRole("button", { name: "1 finished goal" }).click();
      const done = await goalRow("Other goal");
      expect(done.element().querySelector('[data-work-status="working"]')).toBeNull();
      await expect.element(done.getByRole("img", { name: "Done" })).toBeVisible();
      await openTab("Other goal", "Threads", strip);
      const sessions = strip.getByRole("region", { name: "Goal threads" });
      // Only the recorded status says done; the session still running stays in its list.
      await expect.element(sessions.getByText(/^running · /)).toBeVisible();
    });
  }),
);

it.effect(
  "lists a flag tagged with the initiative on its page and in its goals, only while waiting cards show",
  () =>
    Effect.gen(function* () {
      using fixture = yield* setup({ initiativeFlag: true });
      yield* Effect.promise(async () => {
        setFakeServerSettings({ waitingCardsEnabled: true });
        const flag = /^F1 Ready to announce the release/;
        {
          await using _app = await openApp(fixture.pageUrl);
          await openArcSummary();
          await openMore("Improve navigation", "Flagged");
          await expect.element(arcPage().getByRole("button", { name: flag })).toBeVisible();
        }
        await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
        await goalsButton().click();
        const section = page.getByRole("region", { name: "Improve navigation" });
        await expect.element(section.getByRole("button", { name: flag })).toBeVisible();
        await act(() => setFakeServerSettings({ waitingCardsEnabled: false }));
        await expect.element(section.getByRole("button", { name: flag })).not.toBeInTheDocument();
      });
    }),
);

it.effect("offers older initiative flags from a lead without goal assignments", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ initiativeFlag: "capped" });
    yield* Effect.promise(async () => {
      setFakeServerSettings({ waitingCardsEnabled: true });
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${fixture.lead.id}`);
      await goalsButton().click();
      const section = page.getByRole("region", { name: "Improve navigation" });
      await section.getByRole("button", { name: "Received and dismissed" }).first().click();
      await expect.element(section.getByText("Older flags in Lead thread").first()).toBeVisible();
    });
  }),
);

it.effect("opens a contributor, a picture and the phase that fixed a finding", () =>
  Effect.gen(function* () {
    const by = (threadId: string, title: string): GoalPhase["contributors"][number] => ({
      thread: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make(threadId) },
      title,
      subagent: threadId !== "lead",
      glyphSeed: null,
      model: null,
      kind: "review",
      state: "finished",
      turns: 1,
      workedMs: 60_000,
      report: null,
      files: [],
    });
    const contributors = [
      by("helper", "Second review"),
      by("lead", "Arc page"),
      by("c", "Third"),
      by("d", "Fourth"),
      by("e", "Fifth"),
    ];
    const pictures = vi.fn(() =>
      Effect.succeed({
        relativeUrl: "/favicon.ico",
        expiresAt: Date.parse("2099-01-01T00:00:00.000Z"),
      }),
    );
    using _assets = answerRpc(WS_METHODS.assetsCreateUrl, pictures);
    using fixture = yield* setup({
      assigned: [{ goal: "first", status: "running", startedAt: Date.parse(confirmedAt) }],
      phases: [
        {
          id: "review",
          kind: "review",
          startedAt: confirmedAt,
          endedAt: confirmedAt,
          contributors,
          findings: [
            {
              number: 1,
              text: "Empty exports fail",
              state: "fixed",
              settledBy: "build",
            },
          ],
          results: [
            {
              sequence: 5,
              at: confirmedAt,
              thread: contributors[0]!.thread,
              completion: false,
              report: {
                kind: "review",
                summary: "Not yet",
                files: [{ name: "After", attachmentId: "kept-picture" }],
              },
            },
          ],
          answer: null,
        },
        {
          id: "build",
          kind: "implementation",
          startedAt: confirmedAt,
          endedAt: confirmedAt,
          contributors: [],
          findings: [],
          results: [
            {
              sequence: 6,
              at: confirmedAt,
              thread: contributors[1]!.thread,
              completion: false,
              report: { kind: "implementation", summary: "Exports work when empty" },
            },
          ],
          answer: null,
        },
      ],
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      const goal = page.getByRole("article", { name: "First goal" });
      // In the panel's normal width a phase's name is there in full.
      const name = goal.getByText("Exports work when empty");
      await expect.element(name).toBeVisible();
      expect(name.element().scrollHeight).toBeLessThanOrEqual(name.element().clientHeight);
      expect(name.element().getBoundingClientRect().width).toBeGreaterThan(150);
      await page.getByRole("button", { name: "Maximize side panel" }).click();
      const phase = goal.getByRole("button", { name: /Not yet/ });
      await expect.element(phase).toHaveAttribute("aria-expanded", "false");
      await expect
        .element(goal.getByRole("img", { name: "Subagent “Fourth”, Subagent “Fifth”" }))
        .toHaveTextContent("+2");
      await expect.element(goal.getByRole("link", { name: "Thread “Arc page”" })).toBeVisible();
      // Reading the pictures waits for the phase.
      expect(pictures).not.toHaveBeenCalled();
      await phase.click();
      await goal.getByRole("button", { name: "Open After" }).click();
      const viewer = page.getByRole("dialog");
      await expect.element(viewer).toBeVisible();
      // The picture itself, not only the frame that would hold it.
      await expect.element(viewer.getByRole("img", { name: "After" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(viewer).not.toBeInTheDocument();
      const build = goal.getByRole("button", { name: /^Build Exports work/ });
      await expect.element(build).toHaveAttribute("aria-expanded", "false");
      await goal.getByRole("button", { name: "Build", exact: true }).click();
      await expect.element(build).toHaveAttribute("aria-expanded", "true");
      await expect.element(build).toHaveFocus();
      await phase.click();

      const reads = fixture.loadPhases.mock.calls.length;
      // A working thread changes all the time; only the end of its run is news for the goal.
      const [worker] = fixture.workers;
      const change = async (shell: object, title: string) => {
        await emitThreadShell({ ...worker!, title, shell: { ...worker!.shell, ...shell } });
        await expect.element(goal.getByRole("link", { name: title }).first()).toBeVisible();
      };
      await goal.getByRole("tab", { name: /^Threads/ }).click();
      await change({}, "Still working");
      await change({}, "Working on");
      expect(fixture.loadPhases).toHaveBeenCalledTimes(reads);
      await change({ status: "completed" }, "Finished");
      await vi.waitFor(() => expect(fixture.loadPhases).toHaveBeenCalledTimes(reads + 1));
      await goal.getByRole("tab", { name: /^Phases/ }).click();

      const glyph = goal.getByRole("link", { name: "Subagent “Second review”" });
      await glyph.hover();
      await expect.element(page.getByText("Subagent “Second review”")).toBeVisible();
      await glyph.click();
      await expect.element(phase).toHaveAttribute("aria-expanded", "false");
    });
  }),
);

it.effect("tells checked fixes from claimed ones, and current evidence from what it replaced", () =>
  Effect.gen(function* () {
    const by = (threadId: string, title: string): GoalPhase["contributors"][number] => ({
      thread: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make(threadId) },
      title,
      subagent: true,
      glyphSeed: null,
      model: null,
      kind: "review",
      state: "finished",
      turns: 1,
      workedMs: 360_000,
      report: null,
      files: [],
    });
    const second = by("second", "Second look");
    const phone = by("phone", "Phone trial");
    const met = { state: "fixed" as const, settledBy: "build", later: false };
    const later = "2026-07-21T10:00:00.000Z";
    using fixture = yield* setup({
      phases: [
        {
          id: "again",
          kind: "review",
          startedAt: confirmedAt,
          endedAt: confirmedAt,
          contributors: [second, phone],
          findings: [{ number: 3, text: "No search", state: "not_fixed", settledBy: null }],
          fromEarlier: {
            fixed: 2,
            fixedSince: 0,
            notFixed: 0,
            findings: [
              { ...met, number: 1, text: "Late order", checkedBy: "again", said: "fixed" },
              { ...met, number: 2, text: "Two warnings" },
            ],
          },
          results: [
            {
              sequence: 4,
              at: confirmedAt,
              thread: phone.thread,
              completion: false,
              report: { kind: "test", subject: "Ten orders", summary: "One came late" },
              replaced: { at: later, result: "passed" },
            },
            {
              sequence: 5,
              at: confirmedAt,
              thread: second.thread,
              completion: false,
              report: {
                kind: "review",
                result: "failed",
                summary: "One new gap\nThe list is long.",
                findings: [{ number: 3, text: "No search", state: "not_fixed" }],
                fixes: [{ finding: 1, state: "fixed" }],
                rechecked: [1],
              },
            },
            {
              sequence: 6,
              at: confirmedAt,
              thread: phone.thread,
              completion: false,
              report: { kind: "test", result: "passed", subject: "Ten orders", summary: "In time" },
            },
          ],
          answer: null,
        },
      ],
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      await page.getByRole("button", { name: "Maximize side panel" }).click();
      const goal = page.getByRole("article", { name: "First goal" });
      const row = goal.getByRole("button", { name: /One new gap/ });
      await expect.element(row).toMatchTextContent(/1 new · 1 not fixed · 2 earlier fixed$/);
      await row.click();
      const [reviewer, tester] = goal
        .getByRole("list", { name: "Who contributed" })
        .getByRole("listitem")
        .elements();
      expect(reviewer!.textContent).toMatch(
        /^Second look.*Found something6 min.*The list is long\.$/,
      );
      expect(tester!.textContent).toMatch(/^Phone trial.*Passed6 min/);
      for (const link of [reviewer!, tester!].map((item) => item.querySelector("a")!))
        expect(
          link.firstElementChild!.querySelector("svg, img") ?? link.querySelector("svg"),
        ).not.toBeNull();
      const earlier = goal
        .getByRole("list", { name: "From earlier reviews" })
        .getByRole("listitem")
        .elements()
        .map((item) => [
          item.querySelector("[role=img]")!.getAttribute("aria-label"),
          item.textContent,
        ]);
      expect(earlier).toEqual([
        ["Fixed, as the agent that worked on it says", "Two warningsFixed · not checked again"],
        ["Fixed", "Late orderFixed · checked again here"],
      ]);
      await openTab("First goal", "Evidence", goal);
      const latest = goal.getByRole("region", { name: "Latest" });
      await expect
        .element(latest.getByRole("button", { name: "Ten orders: passed" }))
        .toBeVisible();
      const old = goal.getByRole("region", { name: "Earlier" });
      await expect.element(old.getByText(/by a newer one, which passed/)).toBeVisible();
      await expect.element(old.getByText("One came late")).not.toBeInTheDocument();
      await old.getByRole("button", { name: "Ten orders" }).click();
      await expect.element(old.getByText("One came late")).toBeVisible();
      await expect.element(old.getByRole("link", { name: "Phone trial" })).toBeVisible();
    });
  }),
);

it.effect("stops promising phases once a goal nobody worked on is dropped", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.otherId));
      const promise = page.getByText(/^No work yet\./);
      await expect.element(promise).toBeVisible();
      await goalAction("Other goal", "Drop");
      await expect
        .element(page.getByText("No agent's work was recorded for this goal."))
        .toBeVisible();
      await expect.element(promise).not.toBeInTheDocument();
    });
  }),
);

it.effect("follows the host's Planned phases setting while a goal and its changes are open", () =>
  Effect.gen(function* () {
    // Every step has its result, so the page shows no plan, and the stored one can still be cleared.
    using fixture = yield* setup({
      plan: { at: timestamp, phases: [{ name: "Build", kind: "implementation" }] },
    });
    yield* fixture.switchPlans(true);
    const app = yield* Effect.promise(() => openApp(fixture.goalUrl(fixture.firstId)));
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        await app[Symbol.asyncDispose]();
        setFakeServerSettings({ goalPlansEnabled: false });
      }),
    );
    const clear = page.getByRole("menuitem", { name: "Clear plan" });
    yield* Effect.promise(async () => {
      await page.getByRole("button", { name: "Every change" }).click();
      await vi.waitFor(() => expect(fixture.loadHistory).toHaveBeenCalled());
      await page.getByRole("button", { name: "Actions for First goal" }).click();
      await expect.element(clear).toBeVisible();
    });
    const phases = fixture.loadPhases.mock.calls.length;
    const changes = fixture.loadHistory.mock.calls.length;
    yield* fixture.switchPlans(false);
    yield* Effect.promise(async () => {
      await expect.element(clear).not.toBeInTheDocument();
      await vi.waitFor(() => {
        expect(fixture.loadPhases.mock.calls.length).toBeGreaterThan(phases);
        expect(fixture.loadHistory.mock.calls.length).toBeGreaterThan(changes);
      });
    });
  }),
);

it.effect("reads an open goal's phases again for a report, and when the arc's lead waits", () =>
  Effect.gen(function* () {
    using fixture = yield* setup();
    const app = yield* Effect.promise(() => openApp(fixture.goalUrl(fixture.firstId)));
    yield* Effect.addFinalizer(() => Effect.promise(() => app[Symbol.asyncDispose]()));
    const settled = page.getByText(
      "No work yet. Press Start work to write to an agent. What it does appears here.",
    );
    yield* Effect.promise(async () => {
      await expect.element(settled).toBeVisible();
      // The threads load beside the goal, and the lead's run is part of what is watched.
      await expect.element(page.getByText("Lead thread").first()).toBeVisible();
    });
    const reads = fixture.loadPhases.mock.calls.length;
    yield* fixture.bump;
    yield* fixture.report;
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(fixture.loadPhases.mock.calls.length).toBeGreaterThan(reads)),
    );
    expect(fixture.loadPhases).toHaveBeenCalledTimes(reads + 1);
    // The arc's lead can report on a goal it never joined, so its stops count here too.
    const working = { status: "running" as const };
    const asks = {
      id: RuntimeRequestId.make("lead-approval"),
      kind: "command" as const,
      createdAt: DateTime.makeUnsafe(confirmedAt),
    };
    for (const [index, shell] of [
      working,
      { ...working, pendingRuntimeRequest: asks },
      working,
    ].entries())
      yield* Effect.promise(async () => {
        await emitThreadShell({ ...fixture.lead, shell });
        await vi.waitFor(() => expect(fixture.loadPhases).toHaveBeenCalledTimes(reads + 2 + index));
      });
  }),
);

it.effect("keeps the whole status and claims nothing where a server has no phases", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({ otherNotes: "Works on every route.\nNext: landing" });
    using _older = answerRpc(WS_METHODS.groupsGoalPhases, () =>
      Effect.die("Unknown request tag: groups.goalPhases"),
    );
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.otherId));
      const goal = page.getByRole("article", { name: "Other goal" });
      const unavailable = goal.getByText(/Phases and evidence are not available from this server/);
      await expect.element(unavailable).toBeVisible();
      await expect.element(goal.getByText(/Next: landing/)).toBeVisible();
      await openTab("Other goal", "Evidence", goal);
      await expect.element(unavailable).toBeVisible();
      expect(goal.getByText(/No results recorded/).query()).toBeNull();
    });
  }),
);

it.effect("fetches earlier phases on request, from every tab that lists what phases hold", () =>
  Effect.gen(function* () {
    using fixture = yield* setup({
      phases: Array.from({ length: 23 }, (_, index) => ({
        id: `answer-${index}`,
        kind: "you" as const,
        startedAt: confirmedAt,
        endedAt: confirmedAt,
        contributors: [],
        results: [],
        findings: [],
        answer: {
          question: "Which one?",
          text: `Answer ${index}`,
          thread: null,
          messageId: null,
          reportedByAgent: false,
        },
      })),
    });
    yield* Effect.promise(async () => {
      await using _app = await openApp(fixture.goalUrl(fixture.firstId));
      const goal = page.getByRole("article", { name: "First goal" });
      const last = goal.getByText(/^Answer 22/);
      await expect.element(goal.getByRole("button", { name: "3 earlier phases" })).toBeVisible();
      await expect.element(last).not.toBeInTheDocument();
      await openTab("First goal", "Decisions", goal);
      await goal.getByRole("button", { name: "Look in 3 earlier phases too" }).click();
      await expect.element(last).toBeVisible();
      expect(fixture.loadPhases.mock.lastCall?.[0].limit).toBe(60);
    });
  }),
);

const built = (index: number): GoalPhase => ({
  id: `build-${index}`,
  kind: "implementation",
  startedAt: confirmedAt,
  endedAt: confirmedAt,
  contributors: [],
  results: [
    {
      sequence: index,
      at: confirmedAt,
      thread: null,
      completion: false,
      report: { kind: "implementation", summary: `Change ${index}.` },
    },
  ],
  findings: [],
  answer: null,
});

it.effect(
  "opens a report from the arc's news also where it is further down than the first page",
  () =>
    Effect.gen(function* () {
      const phases = Array.from({ length: 65 }, (_, index) => built(100 - index));
      using fixture = yield* setup({ phases, news: 40 });
      const key = `weave:arc-visit:${ENVIRONMENT_ID}:${fixture.initiativeId}`;
      using _visit = { [Symbol.dispose]: () => localStorage.removeItem(key) };
      const before = Date.parse(timestamp) - 1;
      localStorage.setItem(key, JSON.stringify({ since: null, until: before, seenAt: before }));
      yield* fixture.report;
      yield* Effect.promise(async () => {
        await using _app = await openApp(fixture.pageUrl);
        await openArcSummary();
        await page.getByRole("button", { name: /The old news\./ }).click();
        const report = page
          .getByRole("article", { name: "First goal" })
          .getByRole("button", { name: /Change 40\./ });
        await expect.element(report).toHaveAttribute("aria-expanded", "true");
        await expect.element(report).toBeInViewport();
      });
    }),
);

it.effect("keeps the oldest loaded phase open when a newer one arrives", () =>
  Effect.gen(function* () {
    const phases = Array.from({ length: 25 }, (_, index) => built(100 - index));
    using fixture = yield* setup({ phases });
    const app = yield* Effect.promise(() => openApp(fixture.goalUrl(fixture.firstId)));
    yield* Effect.addFinalizer(() => Effect.promise(() => app[Symbol.asyncDispose]()));
    const goal = page.getByRole("article", { name: "First goal" });
    const oldest = goal.getByRole("button", { name: /Change 81\./ });
    yield* Effect.promise(async () => {
      await oldest.click();
      await expect.element(oldest).toHaveAttribute("aria-expanded", "true");
    });
    phases.unshift(built(101));
    yield* fixture.report;
    yield* Effect.promise(async () => {
      await expect.element(goal.getByRole("button", { name: /Change 101\./ })).toBeVisible();
      await expect.element(oldest).toHaveAttribute("aria-expanded", "true");
      await expect.element(goal.getByRole("button", { name: "5 earlier phases" })).toBeVisible();
    });
  }),
);
