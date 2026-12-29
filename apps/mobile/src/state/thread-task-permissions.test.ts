import {
  AuthOrchestrationOperateScope,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type OrchestrationV2ThreadProjection,
  type ThreadQuestion,
  type RuntimeMode,
  type ServerConfig,
} from "@weave/contracts";
import {
  v2Now,
  v2Projection,
} from "../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import type { DraftComposerImageAttachment } from "../lib/composerImages";
import type { PendingThreadRequests } from "@weave/client-runtime/state/thread-requests";
import { sendApprovalFeedback } from "@weave/client-runtime/state/thread-requests";
import { DateTime } from "effect";
import { AsyncResult, type Atom } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  grantedEnvironments: new Set<string>(),
  connectionState: "connected",
  draft: {
    text: "Keep my draft",
    attachments: [] as DraftComposerImageAttachment[],
    modelSelection: undefined as ModelSelection | undefined,
    runtimeMode: undefined as RuntimeMode | undefined,
    context: undefined as OrchestrationMessageContext | undefined,
  },
  /** The thread's questions as the cards read them, and edits still waiting to save. */
  questions: [] as Array<Pick<ThreadQuestion, "id" | "answer">>,
  pendingNotes: {} as Record<string, string>,
  saveDraft: async () => ({ saved: null }) as unknown,
  serverConfig: null as ServerConfig | null,
  projection: null as OrchestrationV2ThreadProjection | null,
  queueWorkflow: null as unknown,
  pendingRequests: { approvals: [], userInputs: [] } as PendingThreadRequests,
  enqueue: vi.fn(async () => undefined),
  freshPending: false,
  setFreshPending: vi.fn(),
  refreshArmed: false,
  setRefreshArmed: vi.fn((_key: string, armed: boolean) => {
    state.refreshArmed = armed;
  }),
  clearDraft: vi.fn(),
  approve: vi.fn(),
  answer: vi.fn(),
  feedback: vi.fn(),
  updateSettings: vi.fn(),
  releaseRuntimeMode: vi.fn(),
  question: {
    id: "language",
    header: "Language",
    question: "Which language?",
    options: [{ label: "TypeScript", description: "Use the existing code" }],
    multiSelect: false,
  },
  thread: {
    id: "thread",
    environmentId: "secondary",
    lineage: {
      rootThreadId: "thread",
      parentThreadId: null,
      relationshipToParent: null,
    } as { [key: string]: unknown },
    projectId: "project",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    runtime: null as unknown,
    latestRun: null as unknown,
  },
}));

vi.mock("react", () => ({
  useCallback: <A>(callback: A) => callback,
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: <A>(current: A) => ({ current }),
  useMemo: <A>(factory: () => A) => factory(),
  useState: <A>(initial: A | (() => A)) => [
    typeof initial === "function" ? (initial as () => A)() : initial,
    vi.fn(),
  ],
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("../lib/attachmentUpload", () => ({ prepareTurnAttachments: vi.fn() }));
vi.mock("../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("./queued-run-edit", () => ({
  useQueuedRunEdit: () => null,
  getQueuedRunEdit: () => null,
}));
vi.mock("./preferences", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return { mobilePreferencesAtom: Atom.make(AsyncResult.success({})) };
});
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("@effect/atom-react", async () => {
  const { appAtomRegistry } = await import("./atom-registry");
  return { useAtomValue: <A>(atom: Atom.Atom<A>) => appAtomRegistry.get(atom) };
});
vi.mock("./entities", () => ({ useServerConfigs: () => new Map() }));
vi.mock("./session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope && state.grantedEnvironments.has(environmentId),
}));
vi.mock("./use-thread-selection", () => ({
  useThreadSelection: () => ({
    selectedThread: state.thread,
    selectedThreadDetailRef:
      state.thread === null
        ? null
        : { environmentId: state.thread.environmentId, threadId: state.thread.id },
    selectedThreadCreation: null,
    selectedEnvironmentRuntime: {
      connectionState: state.connectionState,
      serverConfig: state.serverConfig,
    },
  }),
}));
vi.mock("./use-thread-detail", () => ({
  useSelectedThreadProjection: () =>
    state.projection === null ? null : { projection: state.projection },
  useSelectedThreadVisibleTurnItems: () => [],
}));
vi.mock("./use-atom-command", () => ({ useAtomCommand: <A>(command: A) => command }));
vi.mock("./shell", () => ({ environmentShell: {} }));
vi.mock("./threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: { threadShellAtom: () => Atom.make(state.thread) },
    environmentThreadDetails: {
      queueWorkflowAtom: () => Atom.make(state.queueWorkflow),
      checkpointSummariesAtom: () => Atom.make([]),
      sequenceAtom: () => Atom.make(0),
      pendingRequestsAtom: () => Atom.make(state.pendingRequests),
    },
    threadEnvironment: {
      respondToApproval: state.approve,
      respondToUserInput: state.answer,
      uploadFeedback: state.feedback,
    },
  };
});
vi.mock("./use-thread-outbox", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    dispatchingQueuedMessageIdAtom: Atom.make(null),
    retryingQueuedMessageIdsAtom: Atom.make({}),
    useThreadOutboxMessages: () => ({}),
  };
});
vi.mock("./thread-outbox", () => ({ enqueueThreadOutboxMessage: state.enqueue }));
vi.mock("./thread-questions", () => ({
  useThreadQuestionsWorkspace: () => ({ workspace: { questions: state.questions } }),
}));
vi.mock("../features/threads/questions/questionDrafts", () => ({
  questionDraft: (_threadRef: unknown, questionId: string) => ({
    pending: () => {
      const notes = state.pendingNotes[questionId];
      return notes === undefined ? null : { chosenOptionIds: [], notes };
    },
    flush: () => state.saveDraft(),
  }),
}));
vi.mock("./composer-attachment-uploads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    composerAttachmentUploadsAtom: Atom.make({}),
    composerAttachmentUploadBlockReason: () => null,
    composerAttachmentsStillUploading: () => false,
  };
});
vi.mock("./use-composer-drafts", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    composerDraftsAtom: Atom.make({}),
    composerContextImportsAtom: Atom.make({}),
    getComposerDraftSnapshot: () => state.draft,
    isFreshSessionPending: () => state.freshPending,
    setFreshSessionPending: state.setFreshPending,
    isSideChatRefreshArmed: () => state.refreshArmed,
    setSideChatRefreshArmed: state.setRefreshArmed,
    clearComposerDraftContent: state.clearDraft,
    clearComposerDraft: state.clearDraft,
    setComposerDraftText: (_key: string, text: string) => {
      state.draft.text = text;
    },
    updateComposerDraftSettings: state.updateSettings,
    releaseComposerDraftRuntimeMode: state.releaseRuntimeMode,
    ensureComposerDraftsLoaded: () => {},
    scheduleUnusedComposerAttachmentCleanup: () => {},
    appendComposerDraftAttachments: vi.fn(),
    appendComposerDraftText: vi.fn(),
    mergeComposerDraftContent: vi.fn(),
    removeComposerDraftAttachment: vi.fn(),
    useComposerDraft: () => state.draft,
    useComposerDraftSettings: () => state.draft,
    questionAttachmentDraftsAtom: () => Atom.make({}),
  };
});
vi.mock("../lib/composerImages", () => ({
  convertPastedImagesToAttachments: vi.fn(),
  pickComposerFiles: vi.fn(),
  pickComposerMedia: vi.fn(),
}));
vi.mock("../lib/commandMetadata", () => ({
  makeQueuedMessageMetadata: () => ({
    messageId: "message",
    commandId: "command",
    createdAt: "2026-09-05T00:00:00.000Z",
  }),
}));
vi.mock("../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("./use-remote-environment-registry", () => ({ setPendingConnectionError: vi.fn() }));

import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import { Alert } from "react-native";
import { appAtomRegistry } from "./atom-registry";
import { setThreadComposerError, threadComposerErrorsAtom } from "./thread-composer-error";
import { useThreadComposerState } from "./use-thread-composer-state";
import { useSelectedThreadRequests } from "./use-selected-thread-requests";

const NO_SIDE_CHATS = { startSideChat: async () => false };

beforeEach(() => {
  appAtomRegistry.set(threadComposerErrorsAtom, {});
  state.grantedEnvironments = new Set(["primary"]);
  state.connectionState = "connected";
  state.draft = {
    text: "Keep my draft",
    attachments: [],
    modelSelection: undefined,
    runtimeMode: undefined,
    context: undefined,
  };
  state.questions = [];
  state.pendingNotes = {};
  state.saveDraft = async () => ({ saved: null });
  state.freshPending = false;
  state.refreshArmed = false;
  state.thread.lineage = {
    rootThreadId: "thread",
    parentThreadId: null,
    relationshipToParent: null,
  };
  state.thread.latestRun = null;
  state.thread.runtime = null;
  state.queueWorkflow = null;
  state.projection = null;
  state.serverConfig = {
    providers: [{ instanceId: "codex", driver: "codex", enabled: true }],
    environment: { capabilities: {} },
  } as unknown as ServerConfig;
  state.pendingRequests = {
    approvals: [
      {
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        createdAt: "2026-09-05T00:00:00.000Z",
        responseCapability: "live",
      },
    ],
    userInputs: [],
  };
  vi.clearAllMocks();
  state.approve.mockResolvedValue(AsyncResult.success(undefined));
  state.answer.mockResolvedValue(AsyncResult.success(undefined));
  state.feedback.mockResolvedValue(AsyncResult.success({ feedbackId: "feedback" }));
});

describe("mobile Discuss notes", () => {
  it("queues a question's Discuss reference with the note its card holds when sent", async () => {
    state.grantedEnvironments.add("secondary");
    const reference = waitingItemDiscussRecord({
      itemKind: "question",
      key: "Q19",
      ref: "Q19",
      title: "Set up the proxy",
    });
    state.draft = {
      ...state.draft,
      text: `${formatComposerContextReference(reference)} Thoughts?`,
      context: { version: 1, records: [reference] },
    };
    state.questions = [
      {
        id: "Q19",
        answer: { chosenOptionIds: [], notes: "why do we need the proxy?", submittedAt: null },
      },
    ];
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    expect(await composer.onSendMessage()).toBe("message");
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        context: { version: 1, records: [{ ...reference, note: "why do we need the proxy?" }] },
      }),
    );
    // An edit still saving is what the card shows, so it is what goes.
    state.pendingNotes = { Q19: "why the proxy, really?" };
    await composer.onSendMessage();
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        context: { version: 1, records: [{ ...reference, note: "why the proxy, really?" }] },
      }),
    );
  });

  it("waits for a discussed card's note to save before queueing the message", async () => {
    state.grantedEnvironments.add("secondary");
    const reference = waitingItemDiscussRecord({
      itemKind: "question",
      key: "Q19",
      ref: "Q19",
      title: "Set up the proxy",
    });
    state.draft = {
      ...state.draft,
      text: `${formatComposerContextReference(reference)} Thoughts?`,
      context: { version: 1, records: [reference] },
    };
    state.questions = [
      { id: "Q19", answer: { chosenOptionIds: [], notes: "an older note", submittedAt: null } },
    ];
    state.pendingNotes = { Q19: "typed just before Send" };
    let finishSave = () => {};
    state.saveDraft = () =>
      new Promise((resolve) => {
        finishSave = () => {
          state.pendingNotes = {};
          resolve({ saved: null });
        };
      });
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    const sending = composer.onSendMessage();
    await Promise.resolve();
    expect(state.enqueue).not.toHaveBeenCalled();
    finishSave();
    expect(await sending).toBe("message");
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        context: { version: 1, records: [{ ...reference, note: "typed just before Send" }] },
      }),
    );
  });
});

describe("mobile task permissions", () => {
  it("consumes an approval reply without queueing a parent message", async () => {
    state.grantedEnvironments.add("secondary");
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    const requests = useSelectedThreadRequests();
    const approval = { ...state.pendingRequests.approvals[0]!, supportsFeedback: true };
    const messageId = await composer.onSendMessage(undefined, async (text) =>
      (await sendApprovalFeedback(approval, text, requests.onRespondToApproval))
        ? "responded"
        : false,
    );
    expect(messageId).toBeNull();
    expect(state.approve).toHaveBeenCalledWith({
      environmentId: "secondary",
      input: {
        threadId: "thread",
        requestId: "approval",
        decision: "decline",
        feedback: "Keep my draft",
      },
    });
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.clearDraft).toHaveBeenCalledOnce();
  });

  it("preserves a draft changed during an approval reply and never sends it to the parent", async () => {
    state.grantedEnvironments.add("secondary");
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    const beforeDispatch = async () => {
      state.draft = { ...state.draft, text: "New feedback" };
      return "responded" as const;
    };
    expect(await composer.onSendMessage(undefined, beforeDispatch)).toBeNull();
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.clearDraft).not.toHaveBeenCalled();
    expect(state.draft.text).toBe("New feedback");
  });

  it("keeps a connected read-only task's draft instead of queueing it with another environment's grant", async () => {
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    expect(await composer.onSendMessage()).toBeNull();
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.clearDraft).not.toHaveBeenCalled();
    composer.onChangeDraftMessage("Edited locally");
    expect(state.draft.text).toBe("Edited locally");
  });

  it("says before sending whether the message waits behind the running turn", async () => {
    state.grantedEnvironments.add("secondary");
    const joinsQueue = async (choice?: "queue" | "steer") => {
      const sends: boolean[] = [];
      await useThreadComposerState(NO_SIDE_CHATS).onSendMessage(choice, undefined, (send) =>
        sends.push(send.joinsQueue),
      );
      return sends;
    };
    expect(await joinsQueue()).toEqual([false]);
    state.thread.runtime = { status: "running", activeRunId: "run" };
    expect(await joinsQueue()).toEqual([true]);
    state.queueWorkflow = { canPromoteToSteer: true, queuedRuns: [], activeRun: null };
    expect(await joinsQueue("queue")).toEqual([true]);
    expect(await joinsQueue("steer")).toEqual([false]);
  });

  it("queues a message without an access level when the user changed none", async () => {
    state.grantedEnvironments.add("secondary");
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    expect(await composer.onSendMessage()).toBe("message");
    // The thread's committed level must not ride along; another device may change it first.
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.not.objectContaining({
        runtimeMode: expect.anything(),
        runtimeModeChange: expect.anything(),
      }),
    );
  });

  it("queues an explicit runtimeModeChange with the message on a capable server, then releases the pick", async () => {
    state.grantedEnvironments.add("secondary");
    state.serverConfig = {
      ...state.serverConfig,
      environment: { capabilities: { runtimeModeApply: true } },
    } as ServerConfig;
    state.draft = { ...state.draft, runtimeMode: "approval-required" };
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    expect(await composer.onSendMessage()).toBe("message");
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runtimeModeChange: { from: "full-access", to: "approval-required" },
      }),
    );
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ runtimeMode: expect.anything() }),
    );
    await vi.waitFor(() =>
      expect(state.releaseRuntimeMode).toHaveBeenCalledWith(
        "secondary:thread",
        "approval-required",
      ),
    );
  });

  it("blocks sending a pending access level when the host lacks runtimeModeApply support", async () => {
    state.grantedEnvironments.add("secondary");
    state.serverConfig = {
      ...state.serverConfig,
      environment: { capabilities: {} },
    } as ServerConfig;
    state.draft = { ...state.draft, runtimeMode: "approval-required" };
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    expect(await composer.onSendMessage()).toBeNull();
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.releaseRuntimeMode).not.toHaveBeenCalled();
  });

  it("keeps an armed fresh session for the message after an approval redirect", async () => {
    state.grantedEnvironments.add("secondary");
    state.freshPending = true;
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    expect(await composer.onSendMessage(undefined, async () => true)).toBe("message");
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ freshContext: true }),
    );
    expect(state.setFreshPending).not.toHaveBeenCalled();
    expect(await composer.onSendMessage()).toBe("message");
    expect(state.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ freshContext: true }));
    expect(state.setFreshPending).toHaveBeenCalledWith("secondary:thread", false);
  });

  describe("side-chat newest context", () => {
    const armSideChat = () => {
      state.grantedEnvironments.add("secondary");
      state.serverConfig = {
        ...state.serverConfig,
        environment: { capabilities: { sideChatContextRefresh: true } },
      } as ServerConfig;
      state.thread.lineage = { ...state.thread.lineage, parentThreadId: "parent", sideChat: true };
      state.refreshArmed = true;
    };

    it("carries the refresh on the next message only, then disarms", async () => {
      armSideChat();
      const composer = useThreadComposerState(NO_SIDE_CHATS);
      expect(await composer.onSendMessage()).toBe("message");
      expect(state.enqueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: "Keep my draft", refreshSideChatContext: true }),
      );
      expect(state.setRefreshArmed).toHaveBeenCalledWith("secondary:thread", false);
      expect(await composer.onSendMessage()).toBe("message");
      expect(state.enqueue).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ refreshSideChatContext: true }),
      );
    });

    it.each([
      [
        "slash text",
        () => {
          state.draft.text = "/review";
        },
        undefined,
      ],
      [
        "a fresh-session send",
        () => {
          state.freshPending = true;
        },
        undefined,
      ],
      ["an approval redirect", () => {}, async () => true as const],
    ])("stays armed through %s", async (_case, arrange, beforeDispatch) => {
      armSideChat();
      arrange();
      const composer = useThreadComposerState(NO_SIDE_CHATS);
      expect(await composer.onSendMessage(undefined, beforeDispatch)).toBe("message");
      expect(state.enqueue).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ refreshSideChatContext: true }),
      );
      expect(state.setRefreshArmed).not.toHaveBeenCalled();
    });

    it("keeps the draft when the server no longer supports the armed refresh", async () => {
      armSideChat();
      state.serverConfig = {
        ...state.serverConfig,
        environment: { capabilities: {} },
      } as ServerConfig;
      const composer = useThreadComposerState(NO_SIDE_CHATS);
      expect(await composer.onSendMessage()).toBeNull();
      expect(state.enqueue).not.toHaveBeenCalled();
      expect(state.setRefreshArmed).not.toHaveBeenCalled();
    });

    it("does not capture an arm outside its side chat", async () => {
      armSideChat();
      state.thread.lineage = { ...state.thread.lineage, sideChat: undefined };
      const composer = useThreadComposerState(NO_SIDE_CHATS);
      await composer.onSendMessage();
      for (const [queued] of state.enqueue.mock.calls as unknown as [object][]) {
        expect(queued).not.toHaveProperty("refreshSideChatContext");
      }
      expect(state.setRefreshArmed).not.toHaveBeenCalled();
    });

    it("re-arms when the queued message cannot be saved", async () => {
      armSideChat();
      const failedSave = Promise.reject(new Error("disk full"));
      state.enqueue.mockReturnValueOnce(failedSave);
      const composer = useThreadComposerState(NO_SIDE_CHATS);
      await composer.onSendMessage();
      // The composer's rejection handler was attached first, so it has run by now.
      await failedSave.catch(() => {});
      expect(state.refreshArmed).toBe(true);
      expect(state.setRefreshArmed.mock.calls).toEqual([
        ["secondary:thread", false],
        ["secondary:thread", true],
      ]);
    });
  });

  it("sends into a stale thread without inserting a compaction", async () => {
    state.grantedEnvironments.add("secondary");
    state.projection = {
      thread: {
        ...state.thread,
        activeProviderThreadId: null,
        lineage: { rootThreadId: "thread", parentThreadId: null, relationshipToParent: null },
      },
      runs: [],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      plans: [],
      turnItems: [],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems: [],
      updatedAt: DateTime.makeUnsafe(0),
    } as unknown as OrchestrationV2ThreadProjection;
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    await composer.onSendMessage();
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ compactBeforeSend: true }),
    );
    state.freshPending = true;
    await composer.onSendMessage();
    expect(state.enqueue).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ compactBeforeSend: true }),
    );
    expect(state.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ freshContext: true }));
  });

  it("sends a typed /clear with an approval redirect as that reply's text", async () => {
    state.grantedEnvironments.add("secondary");
    state.serverConfig = {
      ...state.serverConfig,
      environment: { capabilities: { freshContext: true } },
    } as ServerConfig;
    state.thread.latestRun = { runId: "run" };
    state.draft = { ...state.draft, text: "/clear" };
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    const beforeDispatch = vi.fn(async () => "responded" as const);
    expect(await composer.onSendMessage(undefined, beforeDispatch)).toBeNull();
    expect(beforeDispatch).toHaveBeenCalledWith("/clear", false);
    expect(state.setFreshPending).not.toHaveBeenCalled();
  });

  it("queues a typed /side as this message when the user keeps the approval waiting", async () => {
    state.grantedEnvironments.add("secondary");
    state.serverConfig = {
      ...state.serverConfig,
      environment: { capabilities: { sideChats: true } },
    } as ServerConfig;
    state.draft = { ...state.draft, text: "/side why does this fail?" };
    state.thread.runtime = { status: "running" };
    state.queueWorkflow = { canPromoteToSteer: true, queuedRuns: [], activeRun: null };
    const startSideChat = vi.fn(async () => true);
    const beforeDispatch = vi.fn(async () => "queue" as const);
    const composer = useThreadComposerState({ startSideChat });
    expect(await composer.onSendMessage(undefined, beforeDispatch)).toBe("message");
    expect(beforeDispatch).toHaveBeenCalledOnce();
    expect(startSideChat).not.toHaveBeenCalled();
    expect(state.enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: "/side why does this fail?", dispatchMode: "queue" }),
    );
  });

  it("starts a side chat for /side instead of sending to the thread", async () => {
    state.grantedEnvironments.add("secondary");
    state.serverConfig = {
      ...state.serverConfig,
      environment: { capabilities: { sideChats: true } },
    } as ServerConfig;
    // The thread gets the composer's mode and model only on its next send.
    const selection: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "xhigh" }],
    };
    state.draft = {
      ...state.draft,
      text: "/side why does this fail?",
      modelSelection: selection,
      runtimeMode: "approval-required",
    };
    const startSideChat = vi.fn(async () => true);
    const composer = useThreadComposerState({ startSideChat });
    expect(composer.sideChatUnavailableReason).toBeNull();
    expect(await composer.onSendMessage()).toBeNull();
    expect(startSideChat).toHaveBeenCalledExactlyOnceWith(
      { environmentId: "secondary", threadId: "thread" },
      "why does this fail?",
      { runtimeMode: "approval-required", modelSelection: selection },
    );
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.clearDraft).toHaveBeenCalled();

    // An attachment added while the side chat starts stays in the draft.
    vi.clearAllMocks();
    startSideChat.mockImplementationOnce(async () => {
      state.draft = {
        ...state.draft,
        attachments: [{ id: "added" } as DraftComposerImageAttachment],
      };
      return true;
    });
    state.draft = { ...state.draft, text: "/side again?", attachments: [] };
    expect(await useThreadComposerState({ startSideChat }).onSendMessage()).toBeNull();
    expect(startSideChat).toHaveBeenCalledOnce();
    expect(state.clearDraft).not.toHaveBeenCalled();
    // A model the send would refuse does not start a side chat either.
    vi.clearAllMocks();
    state.serverConfig = {
      ...state.serverConfig,
      providers: [{ instanceId: "codex", driver: "codex", enabled: false }],
    } as unknown as ServerConfig;
    state.draft = { ...state.draft, attachments: [] };
    expect(await useThreadComposerState({ startSideChat }).onSendMessage()).toBeNull();
    expect(startSideChat).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledOnce();
  });

  it("rechecks a retained send callback before clearing or queueing the draft", async () => {
    state.grantedEnvironments.add("secondary");
    const composer = useThreadComposerState(NO_SIDE_CHATS);
    state.grantedEnvironments.delete("secondary");
    expect(await composer.onSendMessage()).toBeNull();
    expect(state.clearDraft).not.toHaveBeenCalled();
    expect(state.enqueue).not.toHaveBeenCalled();
    state.grantedEnvironments.add("secondary");
    expect(await composer.onSendMessage()).toBe("message");
    expect(state.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: "secondary",
        threadId: "thread",
        text: "Keep my draft",
      }),
    );
  });

  it("keeps a delivery rejection recorded after render when full-screen Send is tapped", async () => {
    state.grantedEnvironments.add("secondary");
    const threadKey = "secondary:thread";
    const composerBeforeError = useThreadComposerState(NO_SIDE_CHATS);

    setThreadComposerError(threadKey, "Selected model is no longer available.", "msg-old");
    expect(await composerBeforeError.onSendMessage()).toBe("message");
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      "Selected model is no longer available.",
    );

    const composerAfterErrorRendered = useThreadComposerState(NO_SIDE_CHATS);
    expect(await composerAfterErrorRendered.onSendMessage()).toBe("message");
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]).toBeUndefined();
  });

  it("rechecks the target environment before an approval response", async () => {
    state.grantedEnvironments.add("secondary");
    const requests = useSelectedThreadRequests();
    state.grantedEnvironments.delete("secondary");
    await requests.onRespondToApproval(RuntimeRequestId.make("approval"), "accept");
    expect(state.approve).not.toHaveBeenCalled();
    state.grantedEnvironments.add("secondary");
    await requests.onRespondToApproval(RuntimeRequestId.make("approval"), "accept");
    expect(state.approve).toHaveBeenCalledWith({
      environmentId: "secondary",
      input: { threadId: "thread", requestId: "approval", decision: "accept" },
    });
  });

  it("keeps answer drafts editable after revocation while blocking their submission", async () => {
    state.pendingRequests = {
      approvals: [],
      userInputs: [
        {
          requestId: RuntimeRequestId.make("input"),
          createdAt: "2026-09-05T00:00:00.000Z",
          responseCapability: "live",
          dismissible: false,
          questions: [state.question],
        },
      ],
    };
    const requestId = RuntimeRequestId.make("input");
    useSelectedThreadRequests().onSelectUserInputOption(requestId, state.question, "TypeScript");
    state.grantedEnvironments.add("secondary");
    const requests = useSelectedThreadRequests();
    expect(requests.activePendingUserInputAnswers).toEqual({ language: "TypeScript" });
    state.grantedEnvironments.delete("secondary");
    await requests.onSubmitUserInput();
    expect(state.answer).not.toHaveBeenCalled();
    expect(useSelectedThreadRequests().activePendingUserInputAnswers).toEqual({
      language: "TypeScript",
    });
    state.grantedEnvironments.add("secondary");
    await requests.onSubmitUserInput();
    expect(state.answer).toHaveBeenCalledWith({
      environmentId: "secondary",
      input: { threadId: "thread", requestId: "input", answers: { language: "TypeScript" } },
    });
  });
});

describe("mobile handoff preview and submission", () => {
  it("follows project enablement and provider availability for the selected destination", async () => {
    state.grantedEnvironments.add("secondary");
    const instanceId = ProviderInstanceId.make("antigravity");
    const projectId = ProjectId.make(state.thread.projectId);
    const selection = { instanceId, model: "gemini" };
    const provider = {
      instanceId,
      driver: ProviderDriverKind.make("antigravity"),
      enabled: false,
      installed: true,
      auth: { status: "authenticated" as const },
      availability: "available" as "available" | "unavailable",
      models: [{ slug: selection.model }],
      slashCommands: [],
    };
    const projectOverride = { enabled: false };
    state.serverConfig = {
      ...state.serverConfig,
      providers: [provider],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: { [instanceId]: { driver: provider.driver, enabled: false } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: projectOverride } },
        },
      },
    } as unknown as ServerConfig;
    state.draft.modelSelection = selection;
    const source = v2Projection.thread.modelSelection;
    state.projection = {
      ...v2Projection,
      runs: [
        {
          id: RunId.make("source-run"),
          threadId: v2Projection.thread.id,
          ordinal: 1,
          providerInstanceId: source.instanceId,
          modelSelection: source,
          providerThreadId: null,
          userMessageId: MessageId.make("source-message"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "completed",
          requestedAt: v2Now,
          startedAt: v2Now,
          completedAt: v2Now,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      visibleTurnItems: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: v2Projection.thread.id,
          sourceItemId: TurnItemId.make("reply"),
          item: {
            id: TurnItemId.make("reply"),
            threadId: v2Projection.thread.id,
            runId: RunId.make("source-run"),
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            type: "assistant_message",
            messageId: MessageId.make("reply"),
            status: "completed",
            title: null,
            text: "Task started",
            streaming: false,
            startedAt: v2Now,
            completedAt: v2Now,
            updatedAt: v2Now,
          },
        },
      ],
    };

    const disabled = useThreadComposerState(NO_SIDE_CHATS);
    expect(disabled.pendingHandoff).toBeNull();
    expect(await disabled.onSendMessage()).toBeNull();
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.clearDraft).not.toHaveBeenCalled();

    projectOverride.enabled = true;
    expect(useThreadComposerState(NO_SIDE_CHATS).pendingHandoff).toEqual({
      from: [source],
      to: selection,
    });

    provider.availability = "unavailable";
    const unavailable = useThreadComposerState(NO_SIDE_CHATS);
    expect(unavailable.pendingHandoff).toBeNull();
    expect(await unavailable.onSendMessage()).toBeNull();
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.clearDraft).not.toHaveBeenCalled();

    provider.availability = "available";
    const available = useThreadComposerState(NO_SIDE_CHATS);
    expect(available.pendingHandoff).toEqual({ from: [source], to: selection });
    expect(await available.onSendMessage()).toBe("message");
    expect(state.enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        modelSelection: selection,
        text: "Keep my draft",
      }),
    );
    expect(state.clearDraft).toHaveBeenCalledTimes(1);
  });
});
