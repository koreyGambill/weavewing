import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
  type ArtifactAnswerContextRecord,
  type WaitingItemContextRecord,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { threadContextRecord } from "@weave/shared/composerContextReferences";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
} from "../../composerDraftStore";
import { readAttachmentUpload, useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import { createMemoryStorage } from "../../lib/storage";
import {
  environmentContextRecord,
  fileContextReference,
  pageAnswerContextRecord,
  responseContextRecord,
} from "../../lib/composerContextRecords";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import { usePromptStashStore, writePromptStashStorageForTest } from "../../promptStashStore";
import {
  packQueuedEditImages,
  prepareQueuedEditAttachments,
  recoverQueuedMessageEdit,
  stashQueuedEdit,
  takeBackIntoDraft,
  type LeftQueuedMessage,
} from "./queuedMessageEdit";

const environmentId = EnvironmentId.make("remote-environment");
const threadTarget = scopeThreadRef(environmentId, ThreadId.make("thread:edit"));
const editTarget = DraftId.make("queued-edit:test");
const file: ComposerFileAttachment = {
  type: "file",
  id: "file:report",
  name: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 6,
  file: new File(["report"], "report.pdf", { type: "application/pdf" }),
};
const image: ComposerImageAttachment = {
  type: "image",
  id: "image:screen",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 5,
  file: new File(["image"], "screen.png", { type: "image/png" }),
  previewUrl: "blob:screen",
};
const uploadedFile = {
  type: "file" as const,
  id: "upload:report",
  name: file.name,
  mimeType: file.mimeType,
  sizeBytes: file.sizeBytes,
};

const recover = (
  message: Partial<LeftQueuedMessage> = {},
  edit: { readonly originalText?: string; readonly removedExistingAttachment?: boolean } = {},
) =>
  recoverQueuedMessageEdit({
    editTarget,
    threadTarget,
    originalText: "Original message",
    ...edit,
    message: {
      text: "Original message",
      context: undefined,
      attachments: [],
      delivered: true,
      ...message,
    },
  });

describe("queued message file edits", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  });

  it.each([
    { images: [], label: "file-only" },
    { images: [image], label: "mixed" },
  ])("preserves a generic file in a $label save", async ({ images }) => {
    const attachments = await prepareQueuedEditAttachments({
      existingAttachments: [],
      images,
      files: [file],
      uploadFiles: async () => [uploadedFile],
      readImage: async () => "data:image/png;base64,aW1hZ2U=",
    });
    expect(attachments.at(-1)).toEqual(uploadedFile);
    expect(attachments.length).toBe(images.length + 1);
    if (images.length > 0)
      expect(attachments[0]).toMatchObject({
        type: "image",
        dataUrl: "data:image/png;base64,aW1hZ2U=",
      });
  });

  it("fails a save instead of dropping a file whose upload is missing", async () => {
    await expect(
      prepareQueuedEditAttachments({
        existingAttachments: [],
        images: [image],
        files: [file],
        uploadFiles: async () => [],
        readImage: async () => "image",
      }),
    ).rejects.toThrow("Retry or remove");
  });

  it("keeps file-only edits when another client starts the queued run", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(editTarget, "Original message");
    const elsewhere: ComposerFileAttachment = {
      ...uploadedFile,
      id: "file:elsewhere",
      name: "elsewhere.pdf",
      file: null,
      uploadedAttachmentId: "upload:elsewhere",
      uploadEnvironmentId: EnvironmentId.make("other-environment"),
    };
    store.addFiles(editTarget, [file, elsewhere]);
    expect(recover()).toBe("kept");
    expect(store.getComposerDraft(threadTarget)?.prompt).toBe("Original message");
    // An upload this environment cannot reach comes back as a file to reattach, not a dropped chip.
    const { uploadedAttachmentId: _id, uploadEnvironmentId: _env, ...reattach } = elsewhere;
    expect(store.getComposerDraft(threadTarget)?.files).toEqual([file, reattach]);
    expect(store.getComposerDraft(editTarget)).toBeNull();
  });

  it("keeps the mentions and reply of a kept edit in the thread draft", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(editTarget, "Edited message");
    const thread = threadContextRecord(
      scopeThreadRef(environmentId, ThreadId.make("thread:other")),
      "Other",
    );
    const machine = environmentContextRecord(EnvironmentId.make("environment-vps"), "vps");
    const reply = responseContextRecord({
      citation: {
        version: 1,
        environmentId,
        threadId: ThreadId.make("thread:edit"),
        messageId: MessageId.make("message:answer"),
        text: "Done.",
        start: 0,
        end: 5,
        prefix: "",
        suffix: "",
      },
      itemId: TurnItemId.make("item:answer"),
      subagents: [],
    });
    store.addThreadContexts(editTarget, [thread]);
    store.addEnvironmentContexts(editTarget, [machine]);
    store.setReplyTo(editTarget, reply);
    const editedPrompt = store.getComposerDraft(editTarget)!.prompt;
    expect(recover()).toBe("kept");
    expect(store.getComposerDraft(editTarget)).toBeNull();
    expect(store.getComposerDraft(threadTarget)).toMatchObject({
      prompt: editedPrompt,
      threadContexts: [thread],
      environmentContexts: [machine],
      replyTo: reply,
    });
  });

  it("reports a removed queued attachment as an edit when the run leaves", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(editTarget, "Original message");
    expect(recover({}, { removedExistingAttachment: true })).toBe("kept");
    expect(store.getComposerDraft(threadTarget)?.prompt).toBe("Original message");
    store.clearComposerContent(threadTarget);
    // An attachment-only message leaves nothing to put back in the composer.
    expect(recover({ text: "" }, { originalText: "", removedExistingAttachment: true })).toBe(
      "discarded",
    );
    expect(store.getComposerDraft(threadTarget)).toBeNull();
  });

  describe("beside a separate draft", () => {
    const entries = () => usePromptStashStore.getState().entries;
    const setAside = async () =>
      stashQueuedEdit({
        editTarget,
        thread: threadTarget,
        runId: RunId.make("run"),
        pictures: await packQueuedEditImages(editTarget),
      });

    beforeEach(() => {
      writePromptStashStorageForTest("");
      useAttachmentUploadStore.setState({ uploadsByImageId: {} });
      useComposerDraftStore.getState().setPrompt(threadTarget, "Separate draft");
    });

    it("sets a changed edit aside with its files and leaves the draft as it is", async () => {
      const store = useComposerDraftStore.getState();
      store.setPrompt(editTarget, "Edited message");
      store.addFiles(editTarget, [file]);
      useAttachmentUploadStore.setState({
        uploadsByImageId: {
          [file.id]: { status: "ready", environmentId, attachmentId: uploadedFile.id },
        },
      });
      const edited = store.getComposerDraft(editTarget)!.prompt;

      expect(recover()).toBe("stash");
      // Node has no browser storage, so the entry lasts as long as the page.
      expect(await setAside()).toBe("stashed-until-reload");

      expect(entries()).toEqual([
        expect.objectContaining({
          prompt: edited,
          files: [expect.objectContaining({ id: file.id, attachmentId: uploadedFile.id })],
        }),
      ]);
      // The entry needs the upload, so it is not released with the edit.
      expect(readAttachmentUpload(file.id)?.status).toBe("ready");
      expect(store.getComposerDraft(threadTarget)?.prompt).toBe("Separate draft");
      // An entry that a reload would lose is no reason to give up the draft.
      expect(store.getComposerDraft(editTarget)?.prompt).toBe(edited);
    });

    it("keeps the draft when browser storage cannot be opened at all", async () => {
      vi.resetModules();
      // The draft store does not load at all without storage, so only the stash meets the refusal.
      const drafts = await import("../../composerDraftStore");
      const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        get: () => {
          throw new DOMException("Access is denied", "SecurityError");
        },
      });
      try {
        const edit = await import("./queuedMessageEdit");
        drafts.useComposerDraftStore.getState().setPrompt(editTarget, "Edited message");
        const outcome = edit.stashQueuedEdit({
          editTarget,
          thread: threadTarget,
          runId: RunId.make("run"),
          pictures: await edit.packQueuedEditImages(editTarget),
        });
        expect(outcome).toBe("stashed-until-reload");
        expect(drafts.useComposerDraftStore.getState().getComposerDraft(editTarget)?.prompt).toBe(
          "Edited message",
        );
      } finally {
        if (before) Object.defineProperty(globalThis, "localStorage", before);
        else Reflect.deleteProperty(globalThis, "localStorage");
        vi.resetModules();
      }
    });

    it.each(["a waiting question", "a file that failed to upload"])(
      "makes two entries for two edits that name %s alike",
      async (chip) => {
        const store = useComposerDraftStore.getState();
        for (const id of ["one", "two"]) {
          store.clearComposerContent(editTarget);
          if (chip === "a file that failed to upload") {
            const same = { ...file, id: `file:${id}` };
            const mark = formatInlineContextReference(fileContextReference(same));
            store.setPrompt(editTarget, `See ${mark} now`);
            store.addFiles(editTarget, [same]);
          } else {
            const waiting: WaitingItemContextRecord = {
              version: 1,
              kind: "waiting-item",
              contextId: ComposerContextId.make(`waiting-item_${id}`),
              label: "Which color?",
              itemKind: "question",
              key: id,
              ref: "Q1",
              title: "Which color?",
            };
            store.setPrompt(editTarget, `See ${formatInlineContextReference(waiting)} now`);
            store.setWaitingItems(editTarget, [waiting]);
          }
          expect(recover()).toBe("stash");
          await setAside();
        }
        expect(entries()).toHaveLength(2);
        expect(entries()[0]?.prompt).toBe(entries()[1]?.prompt);
      },
    );

    it("names a file that never reached the server", async () => {
      const store = useComposerDraftStore.getState();
      const mark = formatInlineContextReference(fileContextReference(file));
      store.setPrompt(editTarget, `Read ${mark} first`);
      store.addFiles(editTarget, [file]);

      expect(recover()).toBe("stash");
      await setAside();

      expect(entries()[0]).toMatchObject({
        prompt: "Read report.pdf first",
        unreadableImageNames: ["report.pdf"],
      });
    });

    it("makes one entry when two windows set the same edit aside", async () => {
      const store = useComposerDraftStore.getState();
      for (let window = 0; window < 2; window += 1) {
        store.setPrompt(editTarget, "Edited message");
        expect(recover()).toBe("stash");
        await setAside();
      }
      expect(entries()).toHaveLength(1);
    });

    it("makes two entries when only the answer behind the same text differs", async () => {
      const store = useComposerDraftStore.getState();
      for (const track of [true, false]) {
        store.setPrompt(editTarget, "Edited message");
        store.setTrackedAnswer(editTarget, { track, discuss: [] });
        expect(recover({ delivered: false })).toBe("stash");
        await setAside();
      }
      expect(entries()).toHaveLength(2);
    });

    it.each([
      { edit: "the first text", prompt: "Original message", sent: "Saved elsewhere" },
      { edit: "what another window saved", prompt: "Saved elsewhere", sent: "Saved elsewhere" },
    ])("sets nothing aside for an edit that is $edit", ({ prompt, sent }) => {
      const store = useComposerDraftStore.getState();
      store.setPrompt(editTarget, prompt);
      expect(recover({ text: sent })).toBe("clean");
      expect(store.getComposerDraft(editTarget)).toBeNull();
      expect(store.getComposerDraft(threadTarget)?.prompt).toBe("Separate draft");
    });

    describe("with answers", () => {
      const question = (id: string): ArtifactAnswerContextRecord => ({
        version: 1,
        kind: "artifact-answer",
        contextId: ComposerContextId.make(`answer_thread_${id}`),
        label: `${id}: Which color?`,
        artifactId: "thread-questions",
        questionId: id,
        answerRevision: 1,
        title: `${id}: Which color?`,
        artifactVersion: 1,
        question: "Which color?",
        choice: "Blue",
        note: "",
      });
      const page = (answerId: string) =>
        pageAnswerContextRecord({
          answerId,
          pageAttachmentId: "thread-edit-1b9f2c3d-0000-4000-8000-000000000001",
          title: "Palette",
          text: "Palette: Harbor",
        });
      const chip = (record: { kind: string; contextId: ComposerContextId; label: string }) =>
        formatInlineContextReference(record as Parameters<typeof formatInlineContextReference>[0]);
      const sentAnswer = question("Q1");
      const newAnswer = question("Q2");
      const sentPage = page("sent");
      const newPage = page("new");
      const context = { version: 1 as const, records: [sentAnswer, sentPage] };
      const text = `Go ${chip(sentAnswer)} and ${chip(sentPage)} now`;

      const editWithNewAnswers = () => {
        const store = useComposerDraftStore.getState();
        // An edit holds its message's page answers itself, and leaves its question answers there.
        store.setPrompt(editTarget, text);
        store.setPageAnswers(editTarget, [sentPage, newPage]);
        store.addArtifactAnswers(editTarget, [newAnswer]);
        store.setPrompt(editTarget, `${store.getComposerDraft(editTarget)!.prompt}please`);
      };

      it("keeps the new answers and leaves out those that went out", async () => {
        editWithNewAnswers();
        expect(recover({ text, context }, { originalText: text })).toBe("stash");
        await setAside();
        expect(entries()[0]?.records).toEqual([newPage, newAnswer]);
        expect(entries()[0]?.thread).toEqual(threadTarget);
        expect(entries()[0]?.prompt).toBe(`Go and now ${chip(newPage)} ${chip(newAnswer)} please`);
      });

      it("keeps every answer unless the message surely arrived", async () => {
        editWithNewAnswers();
        expect(recover({ text, context, delivered: false }, { originalText: text })).toBe("stash");
        await setAside();
        expect(entries()[0]?.records).toEqual(
          expect.arrayContaining([sentPage, newPage, newAnswer, sentAnswer]),
        );
      });
    });
  });
});

describe("taking a waiting message back", () => {
  const prompt = () =>
    useComposerDraftStore.getState().getComposerDraft(threadTarget)?.prompt ?? "";
  const takeBack = () =>
    takeBackIntoDraft({
      target: threadTarget,
      text: "Fix the export",
      context: undefined,
      trackedAsks: [],
    });

  beforeEach(() => {
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  });

  it("empties the composer again when the server refuses", () => {
    const undo = takeBack();
    expect(prompt()).toBe("Fix the export");
    undo?.();
    expect(prompt()).toBe("");
  });

  it("keeps a draft that the user changed meanwhile", () => {
    const undo = takeBack();
    useComposerDraftStore.getState().setPrompt(threadTarget, "Fix the export today");
    undo?.();
    expect(prompt()).toBe("Fix the export today");
  });

  it("keeps a draft whose reply target the user changed meanwhile", () => {
    const undo = takeBack();
    const reply = responseContextRecord({
      itemId: TurnItemId.make("item:question"),
      subagents: [],
      citation: {
        version: 1,
        environmentId,
        threadId: ThreadId.make("thread:edit"),
        messageId: MessageId.make("message:question"),
        text: "Which export?",
        start: 0,
        end: 13,
        prefix: "",
        suffix: "",
      },
    });
    useComposerDraftStore.getState().setReplyTo(threadTarget, reply);
    undo?.();
    expect(prompt()).toBe("Fix the export");
    expect(useComposerDraftStore.getState().getComposerDraft(threadTarget)?.replyTo).toEqual(reply);
  });

  it("reports a draft that did not fit, and leaves the composer empty", async () => {
    const storage = createMemoryStorage();
    const full = {
      ...storage,
      setItem: () => {
        throw new DOMException("Storage is full", "QuotaExceededError");
      },
    };
    vi.stubGlobal("localStorage", full);
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: full }));
    vi.resetModules();
    try {
      const edit = await import("./queuedMessageEdit");
      const { useComposerDraftStore: store } = await import("../../composerDraftStore");
      expect(
        edit.takeBackIntoDraft({
          target: threadTarget,
          text: "Fix the export",
          context: undefined,
          trackedAsks: [],
        }),
      ).toBeNull();
      expect(store.getState().getComposerDraft(threadTarget)?.prompt ?? "").toBe("");
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
