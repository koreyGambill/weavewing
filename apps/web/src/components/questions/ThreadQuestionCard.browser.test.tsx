import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type ResolvedKeybindingsConfig,
  type ThreadQuestion,
  ThreadId,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";

import "~/index.css";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

// Every card write answers as the server would; set to refuse the next one.
const writes = vi.hoisted(() => ({ refuseNext: false, sent: [] as unknown[] }));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() =>
    async ({ input }: { input: unknown }) => {
      writes.sent.push(input);
      if (writes.refuseNext) {
        writes.refuseNext = false;
        return { _tag: "Failure", cause: new Error("Connection lost.") };
      }
      return { _tag: "Success", value: { revision: 1, questions: [] } };
    }) as never,
}));
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    threadQuestionDraft: {
      ...actual.threadQuestionDraft,
      permissionAtom: () => Atom.make(true),
    } as never,
  };
});

// The app's keybindings, which a test can replace to try a custom binding.
const appKeybindings = vi.hoisted(() => ({
  atom: null as Atom.Writable<ResolvedKeybindingsConfig> | null,
}));
vi.mock(import("../../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { mergeWithDefaultKeybindings } = await import("@t3tools/shared/keybindings");
  const atom = Atom.make(mergeWithDefaultKeybindings([])).pipe(Atom.keepAlive);
  appKeybindings.atom = atom;
  return { ...(await original()), primaryServerKeybindingsAtom: atom };
});

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));

const answered: ThreadQuestion = {
  id: "Q8",
  prompt: "Which machine should agents drive?",
  options: [
    { id: "mac", label: "Mac only", description: "Works today" },
    { id: "pc", label: "Mac now, investigate the PC", description: "" },
  ],
  recommendedOptionIds: ["mac"],
  multiSelect: false,
  state: "answered",
  createdAt: "2026-11-24T12:00:00.000Z",
  closedAt: "2026-11-24T12:10:00.000Z",
  answer: {
    chosenOptionIds: ["pc"],
    notes: "Windows should work if possible.",
    submittedAt: "2026-11-24T12:05:00.000Z",
  },
  answeredBy: "user",
  replacedBy: null,
};

it("expands a closed question into the full card, read-only, with its answer chosen", async () => {
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={answered} threadRef={threadRef} />,
    { router: false },
  );
  await expect.element(screen.getByRole("radio")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /Which machine/ }));

  const chosen = screen.getByRole("radio", { name: /investigate the PC/ });
  await expect.element(chosen).toBeChecked();
  await expect.element(chosen).toBeDisabled();
  await expect.element(screen.getByRole("radio", { name: /Mac only/ })).not.toBeChecked();
  await expect.element(screen.getByText("Recommended")).toBeVisible();
  await expect
    .element(screen.getByRole("paragraph"))
    .toHaveTextContent("Windows should work if possible.");
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Reopen" })).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: /Which machine/ }));
  await expect.element(screen.getByRole("radio")).not.toBeInTheDocument();
});

it("moves a closed question's controls under its title on a phone-width card", async () => {
  // router: false because the card never navigates.
  await using screen = await render(
    <div style={{ width: 358 }}>
      <ThreadQuestionCard question={answered} threadRef={threadRef} />
    </div>,
    { router: false },
  );
  const title = screen.getByRole("button", { name: /Which machine/ });
  const reopen = screen.getByRole("button", { name: "Reopen" });
  await expect.element(reopen).toBeVisible();
  const line = title.element().getBoundingClientRect();
  expect(reopen.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(line.bottom);
  expect(
    screen.getByText("Which machine should agents drive?").element().clientWidth,
  ).toBeGreaterThan(100);
});

const longDescription =
  "Runs every agent on the Mac today, then measures whether the PC can take over the long builds.";

it("shows option descriptions in full until the card's toggle cuts them to one line", async () => {
  const question = {
    ...answered,
    options: [{ id: "mac", label: "Mac only", description: longDescription }, answered.options[1]!],
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <div style={{ width: 280 }}>
      <ThreadQuestionCard question={question} threadRef={threadRef} />
    </div>,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: /Which machine/ }));

  const description = screen.getByText(longDescription);
  const cutOff = () => description.element().scrollWidth > description.element().clientWidth;
  await expect.element(description).toBeVisible();
  expect(cutOff()).toBe(false);

  await userEvent.click(screen.getByRole("button", { name: "Collapse option descriptions" }));
  await vi.waitFor(() => expect(cutOff()).toBe(true));
  await userEvent.click(screen.getByRole("button", { name: "Expand option descriptions" }));
  await vi.waitFor(() => expect(cutOff()).toBe(false));
});

it("offers the description toggle only when an option has a description", async () => {
  const question = {
    ...answered,
    options: answered.options.map((option) => ({ ...option, description: "" })),
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={question} threadRef={threadRef} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: /Which machine/ }));
  await expect.element(screen.getByRole("radio", { name: /Mac only/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /option descriptions/ }))
    .not.toBeInTheDocument();
});

it("discusses an open question through a composer reference, with or without a note", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  function Card() {
    // Re-renders when the composer changes, as the timeline row does.
    useSyncExternalStore(useComposerDraftStore.subscribe, () =>
      useComposerDraftStore.getState().getComposerDraft(threadRef),
    );
    return <ThreadQuestionCard question={open} threadRef={threadRef} />;
  }
  const records = () =>
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.waitingItems ?? [];
  // router: false because the card never navigates.
  await using screen = await render(<Card />, { router: false });
  const discuss = screen.getByRole("button", { name: "Discuss Q8" });
  await expect.element(discuss).toBeEnabled();

  await userEvent.click(discuss);
  await vi.waitFor(() =>
    expect(records().map((record) => [record.label, record.itemKind, record.key])).toEqual([
      ["Q8 · discuss · Which machine should agents drive?", "question", "Q8"],
    ]),
  );
  await expect.element(discuss).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("In composer")).toBeVisible();
  // Nothing went in as an artifact answer or comment.
  expect(
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? [],
  ).toEqual([]);

  await userEvent.click(discuss);
  await vi.waitFor(() => expect(records()).toEqual([]));
  await expect.element(discuss).toHaveAttribute("aria-pressed", "false");
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
});

it("keeps a question's Discuss reference when the server refuses its dismissal", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  function Card() {
    useSyncExternalStore(useComposerDraftStore.subscribe, () =>
      useComposerDraftStore.getState().getComposerDraft(threadRef),
    );
    return <ThreadQuestionCard question={open} threadRef={threadRef} />;
  }
  const records = () =>
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.waitingItems ?? [];
  // router: false because the card never navigates.
  await using screen = await render(<Card />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Discuss Q8" }));
  await vi.waitFor(() => expect(records()).toHaveLength(1));
  writes.refuseNext = true;
  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await vi.waitFor(() =>
    expect(writes.sent.at(-1)).toMatchObject({ id: "Q8", state: "withdrawn" }),
  );
  expect(records()).toHaveLength(1);
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
});

const drafted: ThreadQuestion = {
  ...answered,
  state: "open",
  closedAt: null,
  answer: { chosenOptionIds: ["mac"], notes: "", submittedAt: null, draftRevision: 1 },
  answeredBy: null,
};

function DraftedCard() {
  // Re-renders when the composer changes, as the timeline row does.
  useSyncExternalStore(useComposerDraftStore.subscribe, () =>
    useComposerDraftStore.getState().getComposerDraft(threadRef),
  );
  return <ThreadQuestionCard question={drafted} threadRef={threadRef} />;
}

const queuedAnswers = () =>
  (useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? []).map(
    (record) => [record.questionId, record.choice],
  );
const mod = () => (navigator.platform.includes("Mac") ? "Meta" : "Control");
// Starts each shortcut test with an empty composer and empties it again, even after a failure.
const emptyComposer = () => {
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  return { [Symbol.dispose]: () => useComposerDraftStore.setState({ draftsByThreadKey: {} }) };
};

it("answers from the note with the answer shortcut, while Enter still starts a new line", async () => {
  using _composer = emptyComposer();
  // router: false because the card never navigates.
  await using screen = await render(<DraftedCard />, { router: false });
  const note = screen.getByRole("textbox", { name: "Note for Q8" });
  await userEvent.click(note);
  await userEvent.keyboard("First{Enter}Second");
  await expect.element(note).toHaveValue("First\nSecond");
  expect(queuedAnswers()).toEqual([]);

  await userEvent.keyboard(`{${mod()}>}{Enter}{/${mod()}}`);
  await vi.waitFor(() => expect(queuedAnswers()).toEqual([["Q8", "Mac only"]]));
});

it("leaves the answer shortcut to an input method that is composing", async () => {
  using _composer = emptyComposer();
  // router: false because the card never navigates.
  await using screen = await render(<DraftedCard />, { router: false });
  const note = screen.getByRole("textbox", { name: "Note for Q8" });
  await userEvent.click(note);
  const mac = navigator.platform.includes("Mac");
  // The shortcut's handler cancels the key it takes, so an uncancelled key reached no handler.
  const composing = new KeyboardEvent("keydown", {
    key: "Enter",
    ctrlKey: !mac,
    metaKey: mac,
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  expect(note.element().dispatchEvent(composing)).toBe(true);

  await userEvent.keyboard(`{${mod()}>}{Enter}{/${mod()}}`);
  await vi.waitFor(() => expect(queuedAnswers()).toEqual([["Q8", "Mac only"]]));
});

it("answers through a leader binding for the shortcut", async () => {
  using _composer = emptyComposer();
  appAtomRegistry.set(
    appKeybindings.atom!,
    mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([{ key: "leader enter", command: "question.answer" }]),
    ),
  );
  using _bindings = {
    [Symbol.dispose]: () =>
      appAtomRegistry.set(appKeybindings.atom!, mergeWithDefaultKeybindings([])),
  };
  // router: false because the card never navigates.
  await using screen = await render(<DraftedCard />, { router: false });
  await userEvent.click(screen.getByRole("textbox", { name: "Note for Q8" }));
  await userEvent.keyboard("{Control>}a{/Control}{Enter}");
  await vi.waitFor(() => expect(queuedAnswers()).toEqual([["Q8", "Mac only"]]));
});
