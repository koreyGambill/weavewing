import { beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { Atom } from "effect/reactivity";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  restoreAttachmentOnlyBootstrapPrompt,
} from "@weave/shared/composerContextReferences";
import {
  ChatAttachmentId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RunId,
  ThreadId,
  type ChatAttachment,
  type OrchestrationMessageContext,
} from "@weave/contracts";

import { appAtomRegistry } from "./atom-registry";
import {
  activeComposerDraftKey,
  addToComposer,
  beginQueuedRunEdit,
  deleteSetAsideEdit,
  endQueuedRunEdit,
  forgetThreadDrafts,
  isAlreadyInMessage,
  takeBackEdit,
  getQueuedRunEdit,
  queuedEditDraftKey,
  removeQueuedRunEditAttachment,
  resolveQueuedEditPayload,
  startQueuedRunEditSave,
  undoDeleteSetAsideEdit,
  type QueuedRunEdit,
} from "./queued-run-edit";
import { threadComposerErrorsAtom } from "./thread-composer-error";
import { collectAssistantCitations } from "@weave/shared/assistantCitations";
import { draftWithReplyQuote } from "../lib/replyCitation";
import { scopedThreadKey } from "../lib/scopedEntities";
import { beginForegroundHandoff } from "../lib/foreground-handoff";
import { startComposerDraftOperation } from "./composerDraftOperations";
import {
  appendComposerDraftAttachments,
  clearComposerDraft,
  composerDraftsAtom,
  decodePersistedComposerState,
  flushComposerDrafts,
  getComposerDraftSnapshot,
  removeComposerDraftAttachment,
  setAsideEditsAtom,
  setComposerDraftText,
  takeBackSetAsideEdit,
  waitForComposerDraftsLoaded,
} from "./use-composer-drafts";

vi.mock("expo-file-system", () => ({
  Directory: class {
    create() {}
  },
  File: class {
    exists = false;
    create() {}
    write() {}
    moveSync() {}
  },
  Paths: { document: { uri: "file:///documents" } },
}));

const image = (id: string): ChatAttachment => ({
  type: "image",
  id: ChatAttachmentId.make(id),
  name: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 10,
});

function edit(attachments: ReadonlyArray<ChatAttachment>): QueuedRunEdit {
  return {
    runId: RunId.make("run-1"),
    messageId: MessageId.make("message-1"),
    originalText: "original",
    existingAttachments: attachments,
  };
}

function context(attachmentIds: ReadonlyArray<string>): OrchestrationMessageContext {
  return {
    version: 1,
    records: attachmentIds.map((attachmentId, index) => ({
      version: 1,
      kind: "image",
      contextId: ComposerContextId.make(`ctx-${index}`),
      label: `${attachmentId}.png`,
      attachmentId,
      name: `${attachmentId}.png`,
      mimeType: "image/png",
      sizeBytes: 10,
    })),
  };
}

describe("resolveQueuedEditPayload", () => {
  it("resends the kept server attachments ahead of the newly uploaded ones", () => {
    const payload = resolveQueuedEditPayload({
      edit: edit([image("kept")]),
      draftContext: undefined,
      draftAttachments: [{ id: "draft-1" }],
      uploaded: [image("uploaded")],
    });

    expect(payload.attachments.map((attachment) => attachment.id)).toEqual(["kept", "uploaded"]);
  });

  it("rebinds context records from the draft's ids to the uploaded ones", () => {
    const payload = resolveQueuedEditPayload({
      edit: edit([]),
      draftContext: context(["draft-1"]),
      draftAttachments: [{ id: "draft-1" }],
      uploaded: [image("uploaded")],
    });

    expect(payload.context?.records).toEqual([
      expect.objectContaining({ attachmentId: "uploaded" }),
    ]);
  });

  it("drops the record of an attachment the user removed", () => {
    const payload = resolveQueuedEditPayload({
      edit: edit([image("kept")]),
      draftContext: context(["kept", "gone"]),
      draftAttachments: [],
      uploaded: [],
    });

    expect(payload.attachments.map((attachment) => attachment.id)).toEqual(["kept"]);
    expect(payload.context?.records).toEqual([expect.objectContaining({ attachmentId: "kept" })]);
  });
});

describe("beginQueuedRunEdit", () => {
  it("resends the images of a message queued on the web, with and without a mark", () => {
    const threadKey = "env-exit:queued-on-web";
    const mark = "![shot.png](weave-context://v1/image/ctx-0)";
    const original = {
      ...edit([image("shot"), image("loose")]),
      originalText: `Check ${mark} please`,
      context: context(["shot"]),
    };
    const runs = Atom.make<ReadonlyArray<{ readonly id: RunId; readonly status: string }> | null>([
      { id: original.runId, status: "queued" },
    ]);
    beginQueuedRunEdit(threadKey, original, runs);
    const key = queuedEditDraftKey(threadKey, original.runId);
    setComposerDraftText(key, `Check ${mark} today`);
    const draft = getComposerDraftSnapshot(key);
    const payload = resolveQueuedEditPayload({
      edit: getQueuedRunEdit(threadKey)!,
      draftContext: draft.context,
      draftAttachments: draft.attachments,
      uploaded: [],
    });
    expect(draft.text).toBe(`Check ${mark} today`);
    expect(payload.attachments.map((attachment) => attachment.id)).toEqual(["shot", "loose"]);
    expect(payload.context?.records).toEqual([expect.objectContaining({ attachmentId: "shot" })]);
  });

  it.each(["", "Ultrathink:\n"])(
    "opens attachment-only edits without the placeholder and treats them as untouched (%j)",
    async (prefix) => {
      const threadKey = `env-exit:attachment-only-${prefix.length}`;
      const original = {
        ...edit([image("kept")]),
        originalText: prefix + ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      };
      const runs = Atom.make<ReadonlyArray<{ readonly id: RunId; readonly status: string }> | null>(
        [{ id: original.runId, status: "queued" }],
      );
      beginQueuedRunEdit(threadKey, original, runs);
      const draft = getComposerDraftSnapshot(queuedEditDraftKey(threadKey, original.runId));
      expect(draft.text).toBe(prefix.trimEnd());
      expect(
        restoreAttachmentOnlyBootstrapPrompt(draft.text, original.existingAttachments.length > 0),
      ).toBe(original.originalText);
      expect(getQueuedRunEdit(threadKey)).toEqual({ ...original, originalText: prefix.trimEnd() });
      appAtomRegistry.set(runs, [{ id: original.runId, status: "running" }]);
      await vi.waitFor(() => expect(getQueuedRunEdit(threadKey)).toBeNull());
      expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBeUndefined();
    },
  );

  it("silently drops an untouched edit when its run starts", async () => {
    const threadKey = "env-exit:thread-untouched";
    const runId = RunId.make("run-1");
    const runs = Atom.make<ReadonlyArray<{ readonly id: RunId; readonly status: string }> | null>([
      { id: runId, status: "queued" },
    ]);
    beginQueuedRunEdit(threadKey, edit([]), runs);

    appAtomRegistry.set(runs, [{ id: runId, status: "running" }]);

    await vi.waitFor(() => expect(getQueuedRunEdit(threadKey)).toBeNull());
    expect(getComposerDraftSnapshot(threadKey).text).toBe("");
    expect(getComposerDraftSnapshot(queuedEditDraftKey(threadKey, runId)).text).toBe("");
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBeUndefined();
  });

  it("recovers text after a server attachment was removed", async () => {
    await waitForComposerDraftsLoaded();
    const threadKey = "env-exit:thread-removed-recover";
    const runId = RunId.make("run-1");
    const runs = Atom.make<ReadonlyArray<{ readonly id: RunId; readonly status: string }> | null>([
      { id: runId, status: "queued" },
    ]);
    beginQueuedRunEdit(threadKey, edit([image("removed")]), runs);
    removeQueuedRunEditAttachment(threadKey, "removed");

    appAtomRegistry.set(runs, [{ id: runId, status: "running" }]);
    await vi.waitFor(() => expect(getQueuedRunEdit(threadKey)).toBeNull());
    expect(getComposerDraftSnapshot(threadKey).text).toBe("original");
    expect(getComposerDraftSnapshot(queuedEditDraftKey(threadKey, runId)).text).toBe("");
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      "Your message left the queue before you saved your edit. Your changes are in the message box.",
    );
  });

  it("recovers changed text into an empty thread draft", async () => {
    await waitForComposerDraftsLoaded();
    const threadKey = "env-exit:thread-changed-recover";
    const runId = RunId.make("run-1");
    const runs = Atom.make<ReadonlyArray<{ readonly id: RunId; readonly status: string }> | null>([
      { id: runId, status: "queued" },
    ]);
    beginQueuedRunEdit(threadKey, edit([]), runs);
    setComposerDraftText(queuedEditDraftKey(threadKey, runId), "revised");

    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    appAtomRegistry.set(runs, [{ id: runId, status: "running" }]);
    vi.advanceTimersByTime(2_000);
    vi.useRealTimers();
    await flushComposerDrafts();

    expect(getQueuedRunEdit(threadKey)).toBeNull();
    expect(getComposerDraftSnapshot(threadKey).text).toBe("revised");
    expect(getComposerDraftSnapshot(queuedEditDraftKey(threadKey, runId)).text).toBe("");
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      "Your message left the queue before you saved your edit. Your changes are in the message box.",
    );
  });

  it("ends an edit without a word when its text was cleared", async () => {
    const threadKey = "env-exit:thread-cleared";
    const runId = RunId.make("run-1");
    const runs = Atom.make<ReadonlyArray<{ readonly id: RunId; readonly status: string }> | null>([
      { id: runId, status: "queued" },
    ]);
    beginQueuedRunEdit(threadKey, edit([]), runs);
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    setComposerDraftText(queuedEditDraftKey(threadKey, runId), "");

    appAtomRegistry.set(runs, [{ id: runId, status: "running" }]);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(getQueuedRunEdit(threadKey)).toBeNull();
    expect(getComposerDraftSnapshot(threadKey).text).toBe("");
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBeUndefined();
  });
});

describe("an unsaved edit that something interrupts", () => {
  const RUN = RunId.make("run-1");
  const OTHER = RunId.make("run-2");
  const picture = (id: string) => ({
    type: "image" as const,
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    sizeBytes: 3,
    previewUri: "",
    dataUrl: "data:image/png;base64,cG5n",
  });
  let threadKey = "";
  let count = 0;

  /** Two waiting messages beside a separate draft, the first of them open for editing. */
  function openEdit(input: { readonly edit?: QueuedRunEdit; readonly draft?: string } = {}) {
    const runs = Atom.make<ReadonlyArray<{ readonly id: RunId; readonly status: string }> | null>([
      { id: RUN, status: "queued" },
      { id: OTHER, status: "queued" },
    ]).pipe(Atom.keepAlive);
    let projection: unknown = null;
    const read = () => projection as never;
    setComposerDraftText(threadKey, input.draft ?? "other work");
    const first = input.edit ?? edit([]);
    beginQueuedRunEdit(threadKey, first, runs, read);
    return {
      key: queuedEditDraftKey(threadKey, RUN),
      type: (text: string) => setComposerDraftText(queuedEditDraftKey(threadKey, RUN), text),
      openOther: () =>
        beginQueuedRunEdit(
          threadKey,
          {
            ...edit([]),
            runId: OTHER,
            messageId: MessageId.make("message-2"),
            originalText: "second",
          },
          runs,
          read,
        ),
      openFirst: () => beginQueuedRunEdit(threadKey, { ...first }, runs, read),
      /** The first message leaves the queue as the given run says. */
      leave: (run: object, turn: object = {}, context: unknown = first.context) => {
        projection = {
          runs: [{ id: RUN, activeAttemptId: "attempt", ...run }],
          messages: [{ id: first.messageId, runId: RUN, context }],
          providerTurns: [{ runAttemptId: "attempt", status: "running", ...turn }],
        };
        appAtomRegistry.set(runs, [
          { id: RUN, status: "running", ...run },
          { id: OTHER, status: "queued" },
        ]);
      },
      otherLeaves: () =>
        appAtomRegistry.set(runs, [
          { id: RUN, status: "queued" },
          { id: OTHER, status: "running" },
        ]),
    };
  }
  /** What waits beside the thread's own draft, in whatever form. */
  const waitingTexts = () =>
    Object.entries(appAtomRegistry.get(composerDraftsAtom))
      .filter(([key]) => key.startsWith(threadKey) && key !== threadKey)
      .map(([, { text }]) => text);
  const setAside = () => appAtomRegistry.get(setAsideEditsAtom(threadKey));

  beforeEach(() => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    threadKey = `env-interrupt:thread-${(count += 1)}`;
  });

  it("is kept when its message goes out beside a separate draft", async () => {
    const { type, leave } = openEdit();
    type("changed");
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getQueuedRunEdit(threadKey)).toBeNull();
    expect(getComposerDraftSnapshot(threadKey).text).toBe("other work");
    expect(waitingTexts()).toEqual(["changed"]);
  });

  it("is kept when another waiting message is opened", async () => {
    const { type, openOther } = openEdit();
    type("changed");
    openOther();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getQueuedRunEdit(threadKey)?.runId).toBe(OTHER);
    expect(waitingTexts().toSorted()).toEqual(["changed", "second"]);
  });

  it.each([
    { text: "changed", kept: ["changed"] },
    { text: "original", kept: [] },
  ])("after a restart of the app, an edit reading $text leaves $kept", ({ text, kept }) => {
    openEdit().type(text);
    const { drafts } = decodePersistedComposerState(
      JSON.parse(
        JSON.stringify({ schemaVersion: 1, drafts: appAtomRegistry.get(composerDraftsAtom) }),
      ),
    );
    const texts = Object.entries(drafts)
      .filter(([key]) => key.startsWith(threadKey) && key !== threadKey)
      .map(([, draft]) => draft.text);
    expect(texts).toEqual(kept);
    expect(drafts[threadKey]?.text).toBe("other work");
  });

  it.each([
    { how: "sent", run: { status: "running" }, turn: { promptAcknowledged: true } },
    { how: "removed", run: { status: "cancelled" }, turn: {} },
    { how: "unknown", run: { status: "running" }, turn: {} },
  ])("says how its message left: $how", async ({ how, run, turn }) => {
    const { type, leave } = openEdit();
    type("changed");
    leave(run, turn);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(setAside().map(({ draft }) => draft.messageEdit?.interruptedBy)).toEqual([how]);
  });

  it.each([
    { arrived: true, text: "Go with now please", records: 0 },
    {
      arrived: false,
      text: "Go with [Palette](weave-context://v1/page-answer/ctx-p) now please",
      records: 1,
    },
  ])("keeps its message's answer unless the agent has it ($arrived)", async (expected) => {
    const answer = {
      version: 1 as const,
      kind: "page-answer" as const,
      contextId: ComposerContextId.make("ctx-p"),
      label: "Palette",
      pageAttachmentId: "thread-1b9f2c3d-0000-4000-8000-000000000001",
      title: "Palette",
      text: "Harbor",
    };
    const original = "Go with [Palette](weave-context://v1/page-answer/ctx-p) now";
    const { type, leave } = openEdit({
      edit: { ...edit([]), originalText: original, context: { version: 1, records: [answer] } },
    });
    type(`${original} please`);
    leave({ status: "running" }, expected.arrived ? { promptAcknowledged: true } : {});
    await vi.advanceTimersByTimeAsync(2_000);
    const [kept] = setAside();
    expect(kept?.draft.text.replace(/ +/g, " ")).toBe(expected.text);
    expect(kept?.draft.context?.records ?? []).toHaveLength(expected.records);
  });

  it("turns the chips of files its message keeps into words", async () => {
    const original = "Check ![shot.png](weave-context://v1/image/ctx-0)";
    const { type, leave } = openEdit({
      edit: { ...edit([image("shot")]), originalText: original, context: context(["shot"]) },
    });
    type(`${original} today`);
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(waitingTexts()).toEqual(["Check shot.png today"]);
  });

  it("stays open while someone types or a picture is on its way", async () => {
    const idle = openEdit();
    idle.leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getQueuedRunEdit(threadKey)).toBeNull();

    threadKey += "-typing";
    const typing = openEdit();
    typing.type("cha");
    typing.leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(900);
    typing.type("changed");
    await vi.advanceTimersByTimeAsync(900);
    expect(getQueuedRunEdit(threadKey)?.runId).toBe(RUN);
    await vi.advanceTimersByTimeAsync(200);
    expect(getQueuedRunEdit(threadKey)).toBeNull();

    threadKey += "-picture";
    const picking = openEdit();
    const operation = startComposerDraftOperation(picking.key);
    picking.openOther();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getQueuedRunEdit(threadKey)?.runId).toBe(RUN);
    operation.finish();
    await vi.advanceTimersByTimeAsync(200);
    expect(getQueuedRunEdit(threadKey)?.runId).toBe(OTHER);
  });

  it.each(["the other message goes out", "its own pencil is pressed again"])(
    "stays open when %s during the wait",
    async (change) => {
      const { type, openOther, openFirst, otherLeaves } = openEdit();
      type("changed");
      openOther();
      if (change === "the other message goes out") otherLeaves();
      else openFirst();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getQueuedRunEdit(threadKey)?.runId).toBe(RUN);
      expect(getComposerDraftSnapshot(queuedEditDraftKey(threadKey, RUN)).text).toBe("changed");
      expect(setAside()).toEqual([]);
    },
  );

  it("comes back below the text in the message box, newest first, and not past the file limit", async () => {
    const { key, type, leave } = openEdit();
    type("changed");
    appendComposerDraftAttachments(key, [picture("shot")]);
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    const [kept] = setAside();
    appendComposerDraftAttachments(
      threadKey,
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) =>
        picture(`p${index}`),
      ),
    );
    expect(takeBackSetAsideEdit(threadKey, kept!.key)).toBe(false);
    expect(setAside()).toHaveLength(1);

    removeComposerDraftAttachment(threadKey, "p0");
    expect(takeBackSetAsideEdit(threadKey, kept!.key)).toBe(true);
    const draft = getComposerDraftSnapshot(threadKey);
    expect(draft.text).toBe("other work\n\nchanged");
    expect(draft.attachments.at(-1)?.id).toBe("shot");
    expect(setAside()).toEqual([]);
  });

  it("is kept when only a picture of its message was taken out", async () => {
    const { leave } = openEdit({ edit: edit([image("shot")]) });
    removeQueuedRunEditAttachment(threadKey, "shot");
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(waitingTexts()).toEqual(["original"]);
  });

  it("drops only answers that the message still held when the agent got it", async () => {
    const answer = {
      version: 1 as const,
      kind: "page-answer" as const,
      contextId: ComposerContextId.make("ctx-p"),
      label: "Palette",
      pageAttachmentId: "thread-1b9f2c3d-0000-4000-8000-000000000001",
      title: "Palette",
      text: "Harbor",
    };
    const original = "Go with [Palette](weave-context://v1/page-answer/ctx-p) now";
    const { type, leave } = openEdit({
      edit: { ...edit([]), originalText: original, context: { version: 1, records: [answer] } },
    });
    type(`${original} please`);
    // Another device took the answer out of the message before it went.
    leave({ status: "running" }, { promptAcknowledged: true }, null);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(setAside()[0]?.draft.context?.records).toEqual([answer]);
  });

  it("knows what its message says already, and what it does not", async () => {
    const { type, leave } = openEdit();
    type("changed");
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    const [kept] = setAside();
    const said = (text: string, more: object = {}, change: object = {}, run: object = {}) =>
      isAlreadyInMessage({ ...kept!, draft: { ...kept!.draft, ...change } }, {
        runs: [{ id: RUN, userMessageId: "message-1", status: "queued", ...run }],
        messages: [{ id: "message-1", runId: RUN, text, attachments: [], ...more }],
        providerTurns: [],
      } as never);
    expect(said("changed")).toBe(true);
    expect(said("original")).toBe(false);
    expect(isAlreadyInMessage(kept!, null)).toBe(false);
    const shot = image("shot");
    const { previewUri: _uri, ...local } = picture("local");
    const alike = { ...local, name: shot.name, sizeBytes: shot.sizeBytes };
    const own = { ...alike, uploadedAttachmentId: "shot" };
    expect(said("changed", { attachments: [shot] }, { attachments: [alike] })).toBe(false);
    // A message that was cancelled, or may not have arrived, says nothing.
    expect(said("changed", {}, {}, { status: "cancelled" })).toBe(false);
    expect(said("changed", {}, {}, { status: "running", activeAttemptId: "a" })).toBe(false);
    expect(said("changed", { attachments: [shot] }, { attachments: [own] })).toBe(true);
    expect(said("changed", {}, { attachments: [own] })).toBe(false);
    const removed = { messageEdit: { originalText: "original", removedAttachmentIds: ["shot"] } };
    expect(said("changed", { attachments: [shot] }, removed)).toBe(false);
    expect(said("changed", {}, removed)).toBe(true);
  });

  it("does not wait longer than 30 seconds for a picture, and says that it is missing", async () => {
    const { key, type, leave } = openEdit();
    type("changed");
    const endPicker = beginForegroundHandoff();
    const operation = startComposerDraftOperation(key);
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(120_000);
    // The time in the photo picker is the user's.
    expect(getQueuedRunEdit(threadKey)?.runId).toBe(RUN);
    endPicker();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(getQueuedRunEdit(threadKey)?.runId).toBe(RUN);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(setAside()[0]?.draft.messageEdit?.attachmentMissing).toBe(true);
    expect(operation.signal.aborted).toBe(true);
  });

  it("cancels the switch to another message together with the edit", async () => {
    const { type, openOther } = openEdit();
    type("changed");
    openOther();
    endQueuedRunEdit(threadKey);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getQueuedRunEdit(threadKey)).toBeNull();
    expect(waitingTexts()).toEqual([]);
  });

  it("goes with its thread, open, waiting or on its way there", async () => {
    const { type, leave } = openEdit();
    type("changed");
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    openEdit().type("again");
    leave({ status: "running" });
    forgetThreadDrafts(threadKey);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getQueuedRunEdit(threadKey)).toBeNull();
    expect(
      Object.keys(appAtomRegistry.get(composerDraftsAtom)).filter((key) =>
        key.startsWith(threadKey),
      ),
    ).toEqual([]);
  });

  it("leaves an answer behind that arrived before the edit is taken back", async () => {
    const answer = {
      version: 1 as const,
      kind: "page-answer" as const,
      contextId: ComposerContextId.make("ctx-p"),
      label: "Palette",
      pageAttachmentId: "thread-1b9f2c3d-0000-4000-8000-000000000001",
      title: "Palette",
      text: "Harbor",
    };
    const original = "Go with [Palette](weave-context://v1/page-answer/ctx-p) now";
    const message = { version: 1 as const, records: [answer] };
    const { type, leave } = openEdit({
      edit: { ...edit([]), originalText: original, context: message },
    });
    type(`${original} please`);
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    const [kept] = setAside();
    expect(kept?.draft.context?.records).toEqual([answer]);
    const taken = takeBackEdit(threadKey, kept!.key, {
      runs: [{ id: RUN, userMessageId: "message-1", status: "running", activeAttemptId: "a" }],
      messages: [
        { id: "message-1", runId: RUN, text: original, attachments: [], context: message },
      ],
      providerTurns: [{ runAttemptId: "a", status: "running", promptAcknowledged: true }],
    } as never);
    expect(taken).toBe(true);
    const { text, context } = getComposerDraftSnapshot(threadKey);
    expect(text.replace(/ +/g, " ")).toBe("other work\n\nGo with now please");
    expect(context?.records ?? []).toEqual([]);
  });

  it.each([
    { change: "changed", draft: "changed", notice: "Your changes are in the message box. " },
    { change: null, draft: "", notice: "" },
  ])("mentions a missing picture without the row, too ($change)", async (expected) => {
    const { key, type, leave } = openEdit({ draft: "" });
    if (expected.change !== null) type(expected.change);
    startComposerDraftOperation(key);
    leave({ status: "running" });
    // Past the picker of the test before, whose clock ran ahead.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(getQueuedRunEdit(threadKey)).toBeNull();
    expect(getComposerDraftSnapshot(threadKey).text).toBe(expected.draft);
    expect(setAside()).toEqual([]);
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.message).toBe(
      `Your message left the queue before you saved your edit. ${expected.notice}An attachment you were adding is missing.`,
    );
  });

  it("goes for good only once Undo has run out", async () => {
    const { type, leave } = openEdit();
    type("changed");
    leave({ status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    const [kept] = setAside();
    deleteSetAsideEdit(kept!.key);
    await vi.advanceTimersByTimeAsync(4_000);
    undoDeleteSetAsideEdit(kept!.key);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(waitingTexts()).toEqual(["changed"]);
    deleteSetAsideEdit(kept!.key);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(waitingTexts()).toEqual([]);
  });
});

describe("activeComposerDraftKey", () => {
  const threadKey = "env:thread";
  const editKey = queuedEditDraftKey(threadKey, RunId.make("run-1"));

  it("keeps a queued edit's draft while that edit is open", () => {
    expect(activeComposerDraftKey(threadKey, editKey, edit([]))).toBe(editKey);
  });

  it("falls back to the thread's draft once the edit has ended", () => {
    expect(activeComposerDraftKey(threadKey, editKey, null)).toBe(threadKey);
  });
});

describe("addToComposer", () => {
  const source = {
    environmentId: EnvironmentId.make("env-quote"),
    threadId: ThreadId.make("thread-quote"),
    messageId: MessageId.make("reply-1"),
  };
  const threadKey = scopedThreadKey(source.environmentId, source.threadId);
  const editKey = queuedEditDraftKey(threadKey, RunId.make("run-1"));
  const cite = (text: string) =>
    addToComposer(source, (draft) => draftWithReplyQuote(draft, source, { text, start: 0 }));
  const quotes = (key: string) =>
    collectAssistantCitations(getComposerDraftSnapshot(key).text).map(
      ({ citation }) => citation.text,
    );

  beforeEach(() => {
    clearComposerDraft(threadKey);
    const runs = Atom.make<ReadonlyArray<{ id: RunId; status: string }>>([
      { id: RunId.make("run-1"), status: "queued" },
    ]);
    beginQueuedRunEdit(threadKey, edit([]), runs as Parameters<typeof beginQueuedRunEdit>[2]);
    onTestFinished(() => endQueuedRunEdit(threadKey));
  });

  it("adds nothing to an edit that is being saved, which would clear it", () => {
    const finish = startQueuedRunEditSave(threadKey)!;
    expect(cite("lost words")).toEqual({
      refusal: "Your edit is being saved. Try again in a moment.",
    });
    expect(getComposerDraftSnapshot(editKey).text).toBe("original");
    finish(false);
    cite("kept words");
    expect(quotes(editKey)).toEqual(["kept words"]);
  });

  it("quotes in the draft the message box shows, and leaves the other one alone", () => {
    setComposerDraftText(threadKey, "For later");
    cite("for the edit");
    expect(getComposerDraftSnapshot(threadKey).text).toBe("For later");
    startQueuedRunEditSave(threadKey)!(true);
    cite("for the thread");
    expect(getComposerDraftSnapshot(threadKey).text).toMatch(/^For later \[/);
    expect(quotes(threadKey)).toEqual(["for the thread"]);
  });
});
