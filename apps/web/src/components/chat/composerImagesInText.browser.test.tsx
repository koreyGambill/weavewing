import { createMemoryHistory } from "@tanstack/react-router";
import type { Editor } from "@tiptap/core";
import { scopeProjectRef, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  ChatAttachmentId,
  ComposerContextId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RunId,
  ThreadId,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { type ComposerImageAttachment, DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { imageContextReference } from "~/lib/composerContextRecords";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import { rememberCopiedComposerAttachments } from "~/lib/copiedComposerAttachments";
import { getRouter } from "~/router";
import {
  answerRpc,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { act, render, setViewport } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** The draft follows the editor at once, but a busy machine can take longer than a second to paint. */
const SLOW = { timeout: 10_000 };

const UNDO = "{Control>}z{/Control}";
/** The app keeps Ctrl+A for its own shortcuts, so the keyboard selects from end to start. */
const SELECT_ALL = "{Control>}{End}{/Control}{Shift>}{Control>}{Home}{/Control}{/Shift}";

let images = 0;

function image(name: string, extraBytes: number): ComposerImageAttachment {
  const file = new File([PNG, new Uint8Array(extraBytes)], `${name}.png`, { type: "image/png" });
  return {
    type: "image",
    // Upload results are remembered by id beyond one test.
    id: `image-${name}-${(images += 1)}`,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: URL.createObjectURL(file),
    file,
  };
}

// The app remembers an upload's address beyond one test.
let uploads = 0;

/** Ends every upload without the server taking it. */
function refuseUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () => Effect.die("No upload"));
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () => Effect.die("Unknown attachment"));
  return {
    [Symbol.dispose]: () => {
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

/** Accepts every upload without sending its bytes, each under an id of its own. */
function acceptUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.sync(() => {
      uploads += 1;
      return { attachmentId: `upload-${uploads}`, relativeUrl: "/upload", expiresAt: 0 };
    }),
  );
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

const mark = (one: ComposerImageAttachment) =>
  formatInlineContextReference(imageContextReference(one));

const QUEUED_TEXT = "Fix ![shot.png](weave-context://v1/image/image_shot) please";

function withQueuedMessage(thread: FakeThread): FakeThread {
  const runId = RunId.make(`${thread.id}-queued`);
  const messageId = MessageId.make(`${thread.id}-queued-message`);
  const sent = (name: string) => ({
    type: "image" as const,
    id: ChatAttachmentId.make(`sent-${name}`),
    name: `${name}.png`,
    mimeType: "image/png",
    sizeBytes: 10,
  });
  return {
    ...thread,
    runs: [
      ...thread.runs,
      {
        ...thread.runs[0]!,
        id: runId,
        ordinal: 2,
        userMessageId: messageId,
        status: "queued",
        queueHeld: true,
        startedAt: null,
        completedAt: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId: thread.id,
        runId,
        nodeId: null,
        role: "user",
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: thread.runs[0]!.requestedAt,
        updatedAt: thread.runs[0]!.requestedAt,
        text: QUEUED_TEXT,
        attachments: [sent("shot"), sent("plain")],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "image",
              contextId: ComposerContextId.make("image_shot"),
              label: "shot.png",
              attachmentId: ChatAttachmentId.make("sent-shot"),
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
        },
      },
    ],
  };
}

/** A draft whose text shows two images, with more that have no place in it. */
async function mountDraft(
  id: string,
  {
    providers,
    loose = [image("loose", 3)],
    sends = false,
    queued = false,
    uploaded = true,
  }: {
    providers?: ReadonlyArray<unknown>;
    loose?: ComposerImageAttachment[];
    /** Opens a thread that takes messages instead of a new draft. */
    sends?: boolean;
    /** Queues a message in that thread, whose text shows shot.png and which also has plain.png. */
    queued?: boolean;
    uploaded?: boolean;
  } = {},
) {
  const stack = new AsyncDisposableStack();
  const history = threadWithHistory(id, 1);
  const thread = queued ? withQueuedMessage(history) : history;
  stack.use(
    installFakeEnvironment(sends ? [thread] : [], {
      ...(providers ? { providers } : {}),
      ...(sends ? { acceptCommands: true, fileAttachmentMaxBytes: 1024 * 1024 } : {}),
    }),
  );
  // An upload left unanswered here would hold up the sends of later tests.
  stack.use(uploaded ? acceptUploads() : refuseUploads());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const store = useComposerDraftStore.getState();
  const draftId = DraftId.make(id);
  const target = sends ? scopeThreadRef(ENVIRONMENT_ID, thread.id) : draftId;
  if (!sends)
    store.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make(`thread-${id}`),
    });
  const [narrow, wide] = [image("narrow", 1), image("wide", 2)];
  store.addImages(target, [narrow, wide, ...loose]);
  const prompt = `Too narrow ${mark(narrow)} and too wide ${mark(wide)} here`;
  store.setPrompt(target, prompt);
  const router = getRouter(
    createMemoryHistory({
      initialEntries: [sends ? `/${ENVIRONMENT_ID}/${thread.id}` : `/draft/${draftId}`],
    }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  // The composer opens locked and unlocks once the environment has answered.
  await expect.element(editor).toHaveAttribute("contenteditable", "true");
  const read = () => useComposerDraftStore.getState().getComposerDraft(target);
  const names = () => (read()?.images ?? []).map(({ name }) => name).toSorted();
  return {
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
    target,
    prompt,
    editor,
    names,
    files: () => (read()?.files ?? []).length,
    chip: (name: string) =>
      editor.getByRole("button", { name: new RegExp(`^Image attachment, ${name}`) }),
    inStrip: (name: string) => page.getByRole("button", { name: `Remove ${name}`, exact: true }),
    /** Selects from the start of the text through the first mark. */
    selectFirstMark: async () => {
      await userEvent.click(editor, { position: { x: 4, y: 4 } });
      await userEvent.keyboard(
        `{Control>}{Home}{/Control}{Shift>}${"{ArrowRight}".repeat("Too narrow ".length + 1)}{/Shift}`,
      );
    },
    sent: async () => {
      await page.getByRole("button", { name: "Submit message" }).click();
      const find = () =>
        dispatchedCommands().find((command) => command.type === "message.dispatch");
      await vi.waitFor(() => expect(find()).toBeDefined(), SLOW);
      const message = find();
      if (message?.type !== "message.dispatch") throw new Error("No message was sent");
      return {
        text: message.text,
        attachments: message.attachments.map(({ name }) => name).toSorted(),
      };
    },
  };
}

it("shows an image in its text or in the strip, and removes it with its last mark", async () => {
  await using draft = await mountDraft("images-delete");
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  await expect.element(draft.inStrip("loose.png")).toBeInTheDocument();
  expect(draft.inStrip("narrow.png").query()).toBeNull();
  expect(draft.inStrip("wide.png").query()).toBeNull();

  await draft.editor.getByRole("button", { name: "Remove narrow.png from the message" }).click();
  await vi.waitFor(() => expect(draft.names()).toEqual(["loose.png", "wide.png"]), SLOW);
  await userEvent.click(draft.editor, { position: { x: 4, y: 4 } });
  await userEvent.keyboard(UNDO);
  await vi.waitFor(
    () => expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]),
    SLOW,
  );
  await expect.element(draft.chip("narrow.png")).toBeVisible();

  // Deleting all of the text takes its images along, never the one that was not in it.
  await userEvent.keyboard(`${SELECT_ALL}{Backspace}`);
  await vi.waitFor(() => expect(draft.names()).toEqual(["loose.png"]), SLOW);
  await userEvent.keyboard(UNDO);
  await vi.waitFor(
    () => expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]),
    SLOW,
  );
});

it("moves an image with its mark when it is cut and pasted", async () => {
  await using draft = await mountDraft("images-cut");
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  await userEvent.click(draft.editor, { position: { x: 4, y: 4 } });
  await userEvent.keyboard(SELECT_ALL);
  const clipboardData = new DataTransfer();
  const send = (type: "cut" | "paste") =>
    draft.editor
      .element()
      .dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
  send("cut");
  await vi.waitFor(() => expect(draft.names()).toEqual(["loose.png"]), SLOW);
  send("paste");
  await vi.waitFor(
    () => expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]),
    SLOW,
  );
  await expect.element(draft.chip("wide.png")).toBeVisible();
  expect(draft.inStrip("wide.png").query()).toBeNull();
});

it("keeps an image attached while its mark is dragged elsewhere", async () => {
  await using draft = await mountDraft("images-drag", { sends: true });
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  await draft.selectFirstMark();
  const seen = new Set<string>();
  const stop = useComposerDraftStore.subscribe(() => seen.add(draft.names().join()));
  const root = draft.editor.element();
  const dataTransfer = new DataTransfer();
  const send = (type: string, target: Element, at: { x: number; y: number }) =>
    target.dispatchEvent(
      new DragEvent(type, {
        dataTransfer,
        bubbles: true,
        cancelable: true,
        clientX: at.x,
        clientY: at.y,
      }),
    );
  const chip = draft.chip("narrow.png").element().getBoundingClientRect();
  const last = root.lastElementChild!;
  const end = document.createRange();
  end.selectNodeContents(last);
  const box = [...end.getClientRects()].at(-1)!;
  const text = root.querySelector("p")!;
  send("dragstart", text, { x: chip.x - 8, y: chip.y + chip.height / 2 });
  send("drop", last, { x: box.right - 1, y: box.y + box.height / 2 });
  // Without it the editor library takes a later drop for one from this editor.
  send("dragend", text, { x: box.right - 1, y: box.y + box.height / 2 });
  await expect
    .poll(() => root.textContent, SLOW)
    .toMatch(/^ and too wide .*hereToo narrow narrow\.png/);
  stop();
  expect([...seen]).toEqual(["loose.png,narrow.png,wide.png"]);
  expect(draft.inStrip("narrow.png").query()).toBeNull();
  const sent = await draft.sent();
  expect(sent.text).toMatch(/and too wide .*wide\.png.*here.*Too narrow .*narrow\.png/s);
  expect(sent.attachments).toEqual(["loose.png", "narrow.png", "wide.png"]);
});

it("puts an image back in the strip when its mark goes any other way", async () => {
  await using draft = await mountDraft("images-replaced");
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  await act(async () => useComposerDraftStore.getState().setPrompt(draft.target, "Other text"));
  await expect.element(draft.inStrip("narrow.png")).toBeInTheDocument();
  await userEvent.click(draft.editor);
  await userEvent.keyboard("{End} and more");
  await expect.element(draft.editor).toHaveTextContent("Other text and more");
  expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]);
});

it("says that the agent takes no pictures when every picture is in the text", async () => {
  await using draft = await mountDraft("images-hint", {
    providers: [{ ...CODEX_PROVIDER, displayName: "Scribe", supportsImages: false }],
    loose: [],
  });
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  expect(document.querySelector('button[aria-label^="Preview "]')).toBeNull();
  await expect.element(page.getByText(/^Scribe does not accept pictures/)).toBeVisible();
});

it("says so too while a queued message with pictures is edited", async () => {
  await using draft = await mountDraft("images-queued-hint", {
    providers: [{ ...CODEX_PROVIDER, displayName: "Scribe", supportsImages: false }],
    loose: [],
    sends: true,
    queued: true,
  });
  await page.getByRole("button", { name: "Edit queued message" }).click();
  await expect.element(draft.chip("shot.png")).toBeVisible();
  await expect.element(page.getByText(/^Scribe does not accept pictures/)).toBeVisible();
});

const preview = () => document.querySelector('[data-slot="tooltip-popup"] img');

it("shows the picture when the keyboard reaches its mark", async () => {
  await using draft = await mountDraft("images-focus");
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  await userEvent.click(draft.editor, { position: { x: 4, y: 4 } });
  expect(preview()).toBeNull();
  await userEvent.keyboard("{Tab}");
  await expect.element(draft.chip("narrow.png")).toHaveFocus();
  await expect.poll(preview, SLOW).not.toBeNull();
});

it("keeps a picture when the user types on after looking at it", async () => {
  await using draft = await mountDraft("images-look-and-type");
  await draft.chip("narrow.png").click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(draft.editor).toHaveFocus();
  await userEvent.keyboard("x");
  await expect.poll(() => draft.editor.element().textContent, SLOW).toContain("x");
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]);
});

const addPicture = {
  pasting: (root: Element, clipboardData: DataTransfer) =>
    root.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    ),
  dropping: (root: Element, dataTransfer: DataTransfer) =>
    root.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true })),
  "the paperclip": (root: Element, { files }: DataTransfer) => {
    const input = root.closest("form")!.querySelector<HTMLInputElement>('input[type="file"]')!;
    input.files = files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  },
};

it.each([
  { way: "pasting", queued: false },
  { way: "dropping", queued: false },
  { way: "the paperclip", queued: false },
  { way: "pasting", queued: true },
] as const)(
  "types on behind a picture added by $way (queued message: $queued)",
  async ({ way, queued }) => {
    await using draft = await mountDraft(`images-caret-${way.replace(" ", "-")}-${queued}`, {
      sends: true,
      queued,
      loose: [],
    });
    if (queued) {
      await page.getByRole("button", { name: "Edit queued message" }).click();
      await expect.element(draft.chip("shot.png")).toBeVisible();
    } else {
      await act(async () =>
        useComposerDraftStore.getState().setPrompt(draft.target, "Fix this please"),
      );
      await expect.element(draft.editor).toHaveTextContent("Fix this please");
    }
    await userEvent.click(draft.editor, { position: { x: 4, y: 4 } });
    await userEvent.keyboard("{Control>}{Home}{/Control}{ArrowRight>3/}");
    // Opening a queued message mounts another editor.
    const root = draft.editor.element();
    const transfer = new DataTransfer();
    transfer.items.add(image("added", 7).file);
    await act(async () => void addPicture[way](root, transfer));
    await expect.element(draft.chip("added.png")).toBeVisible();
    await expect.element(draft.editor).toHaveFocus();
    await userEvent.keyboard("Q");
    await expect
      .poll(() => root.textContent, SLOW)
      .toMatch(queued ? /^Fix added\.png.* Qshot\.png/ : /^Fix added\.png.* Qthis please$/);
  },
);

/**
 * Makes this page's styles and scripts see a finger. Chromium's touch emulation would leave the whole
 * browser without a mouse for good, and later tests could not hover.
 */
function pretendTouchScreen() {
  const COARSE = "(pointer: coarse)";
  const changed: CSSMediaRule[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule && rule.media.mediaText === COARSE) {
        rule.media.mediaText = "all";
        changed.push(rule);
      }
      if ("cssRules" in rule) visit(rule.cssRules as CSSRuleList);
    }
  };
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  const realMatchMedia = window.matchMedia.bind(window);
  const matchMedia = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => realMatchMedia(query === COARSE ? "all" : query));
  return {
    [Symbol.dispose]: () => {
      matchMedia.mockRestore();
      for (const rule of changed) rule.media.mediaText = COARSE;
    },
  };
}

it("opens a picture with a tap on a phone, and leaves room to hit the X", async () => {
  const before = [window.innerWidth, window.innerHeight] as const;
  await setViewport(390, 844);
  try {
    await using draft = await mountDraft("images-tap");
    await expect.element(draft.chip("narrow.png")).toBeVisible();
    using _touch = pretendTouchScreen();
    const x = draft.editor.getByRole("button", { name: "Remove narrow.png from the message" });
    const { width, height } = x.element().getBoundingClientRect();
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(32);
    await draft.chip("narrow.png").click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
  } finally {
    await setViewport(...before);
  }
});

it("keeps an image whose mark arrived while the user was typing", async () => {
  await using draft = await mountDraft("images-late");
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  const loose = useComposerDraftStore
    .getState()
    .getComposerDraft(draft.target)!
    .images.find(({ name }) => name === "loose.png")!;
  const { editor } = draft.editor.element() as HTMLElement & { editor: Editor };
  // The keystroke lands before the editor has drawn the text with the new mark.
  await act(async () => {
    useComposerDraftStore.getState().setPrompt(draft.target, `${draft.prompt} ${mark(loose)}`);
    editor.commands.insertContentAt(1, "Much ");
  });
  await expect
    .poll(() => draft.editor.element().textContent, SLOW)
    .toMatch(/^Much Too narrow narrow\.png/);
  expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]);
});

it("takes an image along when a long paste replaces its mark", async () => {
  await using draft = await mountDraft("images-paste-over", { sends: true });
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  const paste = async () => {
    await draft.selectFirstMark();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "A long log line\n".repeat(4_000));
    draft.editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await vi.waitFor(() => expect(draft.files()).toBe(1), SLOW);
    await vi.waitFor(
      () => expect(draft.editor.element().textContent!.split("pasted-text")).toHaveLength(2),
      SLOW,
    );
  };
  await paste();
  await vi.waitFor(() => expect(draft.names()).toEqual(["loose.png", "wide.png"]), SLOW);
  await userEvent.keyboard(UNDO);
  await vi.waitFor(() => expect(draft.files()).toBe(0), SLOW);
  await vi.waitFor(
    () => expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]),
    SLOW,
  );
  await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  await vi.waitFor(() => {
    expect(draft.files()).toBe(1);
    expect(draft.names()).toEqual(["loose.png", "wide.png"]);
  }, SLOW);
  await userEvent.keyboard(UNDO);
  await vi.waitFor(() => {
    expect(draft.files()).toBe(0);
    expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]);
  }, SLOW);
  await paste();
  await vi.waitFor(() => expect(draft.names()).toEqual(["loose.png", "wide.png"]), SLOW);
  const sent = await draft.sent();
  expect(sent.attachments.filter((name) => name.endsWith(".png"))).toEqual([
    "loose.png",
    "wide.png",
  ]);
});

it("brings an image back past the limit, and sends only once there is room", async () => {
  const loose = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 2 }, (_, index) =>
    image(`loose-${index}`, 10 + index),
  );
  const extra = image("extra", 5);
  await using draft = await mountDraft("images-limit", { loose, sends: true });
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  await draft.editor.getByRole("button", { name: "Remove narrow.png from the message" }).click();
  await vi.waitFor(
    () => expect(draft.names()).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1),
    SLOW,
  );
  await act(async () => {
    useComposerDraftStore.getState().addImages(draft.target, [extra]);
  });
  await userEvent.click(draft.editor, { position: { x: 4, y: 4 } });
  await userEvent.keyboard(UNDO);
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  expect(draft.names()).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1);
  expect(draft.names()).toContain("narrow.png");

  await userEvent.keyboard("{Enter}");
  await expect
    .element(
      page.getByRole("button", {
        name: `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`,
      }),
    )
    .toBeVisible();
  expect(dispatchedCommands().some(({ type }) => type === "message.dispatch")).toBe(false);
  await act(async () => {
    useComposerDraftStore.getState().removeImage(draft.target, extra.id);
  });
  const sent = await draft.sent();
  expect(sent.attachments).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
  expect(sent.attachments).toContain("narrow.png");
});

it("treats an image of a queued message like any other mark, through to the saved message", async () => {
  await using draft = await mountDraft("images-queued", { sends: true, queued: true });
  const open = async () => {
    await page.getByRole("button", { name: "Edit queued message" }).click();
    await expect.element(draft.chip("shot.png")).toBeVisible();
  };
  await open();
  await expect.element(draft.inStrip("plain.png")).toBeInTheDocument();
  expect(draft.inStrip("shot.png").query()).toBeNull();
  await vi.waitFor(() =>
    expect(draft.chip("shot.png").element().querySelector("img")).not.toBeNull(),
  );

  await draft.editor.getByRole("button", { name: "Remove shot.png from the message" }).click();
  await expect.element(draft.chip("shot.png")).not.toBeInTheDocument();
  expect(draft.inStrip("shot.png").query()).toBeNull();
  await userEvent.click(draft.editor, { position: { x: 4, y: 4 } });
  await userEvent.keyboard(UNDO);
  await expect.element(draft.chip("shot.png")).toBeVisible();
  await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  await expect.element(draft.chip("shot.png")).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Update queued message" }).click();
  const saved = () => dispatchedCommands().find(({ type }) => type === "queued-run.edit");
  await vi.waitFor(() => expect(saved()).toBeDefined(), SLOW);
  const command = saved();
  if (command?.type !== "queued-run.edit") throw new Error("The message was not saved");
  expect(command.text).toMatch(/^Fix\s+please$/);
  expect(command.attachments?.map(({ name }) => name)).toEqual(["plain.png"]);
  expect(command.context?.records ?? []).toEqual([]);
});

it("says that an image cut before its upload is missing in another window, and undo returns it here", async () => {
  await using draft = await mountDraft("images-other-window", { uploaded: false });
  await expect.element(draft.chip("narrow.png")).toBeVisible();
  await draft.selectFirstMark();
  const clipboardData = new DataTransfer();
  const send = (type: "cut" | "paste") =>
    draft.editor
      .element()
      .dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
  send("cut");
  await vi.waitFor(() => expect(draft.names()).toEqual(["loose.png", "wide.png"]), SLOW);
  // What a window has copied lives in that window only.
  rememberCopiedComposerAttachments(ENVIRONMENT_ID, new Map());
  send("paste");
  await expect
    .element(page.getByText("Couldn't bring narrow.png into this message").first())
    .toBeVisible();
  expect(draft.names()).toEqual(["loose.png", "wide.png"]);
  await userEvent.keyboard(`${UNDO}${UNDO}`);
  await vi.waitFor(
    () => expect(draft.names()).toEqual(["loose.png", "narrow.png", "wide.png"]),
    SLOW,
  );
});
