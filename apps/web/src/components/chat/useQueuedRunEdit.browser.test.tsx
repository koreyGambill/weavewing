import type { ThreadStructure } from "@weave/client-runtime/state/shell";
import {
  ComposerContextId,
  EnvironmentId,
  ChatAttachmentId,
  MessageId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { useImperativeHandle, type RefObject } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  threadContextRecord,
} from "@weave/shared/composerContextReferences";
import { toastManager } from "../ui/toast";

import { act, fakeTimers, render } from "../../../test/render";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  queuedRunEditDraftId,
  useComposerDraftStore,
  useComposerThreadDraft,
  type DraftId,
} from "../../composerDraftStore";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import { INLINE_TERMINAL_CONTEXT_PLACEHOLDER } from "../../lib/terminalContext";
import {
  environmentContextRecord,
  environmentContextReference,
  pageAnswerContextRecord,
  threadContextReference,
} from "../../lib/composerContextRecords";
import { deriveComposerSendState } from "../ChatView.logic";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import {
  changePromptStash,
  PROMPT_STASH_STORAGE_KEY,
  usePromptStashStore,
  writePromptStashStorageForTest,
} from "../../promptStashStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "./preparingComposerImages";
import { useQueuedRunEdit } from "./useQueuedRunEdit";
import { readAttachmentUpload, useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";

interface RunStatus {
  readonly id: RunId;
  readonly status: string;
  readonly activeAttemptId?: string;
  readonly userMessageId?: MessageId;
  readonly mergedIntoRunId?: RunId;
  /** The agent confirmed the prompt of this run's attempt. */
  readonly confirmed?: true;
  /** The run's message as the thread holds it, for tests that read it after the run left. */
  readonly message?: unknown;
}

const mocks = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    editQueuedRun: vi.fn<(value: unknown) => Promise<{ readonly _tag: "Success" | "Failure" }>>(),
    promoteQueuedRun: vi.fn<(value: unknown) => Promise<{ readonly _tag: "Success" }>>(),
    promoteCommand: {},
    // The projection's runs per thread, written by each test to stand in for the server.
    threadRuns: Atom.family((_key: string) =>
      Atom.make<ReadonlyArray<RunStatus> | null>(null).pipe(Atom.keepAlive),
    ),
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === mocks.promoteCommand ? mocks.promoteQueuedRun : mocks.editQueuedRun,
}));

vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentIdentificationMode: () => "none",
}));

const attachments = vi.hoisted(
  (): {
    moving: boolean;
    packing: Promise<void> | null;
    packed: Promise<unknown>;
  } => ({
    /** The picture packed last, once it is ready for the stash. */
    packed: Promise.resolve(),
    /** Whether a file marked as uploading still makes progress. */
    moving: true,
    /** Holds every picture on its way into the stash while set. */
    packing: null,
  }),
);
vi.mock(import("../../lib/attachmentUploadQueue"), async (original) => ({
  ...(await original()),
  isAttachmentUploadMoving: (id) =>
    attachments.moving && readAttachmentUpload(id)?.status === "uploading",
}));
vi.mock(import("../../lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    compressImageForStash: (file) => {
      const held = attachments.packing ?? Promise.resolve();
      const packed = held.then(() => actual.compressImageForStash(file));
      attachments.packed = packed;
      return packed;
    },
  };
});

const runsKey = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;

vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const key = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;
  return {
    threadEnvironment: {
      snapshotAtom: () => Atom.make(null),
      editQueuedRun: {},
      promoteQueuedRun: mocks.promoteCommand,
    },
    environmentThreadDetails: {
      statusAtom: () => Atom.make("ready"),
      quietThreadAtom: (ref: ScopedThreadRef) =>
        Atom.make((get) => {
          const runs = get(mocks.threadRuns(key(ref)));
          if (runs === null) return null;
          // A Claude-like session whose running turn takes steering.
          return {
            projection: {
              thread: { id: ref.threadId, activeProviderThreadId: null },
              runs,
              messages: runs.flatMap((run) => (run.message ? [run.message] : [])),
              contextTransfers: [],
              runtimeRequests: [],
              providerThreads: [],
              providerSessions: [
                {
                  id: "session",
                  status: "running",
                  capabilities: { turns: { supportsActiveSteering: true } },
                },
              ],
              providerTurns: runs.flatMap((run) =>
                run.activeAttemptId
                  ? [
                      {
                        runAttemptId: run.activeAttemptId,
                        status: "running",
                        promptAcknowledged: run.confirmed,
                      },
                    ]
                  : [],
              ),
            },
          };
        }),
    },
    environmentThreadShells: {
      threadShellAtom: () => Atom.make(null),
    },
  };
});

const ENV = EnvironmentId.make("env-1");
const THREAD_A: ScopedThreadRef = { environmentId: ENV, threadId: ThreadId.make("thread-a") };
const THREAD_B: ScopedThreadRef = { environmentId: ENV, threadId: ThreadId.make("thread-b") };
const RUN = RunId.make("run-1");

type HookResult = ReturnType<typeof useQueuedRunEdit>;

function projection(runs: ReadonlyArray<RunStatus>, messages: ReadonlyArray<unknown>) {
  return { thread: {}, runs, messages, contextTransfers: [] } as unknown as ThreadStructure;
}

function setRuns(ref: ScopedThreadRef, status: string) {
  appAtomRegistry.set(mocks.threadRuns(runsKey(ref)), [{ id: RUN, status }]);
}

function Harness(props: {
  readonly threadRef: ScopedThreadRef;
  readonly runStatus: string;
  readonly hookRef: RefObject<HookResult | null>;
  readonly messages: ReadonlyArray<unknown>;
}) {
  const result = useQueuedRunEdit({
    environmentId: ENV,
    routeThreadRef: props.threadRef,
    threadDraftTarget: props.threadRef,
    activeThreadId: props.threadRef.threadId,
    serverProjection: projection(
      [{ id: RUN, status: props.runStatus, userMessageId: MessageId.make("message-1") }],
      props.messages,
    ),
    promptRef: { current: "" },
    composerRef: { current: null },
  });
  useImperativeHandle(props.hookRef, () => result);
  const draft = useComposerThreadDraft(result.draftTarget);
  const sendState = deriveComposerSendState({
    prompt: draft.prompt,
    imageCount: draft.images.length + draft.files.length,
    existingAttachmentCount: result.editingAttachments?.length ?? 0,
    terminalContexts: draft.terminalContexts,
  });
  return result.isEditing ? (
    <ComposerPrimaryActions
      compact={false}
      canOperateThread
      pendingAction={null}
      isRunning={false}
      canInterrupt={false}
      isSendBusy={result.isSaving}
      sendDisabledReason={null}
      isEnvironmentUnavailable={false}
      isPreparingWorktree={false}
      hasSendableContent={sendState.hasSendableContent}
      isEditingQueuedMessage
      onSubmitMessage={() => void result.saveEdit(savedContent(draft.prompt), () => {})}
      onPreviousPendingQuestion={() => {}}
      onInterrupt={() => {}}
    />
  ) : null;
}

function view(
  threadRef: ScopedThreadRef,
  runStatus: string,
  hook: { current: HookResult | null },
  messages: ReadonlyArray<unknown> = [],
) {
  return (
    <AppAtomRegistryProvider>
      <Harness threadRef={threadRef} runStatus={runStatus} hookRef={hook} messages={messages} />
    </AppAtomRegistryProvider>
  );
}

function setup() {
  mocks.editQueuedRun.mockReset();
  mocks.promoteQueuedRun.mockReset();
  attachments.moving = true;
  attachments.packing = null;
  useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  setRuns(THREAD_A, "queued");
  setRuns(THREAD_B, "queued");
  return { hook: { current: null as HookResult | null } };
}

function requireHook(hook: { current: HookResult | null }): HookResult {
  if (hook.current === null) throw new Error("hook did not render");
  return hook.current;
}

async function beginChangedEdit(
  hook: { current: HookResult | null },
  changed: string | null = "changed",
) {
  await act(() =>
    requireHook(hook).beginEdit({
      runId: RUN,
      messageId: MessageId.make("message-1"),
      text: "original",
      attachments: [],
    }),
  );
  if (changed === null) return;
  await act(() =>
    useComposerDraftStore.getState().setPrompt(requireHook(hook).draftTarget, changed),
  );
}

const savedContent = (prompt: string) => ({
  prompt,
  images: [],
  files: [],
  terminalContexts: [],
  reviewComments: [],
  previewAnnotations: [],
  threadContexts: [],
  environmentContexts: [],
  artifactAnswers: [],
});

async function addPicture(target: HookResult["draftTarget"]) {
  const canvas = new OffscreenCanvas(8, 8);
  canvas.getContext("2d")!.fillRect(0, 0, 8, 8);
  const file = new File([await canvas.convertToBlob()], "shot.png", { type: "image/png" });
  await act(() =>
    useComposerDraftStore.getState().addImages(target, [
      {
        type: "image",
        id: "shot",
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: "",
        file,
      },
    ]),
  );
}

/** Waits its turn behind every change of the stash that was asked for by now. */
const stashSettled = () =>
  act(async () => {
    await attachments.packed;
    await changePromptStash(() => {});
  });

function holdPacking() {
  let release = () => {};
  attachments.packing = new Promise((resolve) => (release = resolve));
  return async () => {
    await act(release);
    await stashSettled();
  };
}

const stashedPictures = () =>
  usePromptStashStore.getState().entries.map((entry) => entry.attachments.map(({ name }) => name));

const promptOf = (ref: ScopedThreadRef) =>
  useComposerDraftStore.getState().getComposerDraft(ref)?.prompt ?? "";

describe("useQueuedRunEdit", () => {
  it.each(["", "Ultrathink:\n"])(
    "opens attachment-only edits without the placeholder and preserves effort on save (%j)",
    async (prefix) => {
      const { hook } = setup();
      mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
      await using screen = await render(view(THREAD_A, "queued", hook));
      using toast = vi.spyOn(toastManager, "add");
      const attachments = [
        {
          type: "image" as const,
          id: ChatAttachmentId.make("kept"),
          name: "kept.png",
          mimeType: "image/png",
          sizeBytes: 10,
        },
      ];
      const request = {
        runId: RUN,
        messageId: MessageId.make("message-1"),
        text: prefix + ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        attachments,
      };
      await act(() => requireHook(hook).beginEdit(request));
      expect(
        useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt ??
          "",
      ).toBe(prefix.trimEnd());
      expect(requireHook(hook).editingAttachments?.map(({ attachment }) => attachment)).toEqual(
        attachments,
      );
      await act(() =>
        useComposerDraftStore
          .getState()
          .setRuntimeMode(requireHook(hook).draftTarget, "full-access"),
      );
      await act(() => setRuns(THREAD_A, "running"));
      expect(toast).not.toHaveBeenCalled();
      expect(requireHook(hook).isEditing).toBe(false);
      await act(() => setRuns(THREAD_A, "queued"));
      await act(() => requireHook(hook).beginEdit(request));
      const update = screen.getByRole("button", { name: "Update queued message" });
      await expect.element(update).toBeEnabled();
      await update.click();
      await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
      expect(mocks.editQueuedRun).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            text: prefix + ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
            edit: expect.objectContaining({ attachments }),
          }),
        }),
      );
    },
  );

  it.each([
    // Cmd+Enter or Cmd-click with Queue as the default: save, then steer.
    { dispatchMode: "steer", submissionIntent: "alternate", steers: true },
    // Enter or the Update button with Steer as the default: save in place only.
    { dispatchMode: "steer", submissionIntent: "foreground", steers: false },
    // Cmd+Enter with Steer as the default queues, so the message stays queued.
    { dispatchMode: "queue", submissionIntent: "alternate", steers: false },
  ] as const)(
    "a saved edit sent as $submissionIntent/$dispatchMode steers: $steers",
    async (submission) => {
      const { hook } = setup();
      mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
      mocks.promoteQueuedRun.mockResolvedValue({ _tag: "Success" });
      const activeRun = RunId.make("run-active");
      appAtomRegistry.set(mocks.threadRuns(runsKey(THREAD_A)), [
        { id: activeRun, status: "running", activeAttemptId: "attempt-1" },
        { id: RUN, status: "queued" },
      ]);
      await using _screen = await render(view(THREAD_A, "queued", hook));
      await beginChangedEdit(hook);
      await act(() => requireHook(hook).saveEdit(savedContent("changed"), () => {}, submission));
      expect(mocks.editQueuedRun).toHaveBeenCalledOnce();
      if (!submission.steers) {
        expect(mocks.promoteQueuedRun).not.toHaveBeenCalled();
        return;
      }
      expect(mocks.promoteQueuedRun).toHaveBeenCalledExactlyOnceWith({
        environmentId: ENV,
        input: { threadId: THREAD_A.threadId, queuedRunId: RUN, targetRunId: activeRun },
      });
      expect(mocks.editQueuedRun.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.promoteQueuedRun.mock.invocationCallOrder[0]!,
      );
    },
  );

  it("saves an effort-only prompt without claiming removed attachments remain", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    await using screen = await render(view(THREAD_A, "queued", hook));
    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId: MessageId.make("message-1"),
        text: `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`,
        attachments: [
          {
            type: "image",
            id: ChatAttachmentId.make("removed"),
            name: "removed.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ],
      }),
    );
    await act(() => requireHook(hook).removeEditingAttachment("removed"));
    await screen.getByRole("button", { name: "Update queued message" }).click();
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
    expect(mocks.editQueuedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          text: "Ultrathink:",
          edit: expect.objectContaining({ attachments: [] }),
        }),
      }),
    );
  });

  it("opens an edit with only the thread and machine records its text still mentions", async () => {
    const { hook } = setup();
    const thread = threadContextRecord(THREAD_B, "Support Any File Uploads");
    const machine = environmentContextRecord(ENV, "Build box");
    const unreferenced = threadContextRecord(THREAD_A, "Removed earlier");
    const messageId = MessageId.make("message-1");
    const text = `wait for ${formatInlineContextReference(threadContextReference(thread))} on ${formatInlineContextReference(environmentContextReference(machine))}`;
    const messages = [
      { id: messageId, text, context: { version: 1, records: [thread, machine, unreferenced] } },
    ];
    await using _screen = await render(view(THREAD_A, "queued", hook, messages));

    await act(() => requireHook(hook).beginEdit({ runId: RUN, messageId, text, attachments: [] }));

    const draft = useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget);
    expect(draft?.prompt).toBe(text);
    expect(draft?.threadContexts).toEqual([thread]);
    expect(draft?.environmentContexts).toEqual([machine]);
  });

  it("saves only the thread mentions still in the edited message", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    const kept = threadContextRecord(THREAD_B, "Kept");
    const removed = threadContextRecord(THREAD_A, "Removed");
    const messageId = MessageId.make("message-1");
    const text = [kept, removed]
      .map((record) => formatInlineContextReference(threadContextReference(record)))
      .join(" and ");
    const messages = [{ id: messageId, text, context: { version: 1, records: [kept, removed] } }];
    await using _screen = await render(view(THREAD_A, "queued", hook, messages));
    await act(() => requireHook(hook).beginEdit({ runId: RUN, messageId, text, attachments: [] }));
    const target = requireHook(hook).draftTarget;
    await act(() => useComposerDraftStore.getState().setThreadContexts(target, [kept]));

    const draft = useComposerDraftStore.getState().getComposerDraft(target);
    await requireHook(hook).saveEdit(
      { ...savedContent(draft?.prompt ?? ""), threadContexts: draft?.threadContexts ?? [] },
      () => {},
    );

    expect(mocks.editQueuedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          edit: expect.objectContaining({ context: { version: 1, records: [kept] } }),
        }),
      }),
    );
  });

  it("explicitly clears the tracked mark and discussion removed in a queued edit", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    const messageId = MessageId.make("message-1");
    const text = "Can you check this?";
    const context = {
      version: 1 as const,
      records: [],
      trackedAsk: { question: text },
      discussAnswers: ["A1"],
    };
    await using _screen = await render(
      view(THREAD_A, "queued", hook, [{ id: messageId, text, context }]),
    );
    await act(() => requireHook(hook).beginEdit({ runId: RUN, messageId, text, attachments: [] }));
    const target = requireHook(hook).draftTarget;
    expect(useComposerDraftStore.getState().getComposerDraft(target)?.trackedAnswer).toMatchObject({
      track: true,
      discuss: [{ id: "A1" }],
    });
    await act(() => useComposerDraftStore.getState().setTrackedAnswer(target, undefined));
    await requireHook(hook).saveEdit(savedContent(text), () => {});
    expect(mocks.editQueuedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          edit: expect.objectContaining({
            context: { version: 1, records: [], clearTrackedAsk: true, discussAnswers: [] },
          }),
        }),
      }),
    );
  });

  it("adds terminal context to the queued message being edited", async () => {
    const { hook } = setup();
    await using _screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);
    const target = requireHook(hook).draftTarget;
    const inserted = useComposerDraftStore.getState().insertTerminalContext(
      target,
      `changed${INLINE_TERMINAL_CONTEXT_PLACEHOLDER}`,
      {
        id: "terminal-context-1",
        threadId: THREAD_A.threadId,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 3,
        lineEnd: 3,
        text: "hello",
      },
      0,
    );
    expect(inserted).toBe(true);
    expect(
      useComposerDraftStore.getState().getComposerDraft(target)?.terminalContexts,
    ).toHaveLength(1);
  });

  it("keeps an open edit when the user leaves the thread and comes back", async () => {
    const { hook } = setup();
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);

    await screen.rerender(view(THREAD_B, "queued", hook));
    expect(requireHook(hook).isEditing).toBe(false);
    await screen.rerender(view(THREAD_A, "queued", hook));

    expect(requireHook(hook).editingRunId).toBe(RUN);
    expect(
      useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt,
    ).toBe("changed");
  });

  it("moves a changed edit into the thread draft when its run starts while the user is away", async () => {
    const { hook } = setup();
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);

    await screen.rerender(view(THREAD_B, "queued", hook));
    expect(promptOf(THREAD_A)).toBe("");
    await act(() => setRuns(THREAD_A, "running"));

    expect(promptOf(THREAD_A)).toBe("changed");
  });

  it("sets a changed edit aside when its message starts beside a separate draft", async () => {
    using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
    writePromptStashStorageForTest("");
    const { hook } = setup();
    await using _screen = await render(view(THREAD_A, "queued", hook));
    using toast = vi.spyOn(toastManager, "add");
    useComposerDraftStore.getState().setPrompt(THREAD_A, "Separate draft");
    await beginChangedEdit(hook);

    await act(() => setRuns(THREAD_A, "running"));
    await stashSettled();

    expect(promptOf(THREAD_A)).toBe("Separate draft");
    expect(usePromptStashStore.getState().entries).toEqual([
      expect.objectContaining({ prompt: "changed" }),
    ]);
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "info",
        description: "Your changes are under Stashes, above the message box.",
      }),
    );
  });

  it("keeps both edits when two windows changed the same message differently", async () => {
    using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
    writePromptStashStorageForTest("");
    const { hook } = setup();
    await using _screen = await render(view(THREAD_A, "queued", hook));
    useComposerDraftStore.getState().setPrompt(THREAD_A, "Separate draft");
    // Each window sets its own edit aside when the message starts; the third repeats the second.
    for (const changed of ["from the first", "from the second", "from the second"]) {
      await act(() => setRuns(THREAD_A, "queued"));
      await beginChangedEdit(hook, changed);
      await act(() => setRuns(THREAD_A, "running"));
      await stashSettled();
    }
    expect(usePromptStashStore.getState().entries.map(({ prompt }) => prompt)).toEqual([
      "from the second",
      "from the first",
    ]);
  });

  it("keeps an edit and its picture in its draft until the stash holds both", async () => {
    using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
    writePromptStashStorageForTest("");
    const { hook } = setup();
    await using _screen = await render(view(THREAD_A, "queued", hook));
    useComposerDraftStore.getState().setPrompt(THREAD_A, "Separate draft");
    await beginChangedEdit(hook);
    const target = requireHook(hook).draftTarget;
    await addPicture(target);
    const release = holdPacking();
    await act(() => setRuns(THREAD_A, "running"));

    const draft = () => useComposerDraftStore.getState().getComposerDraft(target);
    expect(draft()).toMatchObject({
      prompt: expect.stringContaining("changed"),
      images: [expect.objectContaining({ id: "shot" })],
    });
    // A reload now must not find a half entry beside the draft.
    expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY) ?? "").not.toContain("changed");

    await release();
    await expect.poll(stashedPictures).toEqual([["shot.png"]]);
    expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY)).toContain("data:image/");
    expect(draft()).toBeNull();
  });

  it("keeps an edit in its draft when browser storage has no room for its picture", async () => {
    using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
    writePromptStashStorageForTest("");
    const { hook } = setup();
    await using _screen = await render(view(THREAD_A, "queued", hook));
    using toast = vi.spyOn(toastManager, "add");
    using _log = vi.spyOn(console, "error").mockImplementation(() => {});
    useComposerDraftStore.getState().setPrompt(THREAD_A, "Separate draft");
    await beginChangedEdit(hook);
    const target = requireHook(hook).draftTarget;
    await addPicture(target);
    const setItem = Storage.prototype.setItem;
    using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === PROMPT_STASH_STORAGE_KEY && value.includes("data:image/"))
        throw new DOMException("Storage is full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    await act(() => setRuns(THREAD_A, "running"));

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          description: expect.stringContaining("could not be stashed"),
        }),
      ),
    );
    expect(usePromptStashStore.getState().entries).toEqual([]);
    expect(
      useComposerDraftStore
        .getState()
        .getComposerDraft(target)
        ?.images.map(({ id }) => id),
    ).toEqual(["shot"]);
  });

  describe("opening a second waiting message", () => {
    const OTHER = RunId.make("run-2");
    const openOther = async (hook: { current: HookResult | null }) => {
      await act(() =>
        requireHook(hook).beginEdit({
          runId: OTHER,
          messageId: MessageId.make("message-2"),
          text: "second",
          attachments: [],
        }),
      );
      if (attachments.packing === null) await stashSettled();
    };
    const queueBoth = () =>
      appAtomRegistry.set(mocks.threadRuns(runsKey(THREAD_A)), [
        { id: RUN, status: "queued" },
        { id: OTHER, status: "queued" },
      ]);
    const addUploadingFile = (target: HookResult["draftTarget"]) => {
      const file = {
        type: "file" as const,
        id: "report",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6,
        file: new File(["report"], "report.pdf", { type: "application/pdf" }),
      };
      useComposerDraftStore.getState().addFiles(target, [file]);
      useAttachmentUploadStore.setState({
        uploadsByImageId: { report: { status: "uploading", environmentId: ENV, progress: 0 } },
      });
    };
    const stashedPrompts = () => usePromptStashStore.getState().entries.map(({ prompt }) => prompt);

    it("sets the first unsaved edit aside, each time anew", async () => {
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      queueBoth();
      await using _screen = await render(view(THREAD_A, "queued", hook));
      using toast = vi.spyOn(toastManager, "add");
      await beginChangedEdit(hook);
      await openOther(hook);

      expect(requireHook(hook).editingRunId).toBe(OTHER);
      expect(stashedPrompts()).toEqual(["changed"]);
      expect(promptOf(THREAD_A)).toBe("");
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          title: "You opened another message before you saved your edit",
          description: "Your changes are under Stashes, above the message box.",
        }),
      );

      await beginChangedEdit(hook);
      await act(() =>
        useComposerDraftStore.getState().setPrompt(requireHook(hook).draftTarget, "changed again"),
      );
      await openOther(hook);
      expect(stashedPrompts()).toEqual(["changed again", "changed"]);
    });

    it("says nothing about an edit without changes", async () => {
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      queueBoth();
      await using _screen = await render(view(THREAD_A, "queued", hook));
      using toast = vi.spyOn(toastManager, "add");
      await openOther(hook);
      await act(() =>
        requireHook(hook).beginEdit({
          runId: RUN,
          messageId: MessageId.make("message-1"),
          text: "original",
          attachments: [],
        }),
      );
      expect(requireHook(hook).editingRunId).toBe(RUN);
      expect(stashedPrompts()).toEqual([]);
      expect(toast).not.toHaveBeenCalled();
    });

    it("goes on with the first edit when it is opened again while its picture is packed", async () => {
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      queueBoth();
      const answer = pageAnswerContextRecord({
        answerId: "palette",
        pageAttachmentId: "thread-a-1b9f2c3d-0000-4000-8000-000000000001",
        title: "Palette",
        text: "Palette: Harbor",
      });
      const text = `Go with ${formatInlineContextReference({ ...answer, kind: "page-answer" })} now`;
      const message = {
        id: MessageId.make("message-1"),
        runId: RUN,
        text,
        attachments: [],
        context: { version: 1, records: [answer] },
      };
      const openFirst = () =>
        act(() =>
          requireHook(hook).beginEdit({ runId: RUN, messageId: message.id, text, attachments: [] }),
        );
      await using _screen = await render(view(THREAD_A, "queued", hook, [message]));
      await openFirst();
      const target = requireHook(hook).draftTarget;
      await act(() => useComposerDraftStore.getState().setPrompt(target, `${text} please`));
      await addPicture(target);
      const release = holdPacking();
      await openOther(hook);
      expect(requireHook(hook).editingRunId).toBe(OTHER);
      expect(stashedPrompts()).toEqual([]);

      await openFirst();
      await release();

      const draft = useComposerDraftStore.getState().getComposerDraft(target);
      expect(requireHook(hook).editingRunId).toBe(RUN);
      // Saving must not take the answer out of a message that still waits.
      expect(draft?.prompt).toContain(`${text} please`);
      expect(draft?.pageAnswers).toEqual([answer]);
      expect(draft?.images.map(({ id }) => id)).toEqual(["shot"]);
      expect(stashedPrompts()).toEqual([]);
    });

    it("keeps the first edit whole when browser storage has no room for it", async () => {
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      queueBoth();
      const answer = pageAnswerContextRecord({
        answerId: "palette",
        pageAttachmentId: "thread-a-1b9f2c3d-0000-4000-8000-000000000001",
        title: "Palette",
        text: "Palette: Harbor",
      });
      const text = `Go with ${formatInlineContextReference({ ...answer, kind: "page-answer" })} now`;
      const message = {
        id: MessageId.make("message-1"),
        runId: RUN,
        text,
        attachments: [],
        context: { version: 1, records: [answer] },
      };
      await using _screen = await render(view(THREAD_A, "queued", hook, [message]));
      using toast = vi.spyOn(toastManager, "add");
      using _log = vi.spyOn(console, "error").mockImplementation(() => {});
      await act(() =>
        requireHook(hook).beginEdit({ runId: RUN, messageId: message.id, text, attachments: [] }),
      );
      const target = requireHook(hook).draftTarget;
      await act(() => useComposerDraftStore.getState().setPrompt(target, `${text} please`));
      const setItem = Storage.prototype.setItem;
      using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (key === PROMPT_STASH_STORAGE_KEY)
          throw new DOMException("Storage is full", "QuotaExceededError");
        setItem.call(this, key, value);
      });
      await openOther(hook);

      expect(stashedPrompts()).toEqual([]);
      const draft = useComposerDraftStore.getState().getComposerDraft(target);
      expect(draft?.prompt).toBe(`${text} please`);
      expect(draft?.pageAnswers).toEqual([answer]);
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: "warning",
          description: expect.stringContaining("could not be stashed"),
        }),
      );
    });

    it("claims nothing about an edit cancelled while its picture is packed", async () => {
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      queueBoth();
      await using _screen = await render(view(THREAD_A, "queued", hook));
      using toast = vi.spyOn(toastManager, "add");
      await beginChangedEdit(hook);
      await addPicture(requireHook(hook).draftTarget);
      const release = holdPacking();
      await openOther(hook);
      await beginChangedEdit(hook, null);
      await act(() => requireHook(hook).cancelEdit());
      await release();
      expect(stashedPrompts()).toEqual([]);
      expect(toast).not.toHaveBeenCalled();
    });

    it.each(["typing", "a word in an input method", "a file upload"])(
      "waits for %s before it leaves the first edit",
      async (work) => {
        using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
        writePromptStashStorageForTest("");
        const { hook } = setup();
        queueBoth();
        await using _screen = await render(view(THREAD_A, "queued", hook));
        await beginChangedEdit(hook);
        if (work === "a file upload")
          await act(() => addUploadingFile(requireHook(hook).draftTarget));
        else window.dispatchEvent(new Event(work === "typing" ? "keydown" : "compositionstart"));

        await openOther(hook);
        expect(requireHook(hook).editingRunId).toBe(RUN);

        attachments.moving = false;
        if (work === "a word in an input method") window.dispatchEvent(new Event("compositionend"));
        await expect.poll(() => requireHook(hook).editingRunId, { timeout: 5_000 }).toBe(OTHER);
        await stashSettled();
        expect(stashedPrompts()).toHaveLength(1);
      },
    );

    it.each([
      { change: "the second message goes out", editing: RUN },
      { change: "the first pencil is pressed again", editing: RUN },
    ])("stays with the first edit when $change during the wait", async ({ change }) => {
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      queueBoth();
      await using _screen = await render(view(THREAD_A, "queued", hook));
      await beginChangedEdit(hook);
      const target = requireHook(hook).draftTarget as DraftId;
      addPreparingComposerImages(target, [
        { id: "shot", name: "shot.png", file: new File([], "shot.png"), hidden: false },
      ]);
      using _timers = fakeTimers();
      // Dates the last key press by the fake clock, so the typing pause can pass on it.
      window.dispatchEvent(new Event("keydown"));
      await openOther(hook);
      if (change === "the first pencil is pressed again") await beginChangedEdit(hook, null);
      else
        await act(() =>
          appAtomRegistry.set(mocks.threadRuns(runsKey(THREAD_A)), [
            { id: RUN, status: "queued" },
            { id: OTHER, status: "running" },
          ]),
        );
      await act(() => {
        removePreparingComposerImages(target, new Set(["shot"]));
        vi.advanceTimersByTime(5_000);
      });
      await stashSettled();
      expect(requireHook(hook).editingRunId).toBe(RUN);
      expect(stashedPrompts()).toEqual([]);
    });
  });

  it.each(["its message starts", "another message is opened"])(
    "takes a picture along that is still being made smaller when %s",
    async (interruption) => {
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      const other = { id: RunId.make("run-2"), status: "queued" };
      const runs = mocks.threadRuns(runsKey(THREAD_A));
      appAtomRegistry.set(runs, [{ id: RUN, status: "queued" }, other]);
      await using _screen = await render(view(THREAD_A, "queued", hook));
      useComposerDraftStore.getState().setPrompt(THREAD_A, "Separate draft");
      await beginChangedEdit(hook);
      const target = requireHook(hook).draftTarget as DraftId;
      const canvas = new OffscreenCanvas(8, 8);
      canvas.getContext("2d")!.fillRect(0, 0, 8, 8);
      const picture = new File([await canvas.convertToBlob()], "shot.png", { type: "image/png" });
      addPreparingComposerImages(target, [
        { id: "shot", name: picture.name, file: picture, hidden: false },
      ]);

      await act(() => {
        if (interruption === "its message starts")
          appAtomRegistry.set(runs, [{ id: RUN, status: "running" }, other]);
        else
          requireHook(hook).beginEdit({
            runId: other.id,
            messageId: MessageId.make("message-2"),
            text: "second",
            attachments: [],
          });
      });
      expect(requireHook(hook).editingRunId).toBe(RUN);
      expect(usePromptStashStore.getState().entries).toEqual([]);

      await act(() => {
        removePreparingComposerImages(target, new Set(["shot"]));
        useComposerDraftStore.getState().addImages(target, [
          {
            type: "image",
            id: "shot",
            name: picture.name,
            mimeType: picture.type,
            sizeBytes: picture.size,
            previewUrl: "",
            file: picture,
          },
        ]);
      });
      await expect
        .poll(() =>
          usePromptStashStore
            .getState()
            .entries.map(({ attachments }) => attachments.map(({ name }) => name)),
        )
        .toEqual([["shot.png"]]);
      expect(promptOf(THREAD_A)).toBe("Separate draft");
    },
  );

  // Joining another turn and being removed both end the message's own run as cancelled.
  it.each([
    { how: "joined the running turn", left: { status: "cancelled" }, runId: "run-active" },
    {
      how: "went out together with another",
      left: { status: "cancelled", mergedIntoRunId: RunId.make("run-active") },
      runId: RUN,
    },
    {
      how: "started its own turn",
      left: { status: "running", activeAttemptId: "attempt-1" },
      runId: RUN,
    },
    {
      how: "reached the agent",
      left: { status: "running", activeAttemptId: "attempt-1", confirmed: true as const },
      runId: RUN,
      keepsAnswer: false,
      title: "Your message was sent before you saved your edit",
    },
    {
      how: "was removed",
      left: { status: "cancelled" },
      runId: RUN,
      title: "Your message was removed before you saved your edit",
    },
  ])(
    "keeps answers unless they surely arrived, and says how, when the message $how",
    async (expected) => {
      const {
        left,
        runId,
        keepsAnswer = true,
        title = "Your message left the queue before you saved your edit",
      } = expected;
      using toast = vi.spyOn(toastManager, "add");
      using _stash = { [Symbol.dispose]: () => writePromptStashStorageForTest("") };
      writePromptStashStorageForTest("");
      const { hook } = setup();
      const answer = pageAnswerContextRecord({
        answerId: "palette",
        pageAttachmentId: "thread-a-1b9f2c3d-0000-4000-8000-000000000001",
        title: "Palette",
        text: "Palette: Harbor",
      });
      const text = `Go with ${formatInlineContextReference({ ...answer, kind: "page-answer" })} now`;
      const message = {
        id: MessageId.make("message-1"),
        runId,
        text,
        attachments: [],
        context: { version: 1, records: [answer] },
      };
      await using _screen = await render(view(THREAD_A, "queued", hook, [message]));
      useComposerDraftStore.getState().setPrompt(THREAD_A, "Separate draft");
      await act(() =>
        requireHook(hook).beginEdit({ runId: RUN, messageId: message.id, text, attachments: [] }),
      );
      await act(() =>
        useComposerDraftStore.getState().setPrompt(requireHook(hook).draftTarget, `${text} please`),
      );

      await act(() =>
        appAtomRegistry.set(mocks.threadRuns(runsKey(THREAD_A)), [{ id: RUN, ...left, message }]),
      );

      await stashSettled();
      const [entry] = usePromptStashStore.getState().entries;
      expect(entry?.prompt).toBe(keepsAnswer ? `${text} please` : "Go with now please");
      expect(entry?.records ?? []).toEqual(keepsAnswer ? [answer] : []);
      expect(toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title }));
    },
  );

  // Each case needs its own thread: a stored edit is looked for once per page load.
  it.each([
    { state: "still waits", status: "queued", editing: RUN, threadDraft: "" },
    { state: "has started", status: "running", editing: null, threadDraft: "changed" },
  ])("brings an unsaved edit back after a reload when its message $state", async (expected) => {
    const { hook } = setup();
    const ref = { environmentId: ENV, threadId: ThreadId.make(`reloaded-${expected.status}`) };
    const messageId = MessageId.make("message-1");
    useComposerDraftStore.getState().setPrompt(queuedRunEditDraftId(ref, RUN), "changed");
    setRuns(ref, expected.status);

    const attachments = [
      { type: "image", id: ChatAttachmentId.make("kept"), name: "kept.png", mimeType: "image/png" },
    ];

    // The thread lists its queued message before it has loaded the message itself.
    await using screen = await render(view(ref, expected.status, hook));
    expect(requireHook(hook).isEditing).toBe(false);
    await screen.rerender(
      view(ref, expected.status, hook, [{ id: messageId, text: "original", attachments }]),
    );

    expect(requireHook(hook).editingRunId).toBe(expected.editing);
    expect(promptOf(ref)).toBe(expected.threadDraft);
    if (expected.editing === null) return;
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    await act(() => requireHook(hook).saveEdit(savedContent("changed"), () => {}));
    expect(mocks.editQueuedRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        input: expect.objectContaining({
          runId: RUN,
          text: "changed",
          edit: expect.objectContaining({ messageId, attachments }),
        }),
      }),
    );
  });

  it("remembers across a reload which queued images the user deleted", async () => {
    const { hook } = setup();
    const messageId = MessageId.make("message-1");
    const sent = (name: string) => ({
      type: "image" as const,
      id: ChatAttachmentId.make(name),
      name: `${name}.png`,
      mimeType: "image/png",
      sizeBytes: 10,
    });
    const attachments = [sent("shot"), sent("gone"), sent("kept")];
    const contextId = ComposerContextId.make("image_shot");
    const { type: _type, id: attachmentId, ...shot } = attachments[0]!;
    const text = `Check ![shot.png](weave-context://v1/image/${contextId}) please`;
    const messages = [
      {
        id: messageId,
        text,
        attachments,
        context: {
          version: 1,
          records: [
            { version: 1, kind: "image", contextId, label: "shot.png", attachmentId, ...shot },
          ],
        },
      },
    ];
    // A stored edit is looked for once per page load and thread, so the page after the reload
    // reads the same storage under another thread's name.
    const before = { environmentId: ENV, threadId: ThreadId.make("deleted-before-reload") };
    const after = { environmentId: ENV, threadId: ThreadId.make("deleted-after-reload") };
    setRuns(before, "queued");
    setRuns(after, "queued");
    {
      await using _screen = await render(view(before, "queued", hook, messages));
      await act(() => requireHook(hook).beginEdit({ runId: RUN, messageId, text, attachments }));
      const target = requireHook(hook).draftTarget;
      await act(() => {
        useComposerDraftStore.getState().setPrompt(target, "Check please");
        requireHook(hook).noteImageMarks([contextId], []);
        requireHook(hook).removeEditingAttachment("gone");
        // Emptying the text on the way forgets nothing.
        useComposerDraftStore.getState().setPrompt(target, "");
        useComposerDraftStore.getState().setPrompt(target, "Check please");
      });
    }
    window.dispatchEvent(new Event("beforeunload"));
    const stored = localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!;
    expect(stored).toContain("Check please");
    localStorage.setItem(
      COMPOSER_DRAFT_STORAGE_KEY,
      stored.replaceAll(before.threadId, after.threadId),
    );
    await useComposerDraftStore.persist.rehydrate();

    await using _screen = await render(view(after, "queued", hook, messages));
    expect(requireHook(hook).editingRunId).toBe(RUN);
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    await act(() => requireHook(hook).saveEdit(savedContent("Check please"), () => {}));
    expect(mocks.editQueuedRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        input: expect.objectContaining({
          text: "Check please",
          edit: expect.objectContaining({ attachments: [sent("kept")] }),
        }),
      }),
    );
  });

  it("does not copy a saved edit into the thread draft when the run starts mid-save", async () => {
    const { hook } = setup();
    let finishSave: (result: { readonly _tag: "Success" }) => void = () => {};
    mocks.editQueuedRun.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);

    // Not inside act(): act would hold the projection update until the save settles.
    const saved = requireHook(hook).saveEdit(savedContent("changed"), () => {});
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
    // The server applied the edit and then started the run; the projection
    // reports the start before the edit's acknowledgement arrives.
    await act(() => setRuns(THREAD_A, "running"));
    await screen.rerender(view(THREAD_A, "running", hook));
    finishSave({ _tag: "Success" });
    await act(() => saved);

    expect(requireHook(hook).isEditing).toBe(false);
    expect(promptOf(THREAD_A)).toBe("");
  });

  it.each([
    { transition: "cancel", result: "Success" },
    { transition: "recover", result: "Failure" },
    { transition: "replace", result: "Success" },
  ] as const)(
    "settles saved attachments after $transition and $result",
    async ({ transition, result }) => {
      const { hook } = setup();
      let finishSave!: (result: { readonly _tag: "Success" | "Failure" }) => void;
      let started!: () => void;
      const saving = new Promise<{ readonly _tag: "Success" | "Failure" }>((resolve) => {
        finishSave = resolve;
      });
      const requested = new Promise<void>((resolve) => {
        started = resolve;
      });
      mocks.editQueuedRun.mockImplementation(() => {
        started();
        return saving;
      });
      await using _screen = await render(view(THREAD_A, "queued", hook));
      await beginChangedEdit(hook);
      const image = {
        type: "image" as const,
        id: "saved-image",
        name: "image.png",
        mimeType: "image/png",
        sizeBytes: 5,
        file: new File(["image"], "image.png", { type: "image/png" }),
        previewUrl: "blob:saved-image",
      };
      using revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      await act(() =>
        useComposerDraftStore.getState().addImage(requireHook(hook).draftTarget, image),
      );
      useAttachmentUploadStore.setState({
        uploadsByImageId: {
          [image.id]: { status: "ready", environmentId: ENV, attachmentId: "saved-upload" },
        },
      });
      const target = requireHook(hook).draftTarget;
      const saved = requireHook(hook).saveEdit(
        { ...savedContent("changed"), images: [image] },
        () => {},
      );
      await act(() => requested);
      expect(requireHook(hook).isSaving).toBe(true);
      if (transition === "cancel") await act(() => requireHook(hook).cancelEdit());
      if (transition === "recover") await act(() => setRuns(THREAD_A, "running"));
      if (transition === "replace") {
        await beginChangedEdit(hook);
        await act(() =>
          useComposerDraftStore.getState().addImage(requireHook(hook).draftTarget, image),
        );
      }
      expect(readAttachmentUpload(image.id)).toBeDefined();
      expect(revoke).not.toHaveBeenCalled();
      finishSave({ _tag: result });
      await act(() => saved);
      if (transition === "cancel") {
        expect(readAttachmentUpload(image.id)).toBeUndefined();
        expect(revoke).toHaveBeenCalledWith(image.previewUrl);
        expect(useComposerDraftStore.getState().getComposerDraft(target)).toBeNull();
      } else {
        expect(readAttachmentUpload(image.id)).toBeDefined();
        expect(revoke).not.toHaveBeenCalled();
        const owner = transition === "recover" ? THREAD_A : target;
        expect(useComposerDraftStore.getState().getComposerDraft(owner)?.images).toEqual([image]);
      }
    },
  );

  it("leaves a newer edit alone when a save from before navigation finishes", async () => {
    const { hook } = setup();
    let finishSave: (result: { readonly _tag: "Success" }) => void = () => {};
    mocks.editQueuedRun.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);
    // Not inside act(): act would hold the rerenders until the save settles.
    const saved = requireHook(hook).saveEdit(savedContent("changed"), () => {});
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());

    // Leaving the thread unmounts the chat view; coming back mounts a new one.
    await screen.rerender(<AppAtomRegistryProvider>{null}</AppAtomRegistryProvider>);
    await screen.rerender(view(THREAD_A, "queued", hook));
    expect(requireHook(hook).isSaving).toBe(true);
    await beginChangedEdit(hook);
    await act(() =>
      useComposerDraftStore.getState().setPrompt(requireHook(hook).draftTarget, "newer"),
    );

    finishSave({ _tag: "Success" });
    await act(() => saved);

    expect(requireHook(hook).editingRunId).toBe(RUN);
    expect(requireHook(hook).isSaving).toBe(false);
    expect(
      useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt,
    ).toBe("newer");
  });

  it("removes a dropped existing attachment's inline chip so the edit still saves", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    const messageId = MessageId.make("message-image-chip");
    const attachmentId = ChatAttachmentId.make("att-shot");
    const contextId = ComposerContextId.make("image_shot");
    const text = `Check ![shot.png](weave-context://v1/image/${contextId}) please`;
    const messages = [
      {
        id: messageId,
        text,
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "image",
              contextId,
              label: "shot.png",
              attachmentId,
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
        },
      },
    ];
    await using screen = await render(view(THREAD_A, "queued", hook, messages));
    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId,
        text,
        attachments: [
          {
            type: "image",
            id: attachmentId,
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ],
      }),
    );

    await act(() => requireHook(hook).removeEditingAttachment(attachmentId));
    expect(
      useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt,
    ).toBe("Check please");

    await screen.getByRole("button", { name: "Update queued message" }).click();
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
    expect(mocks.editQueuedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          text: "Check please",
          edit: expect.objectContaining({ attachments: [] }),
        }),
      }),
    );
  });

  it("refuses to save a queued edit whose chip has no record and keeps the edit open", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    const errors: Array<string | null> = [];
    await using _screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);
    const orphanPrompt = "Go with [Proposal](weave-context://v1/page-answer/page-answer_lost)";
    await act(() =>
      requireHook(hook).saveEdit(savedContent(orphanPrompt), (_threadId, error) =>
        errors.push(error),
      ),
    );
    expect(mocks.editQueuedRun).not.toHaveBeenCalled();
    expect(requireHook(hook).editingRunId).toBe(RUN);
    expect(errors).toEqual([
      "“Proposal” is in your message, but its content could not be attached. Remove it and add it again.",
    ]);
  });
});
