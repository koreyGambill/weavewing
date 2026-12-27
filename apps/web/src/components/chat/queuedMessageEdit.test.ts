import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@weave/contracts";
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
import { environmentContextRecord, responseContextRecord } from "../../lib/composerContextRecords";
import {
  prepareQueuedEditAttachments,
  recoverQueuedMessageEdit,
  takeBackIntoDraft,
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
    expect(
      recoverQueuedMessageEdit({ editTarget, threadTarget, originalText: "Original message" }),
    ).toBe("kept");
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
    expect(
      recoverQueuedMessageEdit({ editTarget, threadTarget, originalText: "Original message" }),
    ).toBe("kept");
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
    expect(
      recoverQueuedMessageEdit({
        editTarget,
        threadTarget,
        originalText: "Original message",
        removedExistingAttachment: true,
      }),
    ).toBe("kept");
    expect(store.getComposerDraft(threadTarget)?.prompt).toBe("Original message");
    store.clearComposerContent(threadTarget);
    // An attachment-only message leaves nothing to put back in the composer.
    expect(
      recoverQueuedMessageEdit({
        editTarget,
        threadTarget,
        originalText: "",
        removedExistingAttachment: true,
      }),
    ).toBe("discarded");
    expect(store.getComposerDraft(threadTarget)).toBeNull();
  });

  it("does not overwrite a separate draft when the queued run leaves", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadTarget, "Separate draft");
    store.addFiles(editTarget, [file]);
    useAttachmentUploadStore.setState({
      uploadsByImageId: {
        [file.id]: { status: "ready", environmentId, attachmentId: uploadedFile.id },
      },
    });
    expect(recoverQueuedMessageEdit({ editTarget, threadTarget, originalText: "" })).toBe(
      "discarded",
    );
    expect(store.getComposerDraft(threadTarget)?.prompt).toBe("Separate draft");
    expect(store.getComposerDraft(editTarget)).toBeNull();
    expect(readAttachmentUpload(file.id)).toBeUndefined();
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
