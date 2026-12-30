import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProfileId,
  ThreadId,
  type ThreadNote,
  type ThreadNotesGetInput,
  type ThreadNotesSaveInput,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
const state = vi.hoisted(() => ({
  get: vi.fn(),
  fetch: vi.fn(),
  settings: vi.fn(),
  save: vi.fn(),
  send: vi.fn(),
  saveImage: vi.fn(),
  asset: vi.fn(),
}));
vi.mock("../../state/threadNotes", () => ({
  threadNoteGet: state.get,
  fetchThreadNote: state.fetch,
  threadNotesSettings: state.settings,
  persistThreadNote: state.save,
  sendThreadNoteSelection: state.send,
  saveThreadNoteImage: state.saveImage,
  updateThreadNotesSettings: "settings",
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlState: (_environmentId: unknown, resource: unknown) => {
    state.asset(resource);
    return { _tag: "Loading" } as never;
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
import { useComposerDraftStore } from "../../composerDraftStore";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { NotesPanel } from "./NotesPanel";

it("previews private drafts, saves before sharing a selected range, and retains a dirty draft on remount", async () => {
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  const environmentId = EnvironmentId.make("notes-browser");
  const threadId = ThreadId.make("notes-browser");
  let note: ThreadNote = {
    threadId,
    path: "/notes/thread.md",
    text: "private before. share this. private after.",
    revision: "first",
    includeThreadId: true,
    resumeCommand: "codex resume 'native-id'",
    resumeExplanation: "Run on this environment.",
  };
  const atom = Atom.make(AsyncResult.success(note)).pipe(Atom.keepAlive);
  state.get.mockReturnValue(atom);
  state.settings.mockReturnValue(
    Atom.make(AsyncResult.success({ directory: "/notes" })).pipe(Atom.keepAlive),
  );
  let releaseSave = () => {};
  const saveGate = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  state.save.mockImplementation(
    async (_environmentId: EnvironmentId, input: ThreadNotesSaveInput) => {
      await saveGate;
      note = {
        ...note,
        text: input.text,
        includeThreadId: input.includeThreadId,
        revision: "saved",
      };
      appAtomRegistry.set(atom, AsyncResult.success(note));
      return note;
    },
  );
  state.send.mockResolvedValue(note);
  await using view = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <NotesPanel environmentId={environmentId} threadId={threadId} />
    </RegistryContext.Provider>,
  );
  const field = page.getByRole("textbox", { name: "Personal thread notes" });
  await expect.element(field).toHaveValue(note.text);
  expect(state.send).not.toHaveBeenCalled();
  const markdown = "# Draft heading\n\n**Unsaved preview**";
  await field.fill(markdown);
  await page.getByRole("button", { name: "View notes", exact: true }).click();
  await expect.element(page.getByRole("heading", { name: "Draft heading" })).toBeVisible();
  await expect.element(page.getByText("Unsaved preview")).toHaveProperty("tagName", "STRONG");
  await expect.element(field).not.toBeInTheDocument();
  expect(note.text).toBe("private before. share this. private after.");
  expect(useComposerDraftStore.getState().draftsByThreadKey).toEqual({});
  await page.getByRole("button", { name: "Edit notes", exact: true }).click();
  await expect.element(field).toHaveValue(markdown);
  await page.getByRole("button", { name: "Notes directory", exact: true }).click();
  await field.fill("private before. share this. private after. Updated");
  const element = field.element();
  if (!(element instanceof HTMLTextAreaElement)) throw new Error("Expected textarea");
  await act(() => {
    element.focus();
    element.setSelectionRange(16, 26);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
  });
  await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowLeft}{/Shift}");
  await page.getByRole("button", { name: "Add selection to chat" }).click();
  await expect.element(field).toBeDisabled();
  await expect
    .element(page.getByRole("checkbox", { name: "Include thread ID in file" }))
    .toBeDisabled();
  expect(state.send).not.toHaveBeenCalled();
  releaseSave();
  await vi.waitFor(() => {
    const draft =
      useComposerDraftStore.getState().draftsByThreadKey[
        scopedThreadKey({ environmentId, threadId })
      ];
    expect(draft?.reviewComments).toMatchObject([
      { filePath: "/notes/thread.md", text: "share this", startIndex: 16, endIndex: 26 },
    ]);
    expect(JSON.stringify(draft?.reviewComments)).not.toContain("private before");
  });
  expect(state.send).not.toHaveBeenCalled();
  expect(state.save).toHaveBeenCalled();
  await field.fill("Unsent text survives navigation");
  await view.unmount();
  await using reopened = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <NotesPanel environmentId={environmentId} threadId={threadId} />
    </RegistryContext.Provider>,
  );
  await expect
    .element(page.getByRole("textbox", { name: "Personal thread notes" }))
    .toHaveValue("Unsent text survives navigation");
  expect(reopened.container).toBeInTheDocument();
  expect(state.send).not.toHaveBeenCalled();
});

it("links saved images where the cursor was, or at the end after earlier text changed", async () => {
  state.saveImage.mockReset();
  const environmentId = EnvironmentId.make("notes-image");
  const threadId = ThreadId.make("notes-image");
  const note: ThreadNote = {
    threadId,
    path: "/notes/thread-abc.md",
    text: "before after",
    revision: "first",
    includeThreadId: false,
    resumeCommand: null,
    resumeExplanation: "Unavailable.",
  };
  state.get.mockReturnValue(Atom.make(AsyncResult.success(note)).pipe(Atom.keepAlive));
  state.settings.mockReturnValue(
    Atom.make(AsyncResult.success({ directory: "/notes" })).pipe(Atom.keepAlive),
  );
  state.save.mockImplementation(
    async (_environmentId: EnvironmentId, input: ThreadNotesSaveInput) => ({
      ...note,
      text: input.text,
    }),
  );
  let releaseUpload = () => {};
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  state.saveImage
    .mockResolvedValueOnce({ notePath: note.path, path: "thread-abc-images/0123.png" })
    .mockRejectedValueOnce(new Error("Notes can hold PNG, JPEG, GIF, or WebP images."))
    .mockImplementationOnce(async () => {
      await uploadGate;
      return { notePath: note.path, path: "thread-abc-images/4567.png" };
    });
  await using _view = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <NotesPanel environmentId={environmentId} threadId={threadId} />
    </RegistryContext.Provider>,
  );
  const field = page.getByRole("textbox", { name: "Personal thread notes" });
  await expect.element(field).toHaveValue(note.text);
  const element = field.element();
  if (!(element instanceof HTMLTextAreaElement)) throw new Error("Expected textarea");
  const paste = (at: number, ...files: File[]) =>
    act(() => {
      const clipboardData = new DataTransfer();
      for (const file of files) clipboardData.items.add(file);
      element.setSelectionRange(at, at);
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
    });
  await paste(
    7,
    new File(["png"], "Screen Shot.png", { type: "image/png" }),
    new File(["<svg/>"], "vector.png", { type: "image/png" }),
  );
  await expect
    .element(field)
    .toHaveValue("before \n![Screen Shot](thread-abc-images/0123.png)\nafter");
  await expect
    .element(page.getByText("vector.png: Notes can hold PNG, JPEG, GIF, or WebP images."))
    .toBeVisible();
  expect(state.saveImage).toHaveBeenCalledWith(environmentId, {
    threadId,
    dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
  });
  await paste(7, new File(["png"], "late.png", { type: "image/png" }));
  await field.fill("typed first");
  releaseUpload();
  await expect.element(field).toHaveValue("typed first\n![late](thread-abc-images/4567.png)\n");
});

it("follows another window's change to the computer's page, and keeps its own text when both changed", async () => {
  const environmentId = EnvironmentId.make("notes-computer");
  let onServer: ThreadNote = {
    threadId: null,
    path: "/notes/Notes.md",
    text: "first",
    revision: "first",
    includeThreadId: false,
    resumeCommand: null,
    resumeExplanation: "",
  };
  const atom = Atom.make(() => AsyncResult.success(onServer)).pipe(Atom.keepAlive);
  state.get.mockReturnValue(atom);
  state.settings.mockReturnValue(
    Atom.make(AsyncResult.success({ directory: "/notes" })).pipe(Atom.keepAlive),
  );
  state.save.mockReset();
  state.save.mockRejectedValue(
    Object.assign(new Error("This note changed outside this editor."), {
      _tag: "ThreadNotesError",
      code: "conflict",
    }),
  );
  state.fetch.mockReset();
  state.fetch.mockImplementation(async () => onServer);
  const copy = vi.spyOn(navigator.clipboard, "writeText");
  using _copy = { [Symbol.dispose]: () => copy.mockRestore() };
  await using _view = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <NotesPanel environmentId={environmentId} threadId={null} />
    </RegistryContext.Provider>,
  );
  const field = page.getByRole("textbox", { name: "Notes", exact: true });
  await expect.element(field).toHaveValue("first");
  await page.getByRole("button", { name: "Notes directory", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Use directory" })).toBeVisible();
  expect(page.getByRole("checkbox").elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "Add selection to chat" }).elements()).toHaveLength(0);

  // The other window only changes what the server has; this one has to ask.
  const fromOtherWindow = (text: string) => {
    onServer = { ...onServer, text, revision: text };
  };
  fromOtherWindow("other window\n\n![Plan](Notes-images/0123.png)");
  await expect.element(field).toHaveValue("other window\n\n![Plan](Notes-images/0123.png)");
  await page.getByRole("button", { name: "View notes", exact: true }).click();
  await vi.waitFor(() =>
    expect(state.asset).toHaveBeenCalledWith({
      _tag: "draft-workspace-file",
      cwd: "/notes",
      path: "/notes/Notes-images/0123.png",
    }),
  );
  await page.getByRole("button", { name: "Edit notes", exact: true }).click();

  // Text that arrives above the cursor moves the cursor along with the words it stands in.
  const editor = field.element() as HTMLTextAreaElement;
  editor.setSelectionRange("other ".length, "other ".length);
  fromOtherWindow("Their line\nother window\n\n![Plan](Notes-images/0123.png)");
  await expect
    .element(field)
    .toHaveValue("Their line\nother window\n\n![Plan](Notes-images/0123.png)");
  expect(editor.selectionStart).toBe("Their line\nother ".length);

  await field.fill("mine");
  fromOtherWindow("theirs");
  await expect.element(page.getByRole("alert")).toMatchTextContent(/changed outside this editor/);
  await expect.element(field).toHaveValue("mine");
  // Saving again could only fail, so there is one way on, and it takes the text along.
  expect(page.getByRole("button", { name: "Retry save" }).elements()).toHaveLength(0);
  const copyAndLoad = page.getByRole("button", { name: "Copy my text and load the saved note" });
  copy.mockRejectedValue(new Error("blocked"));
  await copyAndLoad.click();
  await expect.element(page.getByRole("alert")).toMatchTextContent(/Your text is still here/);
  await expect.element(field).toHaveValue("mine");
  copy.mockReset();
  copy.mockResolvedValue();
  await copyAndLoad.click();
  await expect.element(field).toHaveValue("theirs");
  expect(copy).toHaveBeenCalledWith("mine");
  await expect.element(field).toHaveFocus();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

it("shows each profile its own page, and saves text to the page it was typed on", async () => {
  const environmentId = EnvironmentId.make("notes-profiles");
  const personal = ProfileId.make("personal-k3x9f2");
  const noteOf = (profileId: ProfileId | undefined, text: string): ThreadNote => ({
    threadId: null,
    ...(profileId === undefined ? {} : { profileId }),
    path: profileId === undefined ? "/notes/Notes.md" : `/notes/Notes-${profileId}.md`,
    text,
    revision: text,
    includeThreadId: false,
    resumeCommand: null,
    resumeExplanation: "",
  });
  const answer = (note: ThreadNote) => Atom.make(AsyncResult.success(note)).pipe(Atom.keepAlive);
  const pages = {
    work: answer(noteOf(undefined, "of Work")),
    personal: answer(noteOf(personal, "of Personal")),
  };
  state.get.mockImplementation(({ input }: { input: ThreadNotesGetInput }) =>
    input.profileId === personal ? pages.personal : pages.work,
  );
  state.settings.mockReturnValue(
    Atom.make(AsyncResult.success({ directory: "/notes" })).pipe(Atom.keepAlive),
  );
  state.save.mockReset();
  state.save.mockImplementation(async (_environmentId, input: ThreadNotesSaveInput) => {
    const saved = noteOf(input.profileId, input.text);
    appAtomRegistry.set(
      input.profileId === personal ? pages.personal : pages.work,
      AsyncResult.success(saved),
    );
    return saved;
  });
  const show = (profile: { id: ProfileId | undefined; name: string }) => (
    <RegistryContext.Provider value={appAtomRegistry}>
      <NotesPanel
        key={profile.name}
        environmentId={environmentId}
        threadId={null}
        profile={profile}
      />
    </RegistryContext.Provider>
  );
  const [work, home] = [
    { id: undefined, name: "Work" },
    { id: personal, name: "Personal" },
  ];
  await using view = await render(show(home));
  const field = page.getByRole("textbox", { name: "Notes", exact: true });
  await expect.element(field).toHaveValue("of Personal");
  await field.fill("typed in Personal");
  await view.rerender(show(work));
  await expect.element(field).toHaveValue("of Work");
  await expect
    .poll(() => state.save.mock.calls.map(([, input]) => input))
    .toEqual([expect.objectContaining({ profileId: personal, text: "typed in Personal" })]);
  await view.rerender(show(home));
  await expect.element(field).toHaveValue("typed in Personal");
  await page.getByRole("button", { name: "Notes directory", exact: true }).click();
  await expect.element(page.getByText("/notes/Notes-personal-k3x9f2.md")).toBeVisible();
});

it("keeps what was typed while the computer is away, and saves it once it answers", async () => {
  const environmentId = EnvironmentId.make("notes-away");
  let onServer: ThreadNote = {
    threadId: null,
    path: "/notes/Notes.md",
    text: "before",
    revision: "before",
    includeThreadId: false,
    resumeCommand: null,
    resumeExplanation: "",
  };
  let away = false;
  const atom = Atom.make(() =>
    away ? AsyncResult.initial<ThreadNote>(true) : AsyncResult.success(onServer),
  ).pipe(Atom.keepAlive);
  state.get.mockReturnValue(atom);
  state.settings.mockReturnValue(
    Atom.make(AsyncResult.success({ directory: "/notes" })).pipe(Atom.keepAlive),
  );
  state.save.mockReset();
  state.save.mockImplementation(async (_id: EnvironmentId, input: ThreadNotesSaveInput) => {
    if (away) throw new Error("socket closed");
    onServer = { ...onServer, text: input.text, revision: input.text };
    return onServer;
  });
  await using _view = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <NotesPanel environmentId={environmentId} threadId={null} />
    </RegistryContext.Provider>,
  );
  const field = page.getByRole("textbox", { name: "Notes", exact: true });
  await expect.element(field).toHaveValue("before");
  away = true;
  await field.fill("typed while away");
  await expect.element(page.getByRole("alert")).toMatchTextContent(/cannot be reached/);
  expect(page.getByRole("button", { name: "Reload saved note" }).elements()).toHaveLength(0);
  await expect.element(field).toHaveValue("typed while away");
  expect(onServer.text).toBe("before");
  away = false;
  await act(() => appAtomRegistry.refresh(atom));
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(onServer.text).toBe("typed while away"));
});

it("asks for the computer's page only while it is visible, and at once when the window gets the focus", async () => {
  using _timers = fakeTimers();
  const environmentId = EnvironmentId.make("notes-focus");
  let asked = 0;
  const atom = Atom.make(() => {
    asked += 1;
    return AsyncResult.success<ThreadNote>({
      threadId: null,
      path: "/notes/Notes.md",
      text: `answer ${asked}`,
      revision: `answer ${asked}`,
      includeThreadId: false,
      resumeCommand: null,
      resumeExplanation: "",
    });
  }).pipe(Atom.keepAlive);
  state.get.mockReturnValue(atom);
  state.settings.mockReturnValue(
    Atom.make(AsyncResult.success({ directory: "/notes" })).pipe(Atom.keepAlive),
  );
  await using _view = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <NotesPanel environmentId={environmentId} threadId={null} />
    </RegistryContext.Provider>,
  );
  const field = page.getByRole("textbox", { name: "Notes", exact: true });
  await expect.element(field).toHaveValue("answer 1");

  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    await act(() => vi.advanceTimersByTime(20_000));
    expect(asked).toBe(1);
  } finally {
    visibility.mockRestore();
  }
  await act(() => window.dispatchEvent(new Event("focus")));
  // Checked before any wait, because waiting also advances the timer.
  expect(asked).toBe(2);
  await expect.element(field).toHaveValue("answer 2");
  await act(() => vi.advanceTimersByTime(2_000));
  await expect.element(field).toHaveValue("answer 3");
});
