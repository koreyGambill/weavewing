import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { type EnvironmentId, type ThreadQuestion, ThreadId } from "@weave/contracts";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  useComposerArtifactAnswers,
  useComposerDraftStore,
  useComposerQuestionNoteImages,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { render } from "../../../test/render";
import { useComposerImageGroups } from "../chat/useComposerImageGroups";
import { ComposerContextActionsContext } from "../composerContextActions";
import { QuestionAnswerChip } from "./QuestionAnswerChip";
import { subscribeQuestionReveal } from "./questionReveal";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-images"));

const question: ThreadQuestion = {
  id: "Q1",
  prompt: "Which layout should the settings page use?",
  options: [],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-11-24T12:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
};

const saved = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    latest: null as ThreadQuestion | null,
    prior: [] as ThreadQuestion[],
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show(next: ThreadQuestion | null) {
      this.latest = next;
      for (const listener of listeners) listener();
    },
  };
});

// The card's server calls answer as a server would: a draft save returns the saved workspace,
// and the card then renders the saved question, as a workspace refresh does in the app.
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { useSyncExternalStore } = await import("react");
  let revision = 1;
  return {
    ...(await original()),
    waitingCardsEnvironmentIdsAtom: Atom.make(["env-1" as EnvironmentId]),
    useThreadQuestionsWorkspace: () => {
      const shown = useSyncExternalStore(saved.subscribe, () => saved.latest) ?? question;
      return {
        workspace: { revision, questions: [...saved.prior, shown] },
        sentNotes: [],
        refresh: () => {},
        error: null,
      } as never;
    },
    threadQuestionDraft: { permissionAtom: () => Atom.make(true) } as never,
    useSaveQuestionDraft:
      () =>
      async (id: string, draft: { chosenOptionIds: ReadonlyArray<string>; notes: string }) => {
        revision += 1;
        const next: ThreadQuestion = {
          ...question,
          id,
          answer: {
            chosenOptionIds: [...draft.chosenOptionIds],
            notes: draft.notes,
            submittedAt: null,
            draftRevision: revision,
          },
        };
        saved.show(next);
        return {
          threadId: threadRef.threadId,
          revision,
          items: [],
          artifacts: [],
          summaryNotes: "",
          childPreamble: "",
          updatedAt: null,
          questions: [next],
        } as never;
      },
  };
});
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () => null) as never,
}));

function SavedQuestionCard() {
  const shown = useSyncExternalStore(saved.subscribe, () => saved.latest) ?? question;
  return <ThreadQuestionCard question={shown} threadRef={threadRef} />;
}

/** The composer's answer chips and the attachment strip beside them, as the composer wires them. */
function ComposerWithChips(props: { readonly onExpandImage: (imageId: string) => void }) {
  const records = useComposerArtifactAnswers(threadRef);
  const images = useComposerThreadDraft(threadRef).images;
  const chipImages = useComposerQuestionNoteImages(threadRef);
  const { standaloneComposerImages } = useComposerImageGroups(
    threadRef,
    images,
    [],
    chipImages,
    new Set(),
  );
  return (
    <ComposerContextActionsContext
      value={{
        environmentId: threadRef.environmentId,
        threadRef,
        composerTarget: threadRef,
        expandImage: props.onExpandImage,
        expandVideo: () => {},
        openFile: () => {},
        openMention: () => {},
        openPullRequest: () => {},
      }}
    >
      {records.map((record) => (
        <QuestionAnswerChip key={record.contextId} record={record} />
      ))}
      <ul aria-label="Attachment strip">
        {standaloneComposerImages.map((image) => (
          <li key={image.id}>{image.name}</li>
        ))}
      </ul>
    </ComposerContextActionsContext>
  );
}

/** Forgets the saved question and every draft when the test ends. */
function freshDrafts(): Disposable {
  return {
    [Symbol.dispose]: () => {
      saved.prior = [];
      saved.show(null);
      useComposerDraftStore.setState({ draftsByThreadKey: {} });
    },
  };
}

it("keeps a forwarded answer's number when a local correction has the same id", async () => {
  using _drafts = freshDrafts();
  const latest = {
    ...question,
    id: "Q3",
    answer: { chosenOptionIds: [], notes: "Local", submittedAt: null, draftRevision: 3 },
  };
  const prior: ThreadQuestion = {
    ...question,
    state: "replaced",
    answer: { chosenOptionIds: [], notes: "Original", submittedAt: question.createdAt },
    answeredBy: "user",
    replacedBy: "Q2",
    closedAt: question.createdAt,
  };
  saved.prior = [prior, { ...prior, id: "Q2", replacedBy: "Q3", answeredBy: "agent" }];
  saved.show(latest);
  useComposerDraftStore
    .getState()
    .setArtifactAnswers(threadRef, [
      threadQuestionAnswerRecord(threadRef.threadId, latest)!,
      threadQuestionAnswerRecord("other-thread", { ...latest, prompt: "Forwarded choice" })!,
    ]);
  await using screen = await render(<ComposerWithChips onExpandImage={() => {}} />);
  await expect.element(screen.getByText(/^Q1 · Which layout/)).toBeVisible();
  await expect.element(screen.getByText(/^Q3 · Forwarded choice/)).toBeVisible();
});

async function pngFile(): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 12;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#3366ff";
  context.fillRect(0, 0, 24, 12);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((png) => resolve(png!)));
  return new File([blob], "image.png", { type: "image/png" });
}

async function pasteImage(field: HTMLElement) {
  const transfer = new DataTransfer();
  transfer.items.add(await pngFile());
  field.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
}

const composerImageNames = () =>
  (useComposerDraftStore.getState().getComposerDraft(threadRef)?.images ?? []).map(
    (image) => image.name,
  );

it("holds a pasted image on the card and marks it in the note", async () => {
  using _drafts = freshDrafts();
  // router: false because the card never navigates.
  await using screen = await render(<SavedQuestionCard />, { router: false });
  const note = screen.getByRole("textbox", { name: "Note for Q1" });
  await userEvent.click(note);
  await pasteImage(note.element() as HTMLElement);

  await expect.element(screen.getByRole("img", { name: "[Q1 image 1]" })).toBeVisible();
  await expect.element(note).toHaveValue("[Q1 image 1]");
  await expect.element(screen.getByRole("button", { name: "Remove [Q1 image 1]" })).toBeVisible();
  // Nothing reaches the composer until the answer does.
  expect(composerImageNames()).toEqual([]);
});

it("puts the image in the composer with the answer and takes it out on Remove from message", async () => {
  using _drafts = freshDrafts();
  // router: false because the card never navigates.
  await using screen = await render(<SavedQuestionCard />, { router: false });
  const note = screen.getByRole("textbox", { name: "Note for Q1" });
  await userEvent.click(note);
  await pasteImage(note.element() as HTMLElement);
  await expect.element(note).toHaveValue("[Q1 image 1]");

  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() => expect(composerImageNames()).toEqual(["Q1-image-1.png"]));

  await userEvent.click(screen.getByRole("button", { name: "Remove from message" }));
  await vi.waitFor(() => expect(composerImageNames()).toEqual([]));
  await expect.element(screen.getByRole("img", { name: "[Q1 image 1]" })).toBeVisible();
  await expect.element(note).toHaveValue("[Q1 image 1]");
});

it("keeps a free-text note open as a discussion and leaves it on the card", async () => {
  using _drafts = freshDrafts();
  // router: false because the card never navigates.
  await using screen = await render(<SavedQuestionCard />, { router: false });
  await userEvent.fill(screen.getByRole("textbox", { name: "Note for Q1" }), "Why a sidebar?");
  const draft = () => useComposerDraftStore.getState().getComposerDraft(threadRef);

  await userEvent.tab();
  await userEvent.click(screen.getByRole("checkbox", { name: "Keep open" }));
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() => expect(draft()?.waitingItems.map((record) => record.key)).toEqual(["Q1"]));
  expect(draft()?.artifactAnswers ?? []).toEqual([]);
  await expect
    .element(screen.getByRole("textbox", { name: "Note for Q1" }))
    .toHaveValue("Why a sidebar?");

  await userEvent.click(screen.getByRole("button", { name: "Remove from message" }));
  await vi.waitFor(() => expect(draft()?.waitingItems ?? []).toEqual([]));
});

it("shows an answer's note images as glyphs on its chip, not in the strip, and removes one", async () => {
  using _drafts = freshDrafts();
  const onExpandImage = vi.fn();
  // router: false because the card and the chip never navigate.
  await using screen = await render(
    <>
      <SavedQuestionCard />
      <ComposerWithChips onExpandImage={onExpandImage} />
    </>,
    { router: false },
  );
  const note = screen.getByRole("textbox", { name: "Note for Q1" });
  await userEvent.click(note);
  await pasteImage(note.element() as HTMLElement);
  await expect.element(note).toHaveValue("[Q1 image 1]");
  await pasteImage(note.element() as HTMLElement);
  await expect.element(note).toHaveValue("[Q1 image 1] [Q1 image 2]");
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() =>
    expect(composerImageNames()).toEqual(["Q1-image-1.png", "Q1-image-2.png"]),
  );

  const glyph = (number: number) =>
    screen.getByRole("button", { name: `Image Q1-image-${number}.png on Q1. Show the image` });
  await expect.element(glyph(1)).toBeVisible();
  await expect.element(glyph(2)).toBeVisible();
  await expect
    .element(screen.getByRole("list", { name: "Attachment strip" }))
    .toBeEmptyDOMElement();

  await userEvent.click(glyph(1));
  await userEvent.click(page.getByRole("button", { name: "Open", exact: true }));
  expect(onExpandImage).toHaveBeenCalledWith(
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.images[0]?.id,
  );
  await userEvent.click(page.getByRole("button", { name: "Remove image" }));

  await expect.element(note).toHaveValue("[Q1 image 2]");
  await vi.waitFor(() => expect(composerImageNames()).toEqual(["Q1-image-2.png"]));
  expect(glyph(1).query()).toBeNull();
  await expect.element(glyph(2)).toBeVisible();
  expect(screen.getByRole("img", { name: "[Q1 image 1]" }).query()).toBeNull();
  await expect.element(screen.getByRole("img", { name: "[Q1 image 2]" })).toBeVisible();
  expect(
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers[0]?.note,
  ).toBe("[Q1 image 2]");
});

it("goes from an answer chip's popup to its question card", async () => {
  using _drafts = freshDrafts();
  const reveal = vi.fn(() => true);
  using _subscription = {
    [Symbol.dispose]: subscribeQuestionReveal(scopedThreadKey(threadRef), reveal),
  };
  // router: false because the card and the chip never navigate.
  await using screen = await render(
    <>
      <SavedQuestionCard />
      <ComposerWithChips onExpandImage={() => {}} />
    </>,
    { router: false },
  );
  await userEvent.fill(screen.getByRole("textbox", { name: "Note for Q1" }), "A sidebar");
  await userEvent.tab();
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await userEvent.click(screen.getByRole("button", { name: /Show and edit the answer$/ }));
  await userEvent.click(page.getByRole("button", { name: "Go to Q1" }));
  // The question shows at once in its own list, so the chat loads nothing for it.
  expect(reveal).toHaveBeenCalledWith("Q1", expect.any(Function), false);
});
