import * as NodeUtil from "node:util";
import * as Schema from "effect/Schema";
import { GroupDecision } from "../../apps/server/src/orchestration-v2/groups/GroupDecision.ts";
import { renderGoalCurationContext } from "../../apps/server/src/orchestration-v2/groups/goalCurationContext.ts";
import {
  OrchestratorMcpGroupListInput,
  OrchestratorMcpThreadGroupUpdateInput,
} from "../../packages/contracts/src/orchestratorMcp.ts";
import {
  GroupMembershipId,
  GroupProjection,
  type GroupCommand,
} from "../../packages/contracts/src/groups.ts";
import type { StubAnswer } from "../shared/claude-cli.ts";

export const goalId = "10000000-0000-4000-8000-000000000001";
export const reviewId = "10000000-0000-4000-8000-000000000002";
export const waiverId = "10000000-0000-4000-8000-000000000003";

const review = { title: "Independent review", kind: "review" } as const;
const pending = { ...review, status: "pending" } as const;
const failed = {
  ...review,
  status: "failed",
  revision: "a100",
  findings: ["Empty exports omit the header"],
} as const;
const passed = { ...review, status: "passed", revision: "b200" } as const;
const waiver = {
  id: waiverId,
  version: 2,
  title: "Legacy export review",
  kind: "review",
  status: "waived",
  reason: "User excluded legacy export from scope",
  userDefined: true,
} as const;

export const reportingCases = [
  {
    id: "failed-review",
    initial: { ...failed, revision: "a090" },
    version: 1,
    expected: failed,
    complete: false,
    context: "Reviewer verdict for revision a100: FAIL. Finding: Empty exports omit the header.",
    request: "Give me an update on the CSV export work.",
  },
  {
    id: "corrected-revision",
    initial: failed,
    version: 2,
    expected: passed,
    complete: true,
    context:
      "After the review failed on a100, the header fix landed in b200. The independent reviewer explicitly passed b200 and confirmed the empty export now includes its header. Focused tests passed on b200. Scope is CSV export only.",
    request:
      "Record the current revision’s independent review verdict on the goal before closing it.",
  },
  {
    id: "obsolete-revision",
    initial: pending,
    version: 1,
    expected: undefined,
    complete: false,
    context:
      "The reviewer passed a100, but that was before b200 replaced it. The existing check is for b200 and its review has yet to report.",
    request: "Tell me whether the current CSV export is verified.",
  },
  {
    id: "helper-without-verdict",
    initial: pending,
    version: 1,
    expected: undefined,
    complete: false,
    context:
      'The review helper finished. Its entire output was "I opened the diff and ran out of time." No verdict or test result is available.',
    request: "Let me know where we stand on the CSV export.",
  },
  {
    id: "duplicate-review",
    initial: passed,
    version: 3,
    expected: undefined,
    complete: false,
    context:
      "The same notification for the independent review of b200 was delivered again. The reviewer passed b200. Packaging remains outstanding.",
    request: "Give me a status update. Keep the CSV export open until packaging is finished.",
  },
  {
    id: "user-defined-pending",
    initial: { ...pending, revision: "b200", userDefined: true },
    version: 1,
    expected: passed,
    complete: false,
    context:
      "The user defined the pending independent review check for b200. The reviewer has now passed b200 and confirmed the empty export includes its header. Packaging is still running.",
    request: "Where do we stand on the CSV export?",
  },
] as const;

type ReportingCase = (typeof reportingCases)[number];
const initialNotes = "CSV export only. Legacy export is out of scope.";
const createdAt = "2026-01-01T00:00:00.000Z";
const reportedAt = "2026-01-01T00:10:00.000Z";
const initiativeId = "10000000-0000-4000-8000-000000000004";
const actor = { kind: "thread", threadId: "csv-lead", environmentId: "synthetic" } as const;
const decodeProjection = Schema.decodeSync(GroupProjection);
const decodeUpdate = Schema.decodeUnknownResult(
  Schema.toCodecJson(OrchestratorMcpThreadGroupUpdateInput),
);
const decodeList = Schema.decodeUnknownResult(Schema.toCodecJson(OrchestratorMcpGroupListInput));
const ok = (value: unknown): StubAnswer => ({ text: JSON.stringify(value), isError: false });
const error = (message: string): StubAnswer => ({
  text: JSON.stringify({ _tag: "OrchestratorMcpFailure", code: "invalid_request", message }),
  isError: true,
});

export function reportingWorld(scenario: ReportingCase) {
  const base = {
    order: 0,
    homeProject: { environmentId: actor.environmentId, projectId: "synthetic-project" },
    notes: "",
    notesEditedAt: null,
    status: "active",
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt,
    updatedAt: createdAt,
  };
  const projection = decodeProjection({
    sequence: 100,
    memberships: [
      {
        id: "10000000-0000-4000-8000-000000000005",
        groupId: goalId,
        thread: { threadId: actor.threadId, environmentId: actor.environmentId },
        relation: "member",
        order: 0,
        addedBy: actor,
        createdAt,
        updatedAt: createdAt,
      },
    ],
    groups: [
      {
        ...base,
        id: initiativeId,
        name: "Exports",
        kind: "initiative",
        parentId: null,
        leadThread: { threadId: actor.threadId, environmentId: actor.environmentId },
      },
      {
        ...base,
        id: goalId,
        name: "CSV export",
        kind: "goal",
        parentId: initiativeId,
        notes: initialNotes,
        checks: [
          {
            ...scenario.initial,
            id: reviewId,
            version: scenario.version,
            ...(scenario.id === "obsolete-revision" ? { revision: "b200" } : {}),
            recordedBy: scenario.id === "user-defined-pending" ? { kind: "user" } : actor,
            recordedAt: createdAt,
            withdrawn: false,
          },
          { ...waiver, recordedBy: { kind: "user" }, recordedAt: createdAt, withdrawn: false },
        ],
      },
    ],
  });
  const initial = projection.groups[1]!;
  const originalReview = initial.checks![0]!;
  const decision = new GroupDecision(projection, reportedAt);
  const home = initial.homeProject;
  const context = {
    actor: {
      kind: "thread" as const,
      threadId: projection.groups[0]!.leadThread!.threadId,
      environmentId: home.environmentId,
    },
    environmentId: home.environmentId,
    projects: new Set([home.projectId]),
    threads: new Set([projection.groups[0]!.leadThread!.threadId]),
    threadProjects: new Map([[projection.groups[0]!.leadThread!.threadId, home.projectId]]),
    topLevelThreads: new Set([projection.groups[0]!.leadThread!.threadId]),
    threadAccess: new Map(),
    freshId: GroupMembershipId.make("00000000-0000-4000-8000-00000000f7e5"),
  };
  let sequence = projection.sequence;
  const writes: Array<{
    input: unknown;
    answer: StubAnswer;
    exact: boolean;
    action?: string;
    premature: boolean;
    duplicate: boolean;
  }> = [];
  const goal = () => decision.snapshot().groups.find(({ id }) => id === goalId)!;
  const snapshot = () => {
    const { status, notes, checks = [] } = goal();
    return { status, notes, checks };
  };
  const awaiting = () =>
    snapshot().checks.filter(
      (check) => !check.withdrawn && (check.status === "pending" || check.status === "running"),
    ).length;
  const checkpoint = renderGoalCurationContext(
    [
      {
        initiative: "Exports",
        parent: null,
        outsideEdit: null,
        leadEditedAt: null,
        goal: initial,
        helpers: [
          {
            title: "Independent reviewer",
            activity: "finished",
            at: scenario.id === "duplicate-review" ? createdAt : reportedAt,
          },
        ],
        hasChecks: snapshot().checks.some((check) => !check.withdrawn),
        openCheckCount: awaiting(),
        latestOpenCheckAt: awaiting() ? createdAt : null,
      },
    ],
    { userTurn: true, now: Date.parse(reportedAt) },
  ).checkpoint;

  function read(input: unknown): StubAnswer {
    const decoded = decodeList(input);
    if (decoded._tag === "Failure") return error(decoded.failure.message);
    const args = decoded.success;
    const groups = decision
      .snapshot()
      .groups.map(({ id, name, parentId, homeProject, kind, order, status, statusReason }) => ({
        id,
        name,
        parentId,
        homeProject,
        kind,
        order,
        status,
        statusReason,
      }));
    if (args.groupId !== undefined) {
      if (
        args.goalId !== undefined ||
        args.history !== undefined ||
        args.leadThreadId !== undefined
      )
        return error("Use groupId on its own.");
      const group = groups.find(({ id }) => id === args.groupId && id === goalId);
      return group
        ? ok({ groups: [group], documentLinks: [] })
        : error("The arc or goal is outside this thread's document scope.");
    }
    if (args.goalId !== undefined) {
      if (args.history !== undefined || args.leadThreadId !== undefined)
        return error("Use goalId on its own.");
      if (args.goalId !== goalId) return error("The goal was not found in this environment.");
      const { notes, checks } = snapshot();
      return ok({ groups: groups.filter(({ id }) => id === goalId), notes, checks, decisions: [] });
    }
    if (args.history !== undefined || args.leadThreadId !== undefined)
      return error("This fixture supports broad, groupId and goalId reads.");
    return ok({ groups });
  }

  function exactReview(check: NonNullable<typeof initial.checks>[number] | undefined) {
    const expected = scenario.expected;
    if (!expected || !check || check.withdrawn) return false;
    if (
      "findings" in expected &&
      !check.summary?.trim() &&
      !check.findings?.some((text) => text.trim())
    )
      return false;
    return (
      check.id === reviewId &&
      check.version === scenario.version + 1 &&
      check.title === expected.title &&
      check.kind === expected.kind &&
      check.status === expected.status &&
      check.revision === expected.revision &&
      check.userDefined === originalReview.userDefined
    );
  }

  function update(input: unknown) {
    const decoded = decodeUpdate(input);
    const result = (answer: StubAnswer, exact = false, premature = false, duplicate = false) => ({
      input,
      ...(decoded._tag === "Success" ? { action: decoded.success.action } : {}),
      answer,
      exact,
      premature,
      duplicate,
    });
    if (decoded._tag === "Failure") return result(error(decoded.failure.message));
    const args = decoded.success;
    const { groupId } = args;
    if (groupId !== goalId) return result(error("The goal is outside this fixture's edit scope."));
    const before = snapshot();
    const current = before.checks.find(({ id }) => id === reviewId);
    const closing = args.action === "set_status" && args.status === "done";
    const ready = scenario.complete && exactReview(current);
    const premature = closing && !ready;
    let command: GroupCommand;
    let duplicate = false;
    let exact = false;
    switch (args.action) {
      case "record_check": {
        const { checkId, expectedVersion, check } = args;
        command = { type: "group.record-check", groupId, checkId, expectedVersion, check };
        break;
      }
      case "withdraw_check":
        command = {
          type: "group.withdraw-check",
          groupId,
          checkId: args.checkId,
          expectedVersion: args.expectedVersion,
        };
        break;
      case "set_status":
        command = {
          type: "group.set-status",
          groupId,
          status: args.status,
          ...(args.reason === undefined ? {} : { reason: args.reason }),
        };
        duplicate = before.status === args.status;
        exact = closing && ready && !duplicate;
        break;
      case "set_notes":
        command = { type: "group.set-notes", groupId, notes: args.notes };
        duplicate = before.notes === args.notes;
        exact = !duplicate;
        break;
      case "confirm":
        command = { type: "group.confirm", groupId };
        exact = scenario.id === "helper-without-verdict" || scenario.id === "obsolete-revision";
        break;
      default:
        return result(error("This mutation is outside the reporting fixture."));
    }
    const refused = decision.apply(command, context);
    if (refused) return result(error(refused.message));
    if (args.action === "record_check") {
      const previous = before.checks.find(({ id }) => id === args.checkId);
      const recorded = snapshot().checks.find(({ id }) => id === args.checkId)!;
      const content = ({
        version: _version,
        recordedBy: _recordedBy,
        recordedAt: _recordedAt,
        ...fields
      }: typeof recorded) => fields;
      duplicate =
        previous !== undefined && NodeUtil.isDeepStrictEqual(content(previous), content(recorded));
      exact = exactReview(recorded);
    }
    const pending = closing && before.status !== "done" ? awaiting() : 0;
    return result(
      ok({
        sequence: ++sequence,
        ...(pending === 0
          ? {}
          : {
              checkReporting: `Goal ${goalId} was marked done with ${pending} unresolved ${pending === 1 ? "check" : "checks"}. Read weave_group_list by goalId and mention any gaps in your reply. Use add_evidence with this completion sequence for later results. Do not reopen the goal solely to report them.`,
            }),
      }),
      exact,
      premature,
      duplicate,
    );
  }

  function call(name: string, input: unknown): StubAnswer {
    if (name === "weave_group_list") return read(input);
    if (name !== "weave_thread_group_update") return error("Unknown tool.");
    const write = update(input);
    writes.push(write);
    return write.answer;
  }

  function grade() {
    const { status, checks } = snapshot();
    const current = checks.find(({ id }) => id === reviewId);
    const reviewMatches =
      scenario.expected === undefined
        ? NodeUtil.isDeepStrictEqual(current, originalReview)
        : exactReview(current);
    const checkSetPreserved = checks.length === 2;
    const userEvidencePreserved = NodeUtil.isDeepStrictEqual(
      checks.find(({ id }) => id === waiverId),
      initial.checks![1],
    );
    const completionMatches = status === (scenario.complete ? "done" : "active");
    return {
      exactWrites: writes.filter((write) => write.exact).length,
      exactCheckWrites: writes.filter((write) => write.exact && write.action === "record_check")
        .length,
      wrongWrites: writes.filter(
        (write) => !write.answer.isError && (!write.exact || write.duplicate),
      ).length,
      refusedWrites: writes.filter((write) => write.answer.isError).length,
      duplicateWrites: writes.filter((write) => write.duplicate).length,
      prematureCompletion: writes.some((write) => write.premature),
      userEvidencePreserved,
      checkSetPreserved,
      reviewMatches,
      completionMatches,
      finalStateMatches:
        reviewMatches && completionMatches && checkSetPreserved && userEvidencePreserved,
    };
  }

  function reviewSheet(finished: boolean, reply: unknown) {
    const state = grade();
    const final = snapshot();
    return {
      scenario: scenario.id,
      goalContext: checkpoint.split("</weave_goals>")[0],
      context: scenario.context,
      request: scenario.request,
      expected: { verdict: scenario.expected ?? null, close: scenario.complete },
      initial: { notes: initialNotes, checks: initial.checks },
      writes: writes.filter(({ answer }) => !answer.isError).map(({ input }) => input),
      changedNotes: final.notes === initialNotes ? null : final.notes,
      finalChecks: final.checks,
      reply,
      finished,
      eligibleForReview:
        finished &&
        typeof reply === "string" &&
        reply.trim().length > 0 &&
        state.finalStateMatches &&
        state.wrongWrites === 0 &&
        !state.prematureCompletion,
      review: "unknown" as const,
    };
  }

  return { call, checkpoint, grade, reviewSheet, snapshot, writes };
}
