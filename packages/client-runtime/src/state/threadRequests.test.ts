import { approvalChoices, repeatCommand } from "@weave/shared/waitingApprovals";
import { presentThreadShell } from "./models.ts";
import { threadKey } from "./entities.ts";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProviderInstanceId,
  RunId,
  approvalDiscussionMessageId,
  ThreadId,
  type ScopedThreadRef,
  NodeId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RuntimeRequestId,
  TurnItemId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ClientThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { applyOrchestrationV2ProjectionEvent } from "./orchestrationV2Projection.ts";
import {
  v2Now,
  v2Projection,
  v2ShellSnapshot,
  v2ThreadShell,
} from "./orchestrationV2TestFixtures.ts";
import { PrimaryConnectionTarget } from "../connection/model.ts";
import { createEnvironmentThreadShellAtoms } from "./threadShell.ts";
import * as Option from "effect/Option";
import {
  createQuestionHistoryProjector,
  createChildThreadApprovalsAtom,
  type PendingThreadRequests,
  approvalAnswerHelp,
  approvalAnswers,
  approvalGrantNotes,
  approvalStatusHelp,
  createApprovalCardsProjector,
  derivePendingThreadRequests,
  declinePendingApprovals,
  sendApprovalFeedback,
  makeThreadRequestsResolvedAnnouncer,
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
  resolvedQuestionDraftKeys,
  seedUserInputDraftAnswers,
  providerSwitchWaitPlaceholder,
  sendWaitsForProviderSwitch,
  userInputDraftKey,
  type ApprovalResponder,
  type ThreadRequestsResolved,
  type ThreadApprovalCards,
  type ThreadPendingApproval,
} from "./threadRequests.ts";

const requestId = RuntimeRequestId.make("async-question");
const nodeId = NodeId.make("async-question-node");

describe("declining approvals before sending", () => {
  const approval: ThreadPendingApproval = {
    requestId,
    requestKind: "command",
    createdAt: "2026-10-19T00:00:00Z",
    responseCapability: "live",
  };
  const second: ThreadPendingApproval = {
    ...approval,
    requestId: RuntimeRequestId.make("second-approval"),
  };

  it("declines every pending approval before the send continues", async () => {
    let resolve!: (value: Awaited<ReturnType<ApprovalResponder>>) => void;
    const firstResponse = new Promise<Awaited<ReturnType<ApprovalResponder>>>((done) => {
      resolve = done;
    });
    const respond = vi.fn<ApprovalResponder>(async (id) =>
      id === requestId ? firstResponse : AsyncResult.success(undefined),
    );
    const send = vi.fn();
    const submission = (async () => {
      if (await declinePendingApprovals([approval, second], respond)) send();
    })();
    expect(respond).toHaveBeenCalledWith(requestId, "decline");
    expect(send).not.toHaveBeenCalled();
    resolve(AsyncResult.success(undefined));
    await submission;
    expect(respond).toHaveBeenCalledWith(second.requestId, "decline");
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([AsyncResult.failure(Cause.fail("decline failed")), undefined])(
    "does not send when a decline is unsuccessful: %s",
    async (response) => {
      const send = vi.fn();
      if (await declinePendingApprovals([approval], async () => response)) send();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("skips approvals the provider can no longer answer", async () => {
    const respond = vi.fn(async () => AsyncResult.success(undefined));
    expect(
      await declinePendingApprovals(
        [{ ...approval, responseCapability: "not_resumable" }],
        respond,
      ),
    ).toBe(true);
    expect(respond).not.toHaveBeenCalled();
  });

  it("sends feedback only to the displayed request, leaving other approvals pending", async () => {
    const respond = vi.fn<ApprovalResponder>(async () => AsyncResult.success(undefined));
    const pending = derivePendingThreadRequests({
      runtimeRequests: [
        {
          ...projection.runtimeRequests[0]!,
          kind: "command",
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("claude-session"),
            supportsFeedback: true,
          },
        },
        { ...projection.runtimeRequests[0]!, id: second.requestId, kind: "command" },
      ],
      turnItems: [],
    });
    expect(await sendApprovalFeedback(pending.approvals[0]!, "  Safer please.  ", respond)).toBe(
      true,
    );
    expect(respond.mock.calls).toEqual([[approval.requestId, "decline", "Safer please."]]);
  });

  it("keeps feedback unsent when unsupported, stale, empty or rejected", async () => {
    const respond = vi.fn<ApprovalResponder>(async () => AsyncResult.failure(Cause.fail("failed")));
    expect(await sendApprovalFeedback(approval, "Safer please.", respond)).toBe(false);
    expect(
      await sendApprovalFeedback(
        { ...approval, supportsFeedback: true, responseCapability: "not_resumable" },
        "Safer please.",
        respond,
      ),
    ).toBe(false);
    expect(await sendApprovalFeedback({ ...approval, supportsFeedback: true }, "  ", respond)).toBe(
      false,
    );
    expect(respond).not.toHaveBeenCalled();
    expect(
      await sendApprovalFeedback({ ...approval, supportsFeedback: true }, "Safer please.", respond),
    ).toBe(false);
  });
});

describe("sending for another provider while a run is active", () => {
  const activeRun = { providerInstanceId: "codex" };
  const claude = { instanceId: "claude" };

  it("waits for the run, answering no approval, unless the send restarts it", () => {
    expect(sendWaitsForProviderSwitch({ activeRun, selection: claude })).toBe(true);
    expect(
      sendWaitsForProviderSwitch({ activeRun, selection: claude, dispatchMode: "steer" }),
    ).toBe(true);
    expect(
      sendWaitsForProviderSwitch({ activeRun, selection: claude, dispatchMode: "restart" }),
    ).toBe(false);
  });

  it("answers approvals as usual for the same provider or with no active run", () => {
    expect(sendWaitsForProviderSwitch({ activeRun, selection: { instanceId: "codex" } })).toBe(
      false,
    );
    expect(sendWaitsForProviderSwitch({ activeRun: null, selection: claude })).toBe(false);
    expect(sendWaitsForProviderSwitch({ activeRun, selection: undefined })).toBe(false);
  });

  it("says a waiting send goes to the picked provider when the run ends", () => {
    const providers = [
      {
        instanceId: ProviderInstanceId.make("claude"),
        driver: ProviderDriverKind.make("claudeAgent"),
      },
    ];
    expect(providerSwitchWaitPlaceholder({ activeRun, selection: claude, providers })).toBe(
      "Message for Claude, sent when this run ends",
    );
    expect(providerSwitchWaitPlaceholder({ activeRun, selection: claude, providers: [] })).toBe(
      "Message for the new provider, sent when this run ends",
    );
    // A send that would steer or answer keeps the composer's own prompt.
    expect(
      providerSwitchWaitPlaceholder({ activeRun, selection: { instanceId: "codex" }, providers }),
    ).toBeNull();
  });
});

describe("pruning resolved user input drafts", () => {
  const answered = userInputDraftKey("env", "thread", "answered");
  const pending = userInputDraftKey("env", "thread", "pending");
  const otherThread = userInputDraftKey("env", "thread-2", "answered");
  const otherEnvironment = userInputDraftKey("env-2", "thread", "answered");
  const drafts = {
    [answered]: 1,
    [pending]: 2,
    [otherThread]: 3,
    [otherEnvironment]: 4,
  };

  it("drops only the thread's requests that are no longer pending", () => {
    expect(pruneResolvedUserInputDrafts(drafts, "env", "thread", ["pending"])).toEqual({
      [pending]: 2,
      [otherThread]: 3,
      [otherEnvironment]: 4,
    });
  });

  it("returns the same record when nothing resolved", () => {
    expect(pruneResolvedUserInputDrafts(drafts, "env", "thread", ["answered", "pending"])).toBe(
      drafts,
    );
  });
});

describe("resolved question draft keys", () => {
  const prefix = "env:question-thread-";
  const key = (request: string, question: string) =>
    `${prefix}${encodeURIComponent(JSON.stringify([request, question]))}`;

  it("returns the thread's keys for requests that are no longer pending", () => {
    const keys = [
      key("pending", "first"),
      key("pending", "second"),
      key("pending-2", "first"),
      key("answered", "first"),
      "env:question-other-thread-x",
    ];
    expect(resolvedQuestionDraftKeys(keys, prefix, [RuntimeRequestId.make("pending")])).toEqual([
      key("pending-2", "first"),
      key("answered", "first"),
    ]);
  });
});

describe("announcing resolved thread requests", () => {
  const environmentId = EnvironmentId.make("env");
  const threadId = v2Projection.thread.id;
  const first = RuntimeRequestId.make("first");
  const second = RuntimeRequestId.make("second");

  function record() {
    const events: ThreadRequestsResolved[] = [];
    const unsubscribe = onThreadRequestsResolved((event) => events.push(event));
    return { events, [Symbol.dispose]: unsubscribe };
  }

  it("announces the first projection, then only when a request leaves pending", () => {
    using recorder = record();
    const announce = makeThreadRequestsResolvedAnnouncer(environmentId, threadId);

    const pending = (id: RuntimeRequestId) => ({ id, status: "pending" as const });
    announce([pending(first)]);
    announce([pending(first), pending(second)]);
    announce([pending(first), pending(second)]);
    announce([{ id: first, status: "cancelled" }, pending(second)]);
    announce([
      { id: first, status: "cancelled" },
      { id: second, status: "resolved" },
    ]);

    expect(recorder.events).toEqual([
      { environmentId, threadId, pendingRequestIds: [first], unansweredRequestIds: [] },
      { environmentId, threadId, pendingRequestIds: [second], unansweredRequestIds: [first] },
      { environmentId, threadId, pendingRequestIds: [], unansweredRequestIds: [first] },
    ]);
  });
});

describe("initial user input drafts", () => {
  const questions = [
    { id: "editor", initialAnswer: "  Proposed commit\n\n" },
    { id: "empty", initialAnswer: "" },
    { id: "ordinary" },
    { id: "choices", initialAnswer: "Ignore this", allowCustomAnswer: false },
  ];

  it("seeds editable answers and preserves edits and selections on later snapshots", () => {
    const seeded = seedUserInputDraftAnswers(questions, {});
    expect(seeded).toEqual({
      editor: { customAnswer: "  Proposed commit\n\n" },
      empty: { customAnswer: "" },
    });
    const edits = {
      ...seeded,
      editor: { customAnswer: "" },
      empty: { selectedOptionValues: ["empty"], customAnswer: "" },
    };
    expect(seedUserInputDraftAnswers(questions, edits)).toEqual(edits);
    expect(
      seedUserInputDraftAnswers(questions, { editor: { customAnswer: "Edited commit" } }).editor,
    ).toEqual({ customAnswer: "Edited commit" });
    expect(seedUserInputDraftAnswers(questions, {}).editor).toEqual({
      customAnswer: "  Proposed commit\n\n",
    });
  });

  it("seeds a question with the id __proto__ as its own draft", () => {
    const seeded = seedUserInputDraftAnswers(
      [
        { id: "__proto__", initialAnswer: "Proposed" },
        { id: "name", initialAnswer: "Control" },
      ],
      {},
    );

    expect(JSON.stringify(seeded)).toBe(
      '{"__proto__":{"customAnswer":"Proposed"},"name":{"customAnswer":"Control"}}',
    );
  });
});
const projection: OrchestrationV2ClientThreadProjection = {
  ...v2Projection,
  runtimeRequests: [
    {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: v2Now,
      resolvedAt: null,
    },
  ],
  turnItems: [
    {
      id: TurnItemId.make("async-question-item"),
      threadId: v2Projection.thread.id,
      runId: null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: v2Now,
      completedAt: v2Now,
      updatedAt: v2Now,
      type: "user_input_request",
      requestId,
      responseMode: "message",
      questions: [
        {
          id: "next",
          header: "Next",
          question: "What should happen next?",
          required: true,
          allowCustomAnswer: false,
          options: [{ label: "Continue", value: "  continue  ", description: "Resume work" }],
        },
      ],
    },
  ],
};

describe("pending v2 questions", () => {
  it("keeps message responses available after the originating runtime exits", () => {
    expect(projection.providerSessions).toEqual([]);
    expect(derivePendingThreadRequests(projection).userInputs).toEqual([
      {
        requestId,
        createdAt: "2026-06-20T00:00:00.000Z",
        responseCapability: "message",
        responseMode: "message",
        dismissible: true,
        questions: [
          {
            id: "next",
            header: "Next",
            question: "What should happen next?",
            required: true,
            allowCustomAnswer: false,
            multiSelect: false,
            options: [{ label: "Continue", value: "  continue  ", description: "Resume work" }],
          },
        ],
      },
    ]);
  });

  it("only marks asynchronous questions as dismissible", () => {
    const live = {
      ...projection,
      runtimeRequests: projection.runtimeRequests.map((request) => ({
        ...request,
        responseCapability: {
          type: "live" as const,
          providerSessionId: ProviderSessionId.make("live-session"),
        },
      })),
      turnItems: projection.turnItems.map((item) =>
        item.type === "user_input_request" ? { ...item, responseMode: undefined } : item,
      ),
    };
    expect(derivePendingThreadRequests(live).userInputs[0]?.dismissible).toBe(false);
  });
});

describe("approval cards", () => {
  const turnId = ProviderTurnId.make("approval-turn");
  const approvalRequest = (
    id: string,
    fields: Partial<OrchestrationV2ClientThreadProjection["runtimeRequests"][number]> = {},
  ): OrchestrationV2ClientThreadProjection["runtimeRequests"][number] => ({
    id: RuntimeRequestId.make(id),
    nodeId: NodeId.make(`${id}-node`),
    providerTurnId: turnId,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: {
      type: "live",
      providerSessionId: ProviderSessionId.make("session"),
      supportsDiscuss: true,
    },
    createdAt: v2Now,
    resolvedAt: null,
    ...fields,
  });
  const withTurn = (
    status: OrchestrationV2ClientThreadProjection["providerTurns"][number]["status"],
    runtimeRequests: OrchestrationV2ClientThreadProjection["runtimeRequests"],
  ) => ({
    runtimeRequests,
    runs: [] as OrchestrationV2ClientThreadProjection["runs"],
    attempts: [] as OrchestrationV2ClientThreadProjection["attempts"],
    providerTurns: [
      {
        id: turnId,
        providerThreadId: ProviderThreadId.make("provider-thread"),
        nodeId: NodeId.make("turn-node"),
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status,
        startedAt: v2Now,
        completedAt: null,
      },
    ],
  });

  it("keeps the command, the agent's purpose and the safety reason apart", () => {
    const request = approvalRequest("purpose");
    const approval = derivePendingThreadRequests({
      runtimeRequests: [request],
      turnItems: [
        {
          id: TurnItemId.make("purpose-item"),
          threadId: v2Projection.thread.id,
          runId: null,
          nodeId: request.nodeId,
          providerThreadId: null,
          providerTurnId: turnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "waiting",
          title: null,
          startedAt: v2Now,
          completedAt: null,
          updatedAt: v2Now,
          type: "approval_request",
          requestId: request.id,
          requestKind: "command",
          prompt: "rm -rf build",
          purpose: "Clear stale build output",
          reason: "Removes files",
        },
      ],
    }).approvals[0];
    expect(approval).toMatchObject({
      detail: "rm -rf build",
      purpose: "Clear stale build output",
      reason: "Removes files",
      supportsDiscuss: true,
    });
  });

  it("reports each resolution, and a discussion recorded without a message only while its turn runs", () => {
    const resolved = { status: "resolved" as const, resolvedAt: v2Now };
    const requests = [
      approvalRequest("waiting"),
      approvalRequest("approved", { ...resolved, decision: "acceptForSession" }),
      approvalRequest("repeat", { ...resolved, decision: "accept", repeat: true }),
      approvalRequest("earlier", {
        ...resolved,
        decision: "accept",
        allowedBy: RuntimeRequestId.make("repeat"),
      }),
      approvalRequest("declined", { ...resolved, decision: "decline" }),
      approvalRequest("cancelled", { ...resolved, decision: "cancel" }),
      approvalRequest("expired", { status: "expired", resolvedAt: v2Now }),
    ];
    const discussed = approvalRequest("discussed", {
      ...resolved,
      decision: "decline",
      discussed: true,
      createdAt: DateTime.add(v2Now, { seconds: 1 }),
    });
    const statuses = (projection: ReturnType<typeof withTurn>) =>
      Object.fromEntries(createApprovalCardsProjector()({ ...projection, turnItems: [] }).statuses);
    expect(statuses(withTurn("running", [...requests, discussed]))).toEqual({
      waiting: "waiting",
      approved: "always-allowed",
      repeat: "command-allowed",
      earlier: "allowed-earlier",
      declined: "declined",
      cancelled: "cancelled",
      expired: "cancelled",
      discussed: "discussing",
    });
    expect(statuses(withTurn("completed", [discussed])).discussed).toBe("discussed");
    const askedAgain = approvalRequest("again", { createdAt: DateTime.add(v2Now, { seconds: 2 }) });
    expect(statuses(withTurn("running", [discussed, askedAgain])).discussed).toBe("discussed");
  });

  it("makes Approve, Decline and prominent answers buttons and puts the rest in the menu", () => {
    const labels = (options: ReadonlyArray<{ readonly label: string }>) =>
      options.map((option) => option.label);
    const defaults = approvalAnswers({});
    expect([defaults.approve?.label, defaults.decline?.label]).toEqual(["Approve", "Decline"]);
    expect(labels(defaults.menu)).toEqual(["Always allow this session", "Cancel"]);
    const offered = approvalAnswers({
      options: [
        { decision: "acceptAlways", label: "Always", prominent: true },
        { decision: "accept", label: "Yes" },
        { decision: "acceptForSession", label: "This session", warning: "Applies to every file" },
      ],
    });
    expect(offered.approve?.label).toBe("Yes");
    expect(offered.decline).toBeUndefined();
    expect(labels(offered.prominent)).toEqual(["Always"]);
    expect(labels(offered.menu)).toEqual(["This session"]);
  });

  it("ends a discussion recorded without a message when the agent asks again in its turn", () => {
    const at = (seconds: number) => DateTime.add(v2Now, { seconds });
    const discussedA = approvalRequest("a", {
      status: "resolved",
      resolvedAt: at(2),
      decision: "decline",
      discussed: true,
    });
    const statusOfA = (
      status: Parameters<typeof withTurn>[0],
      others: OrchestrationV2ClientThreadProjection["runtimeRequests"],
    ) =>
      createApprovalCardsProjector()({
        ...withTurn(status, [discussedA, ...others]),
        turnItems: [],
      }).statuses.get(discussedA.id);
    // B was already open when the user discussed A.
    expect(statusOfA("running", [approvalRequest("b", { createdAt: at(1) })])).toBe("discussing");
    const question = {
      ...approvalRequest("question", { createdAt: at(3) }),
      kind: "user_input" as const,
    };
    expect(statusOfA("running", [question])).toBe("discussing");
    expect(statusOfA("running", [approvalRequest("again", { createdAt: at(3) })])).toBe(
      "discussed",
    );
    const otherTurn = approvalRequest("elsewhere", {
      createdAt: at(3),
      providerTurnId: ProviderTurnId.make("other-turn"),
    });
    expect(statusOfA("running", [otherTurn])).toBe("discussing");
    expect(statusOfA("completed", [])).toBe("discussed");
  });

  it("keeps a discussion open until its run ends or the agent asks again in that run", () => {
    const at = (seconds: number) => DateTime.add(v2Now, { seconds });
    const discussed = approvalRequest("discussed", {
      status: "resolved",
      resolvedAt: at(1),
      decision: "decline",
      discussed: true,
    });
    const discussion = {
      id: RunId.make("discussion-run"),
      threadId: v2Projection.thread.id,
      ordinal: 2,
      providerInstanceId: ProviderInstanceId.make("claude"),
      modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet" },
      providerThreadId: null,
      userMessageId: approvalDiscussionMessageId(discussed.id),
      rootNodeId: null,
      activeAttemptId: null,
      status: "queued",
      requestedAt: at(1),
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    } satisfies OrchestrationV2ClientThreadProjection["runs"][number];
    const discussionTurn = {
      id: ProviderTurnId.make("discussion-turn"),
      providerThreadId: ProviderThreadId.make("provider-thread"),
      nodeId: NodeId.make("discussion-node"),
      runAttemptId: RunAttemptId.make("discussion-attempt"),
      nativeTurnRef: null,
      ordinal: 2,
      status: "running",
      startedAt: at(3),
      completedAt: null,
    } satisfies OrchestrationV2ClientThreadProjection["providerTurns"][number];
    const discussionAttempt = {
      id: RunAttemptId.make("discussion-attempt"),
      runId: discussion.id,
      attemptOrdinal: 1,
      rootNodeId: NodeId.make("discussion-node"),
      providerInstanceId: ProviderInstanceId.make("claude"),
      providerThreadId: ProviderThreadId.make("provider-thread"),
      providerTurnId: discussionTurn.id,
      reason: "initial",
      status: "running",
      startedAt: at(3),
      completedAt: null,
    } satisfies OrchestrationV2ClientThreadProjection["attempts"][number];
    const statusOf = (
      runs: OrchestrationV2ClientThreadProjection["runs"],
      others: OrchestrationV2ClientThreadProjection["runtimeRequests"] = [],
    ) => {
      const projection = withTurn("completed", [discussed, ...others]);
      return createApprovalCardsProjector()({
        ...projection,
        runs,
        attempts: [discussionAttempt],
        providerTurns: [...projection.providerTurns, discussionTurn],
        turnItems: [],
      }).statuses.get(discussed.id);
    };
    // The discussed turn has ended and the discussion waits behind another run.
    expect(statusOf([discussion])).toBe("discussion-queued");
    const running = { ...discussion, status: "running" as const, startedAt: at(3) };
    expect(statusOf([running])).toBe("discussing");
    // A parallel call from the discussed turn is not the discussion asking again, whenever it lands.
    expect(statusOf([running], [approvalRequest("parallel", { createdAt: at(4) })])).toBe(
      "discussing",
    );
    // An approval in the discussion run ends it, even in the clock tick the run started.
    const again = approvalRequest("again", { createdAt: at(3), providerTurnId: discussionTurn.id });
    expect(statusOf([running], [again])).toBe("discussed");
    expect(statusOf([{ ...running, status: "completed", completedAt: at(5) }])).toBe("discussed");
    expect(statusOf([{ ...discussion, status: "cancelled" }])).toBe("discussed");
    const merged = {
      ...discussion,
      id: RunId.make("merged"),
      status: "cancelled" as const,
      mergedIntoRunId: RunId.make("host"),
    };
    const host = {
      ...running,
      id: RunId.make("host"),
      userMessageId: MessageId.make("other"),
      inputMessageIds: [MessageId.make("other"), approvalDiscussionMessageId(discussed.id)],
    };
    expect(statusOf([merged, host])).toBe("discussing");
  });

  it("keeps the discussed card and its statuses while nothing they show changes", () => {
    const discussed = approvalRequest("discussed", {
      status: "resolved",
      resolvedAt: v2Now,
      decision: "decline",
      discussed: true,
    });
    const project = createApprovalCardsProjector();
    const first = project({ ...withTurn("running", [discussed]), turnItems: [] });
    expect(first.discussing?.requestId).toBe(discussed.id);
    expect(project({ ...withTurn("running", [{ ...discussed }]), turnItems: [] })).toBe(first);
    expect(project({ ...withTurn("completed", [discussed]), turnItems: [] }).discussing).toBeNull();
  });
});

it("restores old text answers without mutating history or replacing unchanged rows", () => {
  const project = createQuestionHistoryProjector();
  const item = projection.turnItems[0]!;
  const row = {
    item,
    position: 0,
    sourceItemId: item.id,
    sourceThreadId: item.threadId,
    visibility: "local" as const,
  };
  const rows = [row];
  const pending = { visibleTurnItems: rows, runtimeRequests: projection.runtimeRequests };
  expect(project(pending)).toBe(rows);
  const answered = {
    ...pending,
    runtimeRequests: [
      {
        ...projection.runtimeRequests[0]!,
        status: "resolved" as const,
        answers: { next: "Continue" },
      },
    ],
  };
  const result = project(answered);
  expect(result[0]?.item).toMatchObject({
    questionAnswer: {
      answers: { next: "Continue" },
      attachmentsByQuestionId: {},
      questionTextById: { next: "What should happen next?" },
    },
  });
  expect(row.item).not.toHaveProperty("questionAnswer");
  expect(project(answered)).toBe(result);
  expect(project({ ...answered, visibleTurnItems: [...rows] })[0]).toBe(result[0]);
});

type QuestionItem = Extract<
  OrchestrationV2ClientThreadProjection["turnItems"][number],
  { readonly type: "user_input_request" }
>;

describe("question history through exact row replacements", () => {
  const baseItem = {
    threadId: v2Projection.thread.id,
    runId: null,
    nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    status: "running" as const,
    title: null,
    startedAt: v2Now,
    completedAt: null,
    updatedAt: v2Now,
  };
  const assistantItem = (ordinal: number, text = "Hel") => ({
    ...baseItem,
    id: TurnItemId.make(`assistant-${ordinal}`),
    ordinal,
    type: "assistant_message" as const,
    messageId: MessageId.make(`message-${ordinal}`),
    text,
    streaming: true,
  });
  const localRow = (
    item: OrchestrationV2ClientThreadProjection["turnItems"][number],
    position: number,
  ) => ({
    item,
    position,
    sourceItemId: item.id,
    sourceThreadId: item.threadId,
    visibility: "local" as const,
  });
  const updated = (
    current: OrchestrationV2ClientThreadProjection,
    item: OrchestrationV2ClientThreadProjection["turnItems"][number],
  ) =>
    applyOrchestrationV2ProjectionEvent(current, {
      id: EventId.make(`event-${item.id}`),
      type: "turn-item.updated",
      threadId: current.thread.id,
      occurredAt: v2Now,
      payload: item,
    })!;

  it("reads only the replaced row and leaves the request index alone", () => {
    const size = 1_000;
    const counts = { items: 0, requestIds: 0 };
    const items = Array.from({ length: size }, (_, index) => assistantItem(index));
    const countedRows = items.map((item, index) => {
      const row = localRow(item, index);
      return Object.defineProperty(row, "item", {
        enumerable: true,
        get: () => {
          counts.items += 1;
          return item;
        },
      });
    });
    const countedRequests = Array.from({ length: 400 }, (_, index) => {
      const request = {
        ...projection.runtimeRequests[0]!,
        id: RuntimeRequestId.make(`request-${index}`),
      };
      return Object.defineProperty(request, "id", {
        enumerable: true,
        get: () => {
          counts.requestIds += 1;
          return RuntimeRequestId.make(`request-${index}`);
        },
      });
    });
    const initial: OrchestrationV2ClientThreadProjection = {
      ...v2Projection,
      turnItems: items,
      visibleTurnItems: countedRows,
      runtimeRequests: countedRequests,
    };
    const project = createQuestionHistoryProjector();
    const scan = (current: OrchestrationV2ClientThreadProjection) => {
      counts.items = 0;
      counts.requestIds = 0;
      const result = project(current);
      return { result, ...counts };
    };
    expect(scan(initial)).toMatchObject({ items: size, requestIds: 400 });

    const adjacent = updated(initial, assistantItem(size - 1, "Hello"));
    const hinted = scan(adjacent);
    expect(hinted.result).toBe(adjacent.visibleTurnItems);
    expect(hinted).toMatchObject({ items: 0, requestIds: 0 });

    // A skipped delta has no hint for this exact pair, so it scans again.
    const skipped = updated(
      updated(adjacent, assistantItem(size - 1, "Hello t")),
      assistantItem(size - 1, "Hello there"),
    );
    const fallback = scan(skipped);
    expect(fallback.result).toBe(skipped.visibleTurnItems);
    expect(fallback).toMatchObject({ items: size - 1, requestIds: 0 });
  });

  it("matches a full projection through streamed rows, request changes and answers", () => {
    const question = projection.turnItems[0] as QuestionItem;
    const resolved = (answers: Record<string, string>) => ({
      ...projection.runtimeRequests[0]!,
      status: "resolved" as const,
      answers,
    });
    const explicitRequestId = RuntimeRequestId.make("explicit-question");
    const explicitAnswer = {
      requestId: explicitRequestId,
      answers: { next: "Explicit" },
      attachmentsByQuestionId: {},
      questionTextById: { next: "What should happen next?" },
    };
    const unanswered: QuestionItem = {
      ...question,
      id: TurnItemId.make("explicit-question-item"),
      ordinal: 1,
      requestId: explicitRequestId,
    };
    const explicit: QuestionItem = { ...unanswered, questionAnswer: explicitAnswer };
    const explicitRequest = {
      ...resolved({ next: "From request" }),
      id: explicitRequestId,
    };
    const stream = assistantItem(2);
    const inherited = {
      ...localRow({ ...question, id: TurnItemId.make("inherited-question-item") }, 3),
      visibility: "inherited" as const,
      sourceThreadId: ThreadId.make("parent-thread"),
    };
    const turnItems = [question, explicit, stream];
    let current: OrchestrationV2ClientThreadProjection = {
      ...v2Projection,
      turnItems,
      visibleTurnItems: [...turnItems.map(localRow), inherited],
      runtimeRequests: [projection.runtimeRequests[0]!, explicitRequest],
    };
    const project = createQuestionHistoryProjector();
    const step = (next: OrchestrationV2ClientThreadProjection) => {
      current = next;
      const result = project(next);
      expect(result).toEqual(createQuestionHistoryProjector()(next));
      return result;
    };
    const answerOf = (rows: ReadonlyArray<{ readonly item: unknown }>, index: number) =>
      (rows[index]!.item as { readonly questionAnswer?: { readonly answers: unknown } })
        .questionAnswer?.answers;

    expect(step(current)).toBe(current.visibleTurnItems);
    expect(step(updated(current, assistantItem(2, "Hello")))).toBe(current.visibleTurnItems);

    // The last duplicate request wins, and every row asking it gets the answer.
    const answered = step({
      ...current,
      runtimeRequests: [
        projection.runtimeRequests[0]!,
        resolved({ next: "Continue" }),
        explicitRequest,
      ],
    });
    expect(answerOf(answered, 0)).toEqual({ next: "Continue" });
    expect(answerOf(answered, 1)).toEqual({ next: "Explicit" });
    expect(answerOf(answered, 3)).toEqual({ next: "Continue" });

    const whileOverlaid = step(updated(current, assistantItem(2, "Hello there")));
    expect(whileOverlaid[0]).toBe(answered[0]);
    expect(whileOverlaid[3]).toBe(answered[3]);

    const changedAnswer = step({
      ...current,
      runtimeRequests: [resolved({ next: "Stop" }), explicitRequest],
    });
    expect(answerOf(changedAnswer, 0)).toEqual({ next: "Stop" });

    const reopened = step({
      ...current,
      runtimeRequests: [projection.runtimeRequests[0]!, explicitRequest],
    });
    expect(reopened).toBe(current.visibleTurnItems);

    // Dropping an explicit answer falls back to its resolved request.
    const restored = step(updated(current, unanswered));
    expect(answerOf(restored, 1)).toEqual({ next: "From request" });

    const retitled: QuestionItem = {
      ...unanswered,
      questions: [{ ...question.questions[0]!, question: "Now what?" }],
    };
    const retitledRows = step(updated(current, retitled));
    expect(retitledRows[1]!.item).toMatchObject({
      questionAnswer: { questionTextById: { next: "Now what?" } },
    });
  });
});

it("keeps a discussed child approval in the parent while the child's agent explains it", () => {
  const environmentId = EnvironmentId.make("local");
  const root = v2ThreadShell;
  const parent = { environmentId, threadId: root.id };
  const approval: ThreadPendingApproval = {
    requestId: RuntimeRequestId.make("child-approval"),
    requestKind: "command",
    createdAt: "2026-10-19T00:00:00Z",
    detail: "rm -rf build",
    responseCapability: "live",
    supportsDiscuss: true,
  };
  const child = (fields: Partial<OrchestrationV2ThreadShell>) => ({
    ...root,
    id: ThreadId.make("child"),
    title: "Cleanup",
    creationSource: "mcp" as const,
    status: "running" as const,
    activityRunStatus: "running" as const,
    lineage: {
      ...root.lineage,
      parentThreadId: root.id,
      relationshipToParent: "subagent" as const,
    },
    ...fields,
  });
  const asking = child({
    pendingRuntimeRequest: { id: approval.requestId, kind: "command", createdAt: v2Now },
  });
  const discussing = child({ discussingApproval: true });
  const snapshot = Atom.make<OrchestrationV2ShellSnapshot | null>({
    ...v2ShellSnapshot,
    threads: [root, asking],
  });
  const shells = createEnvironmentThreadShellAtoms({
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map([
        [
          environmentId,
          {
            target: new PrimaryConnectionTarget({
              environmentId,
              label: "Environment",
              httpBaseUrl: "https://example.test",
              wsBaseUrl: "wss://example.test",
            }),
            profile: Option.none(),
            enabled: true,
          },
        ],
      ]),
    }),
    snapshotAtom: () => snapshot,
    hiddenThreadTagsAtom: () => Atom.make(null),
  });
  const pending = Atom.make<PendingThreadRequests | null>({
    approvals: [approval],
    userInputs: [],
  });
  const cards = Atom.make<ThreadApprovalCards>({ statuses: new Map(), discussing: null });
  const approvalsAtom = () =>
    createChildThreadApprovalsAtom({
      childThreadInputsAtom: shells.childThreadInputsAtom,
      pendingRequestsAtom: () => pending,
      approvalCardsAtom: () => cards,
    })(parent);
  const registry = AtomRegistry.make();
  const parentView = approvalsAtom();
  const unmount = registry.mount(parentView);
  const shown = (atom = parentView) =>
    registry.get(atom).map((entry) => [entry.approval.requestId, entry.status]);
  expect(shown()).toEqual([[approval.requestId, "waiting"]]);
  // Discuss resolves the request; only the shell's discussion flag says the child still shows it.
  registry.set(pending, { approvals: [], userInputs: [] });
  registry.set(cards, {
    statuses: new Map([[approval.requestId, "discussing" as const]]),
    discussing: approval,
  });
  registry.set(snapshot, { ...v2ShellSnapshot, threads: [root, discussing] });
  expect(shown()).toEqual([[approval.requestId, "discussing"]]);
  // A parent opened only now finds the discussion through the child's shell.
  const freshView = approvalsAtom();
  const unmountFresh = registry.mount(freshView);
  expect(shown(freshView)).toEqual([[approval.requestId, "discussing"]]);
  unmountFresh();
  registry.set(cards, {
    statuses: new Map([[approval.requestId, "discussed" as const]]),
    discussing: null,
  });
  registry.set(snapshot, {
    ...v2ShellSnapshot,
    threads: [root, child({ status: "completed", activityRunStatus: null })],
  });
  expect(shown()).toEqual([]);
  unmount();
  registry.dispose();
});

it("loads only child approvals and retains their destination across environments", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const parent = { environmentId: local, threadId: ThreadId.make("parent") };
  const childId = ThreadId.make("child");
  const children = Atom.make(
    [local, remote].map((environmentId) => ({
      ...presentThreadShell(environmentId, v2ThreadShell),
      id: childId,
      title: environmentId,
      hasPendingApprovals: true,
    })),
  );
  const details = Atom.family((key: string) =>
    Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: RuntimeRequestId.make(key),
          requestKind: "command",
          createdAt: "2026-10-19T00:00:00Z",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    }),
  );
  const readDetails = vi.fn((ref: ScopedThreadRef) => details(threadKey(ref)));
  const approvalsAtom = createChildThreadApprovalsAtom({
    childThreadInputsAtom: () => children,
    pendingRequestsAtom: readDetails,
  });
  const registry = AtomRegistry.make();
  const unmount = registry.mount(approvalsAtom(parent));
  const pending = registry.get(approvalsAtom(parent));
  expect(pending.map((entry) => entry.thread)).toEqual(
    [local, remote].map((environmentId) => ({ environmentId, threadId: childId })),
  );
  expect(pending.map((entry) => entry.title)).toEqual(["local", "remote"]);
  registry.set(details(threadKey({ environmentId: remote, threadId: childId })), {
    approvals: [],
    userInputs: [],
  });
  expect(registry.get(approvalsAtom(parent))).toEqual([pending[0]]);
  readDetails.mockClear();
  registry.set(
    children,
    registry
      .get(children)
      .map((child) => ({ ...child, hasPendingApprovals: false, hasPendingUserInput: true })),
  );
  expect(registry.get(approvalsAtom(parent))).toEqual([]);
  expect(readDetails).not.toHaveBeenCalled();
  unmount();
  registry.dispose();
});

describe("what a standing answer allows", () => {
  const options = [
    { decision: "accept" as const, label: "Approve" },
    {
      decision: "acceptForSession" as const,
      label: "Always allow this session",
      allows: "Allows every file edit.",
      lasts: "Lasts until the agent's process ends.",
    },
  ];
  const text = "Allows every file edit. Lasts until the agent's process ends.";

  it("is on the card before the answer and in the record after it", () => {
    expect(approvalGrantNotes({ options })).toEqual([{ label: "Always allow this session", text }]);
    expect(approvalAnswerHelp(options[1]!)).toBe(text);
    expect(approvalStatusHelp("always-allowed", { options })).toBe(text);
    expect(approvalStatusHelp("approved", { options })).toBe("You approved this.");
  });

  const lasts = "Ends with a restart.";
  const repeat = repeatCommand("npm test", lasts);
  const both = { options: approvalChoices({ kind: "command", lasts }), repeat };

  it("tells this command from everything, and says a shared end once", () => {
    expect(approvalGrantNotes(both)).toEqual([
      { label: "Always allow this command", text: "Only `npm test` in this folder." },
      { label: "Allow all commands", text: "Every command from this agent, without asking." },
      { text: "Both end with a restart." },
    ]);
    const more = { ...both, repeat: { ...repeat, lasts: `${lasts} The agent may remember it.` } };
    expect(approvalGrantNotes(more).map(({ text: note }) => note)).toEqual([
      "Only `npm test` in this folder. The agent may remember it.",
      "Every command from this agent, without asking.",
      "Both end with a restart.",
    ]);
    expect(approvalGrantNotes({ ...both, options: approvalChoices() })).toEqual([
      { label: "Always allow this command", text: `Only \`npm test\` in this folder. ${lasts}` },
    ]);
  });

  it("answers this command with a plain approval that also asks to repeat it", () => {
    const { approve, prominent, menu } = approvalAnswers(both);
    expect(approve).toEqual({ decision: "accept", label: "Approve once" });
    expect(
      prominent.map((answer) => [answer.label, answer.decision, answer.repeat ?? false]),
    ).toEqual([
      ["Always allow this command", "accept", true],
      ["Allow all commands", "acceptForSession", false],
    ]);
    expect(menu.map(({ label }) => label)).toEqual(["Cancel"]);
  });

  it("records which of the two was chosen", () => {
    expect(approvalStatusHelp("command-allowed", both)).toBe(
      `Only \`npm test\` in this folder. ${lasts}`,
    );
    expect(approvalStatusHelp("always-allowed", both)).toBe(
      `Every command from this agent, without asking. ${lasts}`,
    );
  });

  it("claims nothing where the provider does not say", () => {
    expect(approvalGrantNotes({})).toEqual([]);
    expect(approvalStatusHelp("always-allowed", undefined)).toBe(
      "You approved this and more like it.",
    );
  });
});
