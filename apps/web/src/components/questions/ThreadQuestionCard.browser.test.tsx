import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { scopeThreadRef, scopedThreadKey } from "@weave/client-runtime/environment";
import {
  type EnvironmentId,
  type Group,
  GroupId,
  type GroupProjection,
  type MessageId,
  type ResolvedKeybindingsConfig,
  type ThreadQuestion,
  type ThreadWorkspace,
  ThreadId,
} from "@weave/contracts";
import type { Atom } from "effect/reactivity";
import { Profiler, useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@weave/shared/keybindings";

import "~/index.css";

import { act, render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { questionDraftWriter } from "./questionDraftWriter";
import { toastManager } from "../ui/toast";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

// Every card write answers as the server would; set to refuse the next one.
const writes = vi.hoisted(() => ({
  refuseNext: null as string | null,
  sent: [] as unknown[],
  refreshes: 0,
  /** Saves as the server would, in a test that needs what it answers or how long it takes. */
  server: null as ((input: never) => Promise<unknown>) | null,
}));
// One function for every caller, as the app's memoized hooks return.
vi.mock(import("../../state/use-atom-command"), async () => {
  const Cause = await import("effect/Cause");
  const command = async ({ input }: { input: unknown }) => {
    writes.sent.push(input);
    const reason = writes.refuseNext;
    if (reason !== null) {
      writes.refuseNext = null;
      return { _tag: "Failure", cause: Cause.fail(new Error(reason)) };
    }
    if (writes.server !== null)
      return { _tag: "Success", value: await writes.server(input as never) };
    return { _tag: "Success", value: { revision: 1, questions: [] } };
  };
  return { useAtomCommand: (() => command) as never };
});
// Whether the user may update questions, such as retagging one; a test turns it off.
const updateAccess = vi.hoisted(() => ({ atom: null as Atom.Writable<boolean> | null }));
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  updateAccess.atom = Atom.make(true).pipe(Atom.keepAlive);
  return {
    ...actual,
    threadQuestionDraft: {
      ...actual.threadQuestionDraft,
      permissionAtom: () => Atom.make(true),
    } as never,
    threadQuestionUpdate: {
      ...actual.threadQuestionUpdate,
      permissionAtom: () => updateAccess.atom!,
    } as never,
  };
});
// The environment's initiatives and goals, empty unless a test sets them.
const groupState = vi.hoisted(() => ({
  atom: null as Atom.Writable<Map<EnvironmentId, GroupProjection>> | null,
}));
vi.mock(import("../../state/groups"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  groupState.atom = Atom.make(new Map<EnvironmentId, GroupProjection>()).pipe(Atom.keepAlive);
  return { ...(await original()), groupProjectionsAtom: groupState.atom };
});
vi.mock(import("../../state/query"), async (original) => {
  const refresher = {
    refresh: () => {
      writes.refreshes += 1;
    },
    isPending: () => false,
  };
  return { ...(await original()), useEnvironmentQueryRefresh: () => refresher };
});

// Each card reads its held images once per render, which counts the card's renders.
const cardRenders = vi.hoisted(() => vi.fn<(questionId: string) => void>());
vi.mock(import("./questionNoteImages"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useQuestionNoteImages: (ref, questionId) => {
      cardRenders(questionId);
      return actual.useQuestionNoteImages(ref, questionId);
    },
  };
});

// The app's keybindings, which a test can replace to try a custom binding.
const appKeybindings = vi.hoisted(() => ({
  atom: null as Atom.Writable<ResolvedKeybindingsConfig> | null,
}));
vi.mock(import("../../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { mergeWithDefaultKeybindings } = await import("@weave/shared/keybindings");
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

const dismissed: ThreadQuestion = {
  ...answered,
  state: "withdrawn",
  answer: null,
  answeredBy: null,
  userChangedAt: "2026-11-24T12:10:00.000Z",
};

it("keeps an answered question's whole card, read-only, with its answer chosen", async () => {
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={answered} threadRef={threadRef} />,
    { router: false },
  );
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
  await expect.element(screen.getByText("Received by the agent")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Which machine/ }))
    .not.toBeInTheDocument();
});

it("shrinks a dismissed question to one line that expands into the card", async () => {
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={dismissed} threadRef={threadRef} />,
    { router: false },
  );
  await expect.element(screen.getByText("Dismissed")).toBeVisible();
  await expect.element(screen.getByRole("radio")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /Which machine/ }));
  await expect.element(screen.getByRole("radio", { name: /Mac only/ })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Reopen" })).toBeVisible();
});

it("moves a closed question's controls under its title on a phone-width card", async () => {
  // router: false because the card never navigates.
  await using screen = await render(
    <div style={{ width: 358 }}>
      <ThreadQuestionCard question={dismissed} threadRef={threadRef} />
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

it("shows how long an open question has waited, with the exact time on hover", async () => {
  const createdAt = "2026-11-24T12:00:00.000Z";
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    createdAt,
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(<ThreadQuestionCard question={open} threadRef={threadRef} />, {
    router: false,
  });
  const card = screen.getByRole("region", { name: /^Q8:/ });
  // Asked weeks before any run, so it reads in days.
  const age = card.getByText(/^\d+d ago$/);
  await expect.element(age).toBeVisible();
  expect(age.element().closest("time")?.getAttribute("dateTime")).toBe(createdAt);
  await userEvent.hover(age);
  await expect.element(page.getByText(/^Asked \S/)).toBeVisible();
});

it("leaves the age off a closed question's line", async () => {
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={answered} threadRef={threadRef} />,
    { router: false },
  );
  await expect.element(screen.getByRole("button", { name: "Reopen" })).toBeVisible();
  expect(document.querySelector("time")).toBeNull();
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
  await expect.element(screen.getByRole("radio", { name: /Mac only/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /option descriptions/ }))
    .not.toBeInTheDocument();
});

it("leaves the description toggle off a card in the chat", async () => {
  const question = {
    ...answered,
    options: [{ id: "mac", label: "Mac only", description: longDescription }, answered.options[1]!],
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={question} threadRef={threadRef} inTimeline />,
    { router: false },
  );
  await expect.element(screen.getByText(longDescription)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /option descriptions/ }))
    .not.toBeInTheDocument();
});

const openQuestion: ThreadQuestion = {
  ...answered,
  state: "open",
  closedAt: null,
  answer: null,
  answeredBy: null,
};

it("keeps the title row to the ref, the title and the status, with the rest on a line below", async () => {
  const replaced: ThreadQuestion = {
    ...answered,
    id: "Q7",
    state: "replaced",
    replacedBy: "Q8",
    answer: { chosenOptionIds: [], notes: "Why the PC at all?", submittedAt: null },
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard
      question={openQuestion}
      threadRef={threadRef}
      replaces={replaced}
      inTimeline
    />,
    { router: false },
  );
  const card = screen.getByRole("region", { name: /^Q8:/ }).element();
  const header = card.querySelector("header")!;
  const replaces = screen.getByRole("button", { name: "Replaces Q7" });
  const useNote = screen.getByRole("button", { name: "Use note from Q7" });
  const age = card.querySelector("time")!;
  await expect.element(replaces).toBeVisible();
  for (const element of [replaces.element(), useNote.element(), age]) {
    expect(header.contains(element)).toBe(false);
    expect(element.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      header.getBoundingClientRect().bottom,
    );
  }
  expect(header.textContent).toBe(
    "Q8Which machine should agents drive?" +
      header.querySelector("[data-slot=question-status]")!.textContent,
  );
});

it("keeps the title's width as an open card's status changes, and lets it reflow once sent", async () => {
  const widths = async (question: ThreadQuestion, label: string) => {
    // router: false because the card never navigates.
    await using screen = await render(
      <div style={{ width: 480 }}>
        <ThreadQuestionCard question={question} threadRef={threadRef} inTimeline />
      </div>,
      { router: false },
    );
    const card = screen.getByRole("region", { name: /^Q8:/ });
    await expect.element(card.getByText(label, { exact: true })).toBeVisible();
    return {
      title: card.getByRole("heading").element().getBoundingClientRect().width,
      status: card.element().querySelector("[data-slot=question-status]")!.getBoundingClientRect()
        .width,
    };
  };
  const open = await widths(openQuestion, "Open");
  const snoozed = await widths({ ...openQuestion, state: "deferred" }, "Snoozed");
  const drafted = await widths(
    { ...openQuestion, answer: { chosenOptionIds: ["mac"], notes: "", submittedAt: null } },
    "Drafted",
  );
  const received = await widths(answered, "Received by the agent");
  expect(open.status).toBeGreaterThan(0);
  expect(snoozed).toEqual(open);
  expect(drafted).toEqual(open);
  // The open card reserves no room for the long sent and received labels.
  expect(received.status).toBeGreaterThan(open.status);
});

// Starts each composer test with an empty composer and empties it again, even after a failure.
const emptyComposer = () => {
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  return { [Symbol.dispose]: () => useComposerDraftStore.setState({ draftsByThreadKey: {} }) };
};

function ComposerCard({ question }: { readonly question: ThreadQuestion }) {
  // Re-renders when the composer changes, as the timeline row does.
  useSyncExternalStore(useComposerDraftStore.subscribe, () =>
    useComposerDraftStore.getState().getComposerDraft(threadRef),
  );
  return <ThreadQuestionCard question={question} threadRef={threadRef} />;
}

/** What the composer holds for each question: an answer's choice, or a discussion. */
const composerResponses = () => {
  const draft = useComposerDraftStore.getState().getComposerDraft(threadRef);
  return [
    ...(draft?.artifactAnswers ?? []).map((record) => [record.questionId, record.choice]),
    ...(draft?.waitingItems ?? []).map((record) => [record.key, "discussion"]),
  ];
};

it("adds a note with nothing picked as a discussion, with no Discuss button", async () => {
  using _composer = emptyComposer();
  const noted: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: { chosenOptionIds: [], notes: "Why the PC?", submittedAt: null, draftRevision: 1 },
    answeredBy: null,
  };
  const forwarded = threadQuestionAnswerRecord("other-thread", {
    ...noted,
    answer: { chosenOptionIds: ["mac"], notes: "", submittedAt: null },
  })!;
  useComposerDraftStore.getState().setArtifactAnswers(threadRef, [forwarded]);
  // router: false because the card never navigates.
  await using screen = await render(<ComposerCard question={noted} />, { router: false });
  await expect.element(screen.getByRole("button", { name: /Discuss/ })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("checkbox", { name: "Keep open" })).not.toBeInTheDocument();

  await expect.element(screen.getByText("In message")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() =>
    expect(composerResponses()).toEqual([
      [forwarded.questionId, forwarded.choice],
      ["Q8", "discussion"],
    ]),
  );
  await expect.element(screen.getByText("In message")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Remove from message" }));
  await vi.waitFor(() =>
    expect(composerResponses()).toEqual([[forwarded.questionId, forwarded.choice]]),
  );
  await expect.element(screen.getByRole("button", { name: "Add to message" })).toBeVisible();
});

it("adds a free-text note as the answer, or as a discussion while Keep open is ticked", async () => {
  using _composer = emptyComposer();
  const freeText: ThreadQuestion = {
    ...answered,
    options: [],
    recommendedOptionIds: [],
    state: "open",
    closedAt: null,
    answer: { chosenOptionIds: [], notes: "Use the Mac.", submittedAt: null, draftRevision: 1 },
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(<ComposerCard question={freeText} />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() => expect(composerResponses()).toEqual([["Q8", ""]]));

  const keepOpen = screen.getByRole("checkbox", { name: "Keep open" });
  await userEvent.click(keepOpen);
  await vi.waitFor(() => expect(composerResponses()).toEqual([["Q8", "discussion"]]));
  await expect.element(keepOpen).toBeChecked();
  await userEvent.click(keepOpen);
  await vi.waitFor(() => expect(composerResponses()).toEqual([["Q8", ""]]));
});

const dismissHint =
  "The agent will see that you dismissed this question when you next send a message.";
const dismissals = () =>
  writes.sent.filter((input) => (input as { state?: string }).state === "withdrawn");

it("dismisses a question, saying the agent hears of it, and takes its response out of the composer", async () => {
  using _composer = emptyComposer();
  const noted: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: { chosenOptionIds: ["mac"], notes: "", submittedAt: null, draftRevision: 1 },
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(<ComposerCard question={noted} />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() => expect(composerResponses()).toEqual([["Q8", "Mac only"]]));

  const dismiss = screen.getByRole("button", { name: "Dismiss Q8" });
  await expect.element(dismiss).toHaveAccessibleDescription(dismissHint);
  await userEvent.hover(dismiss);
  await expect.element(page.getByText(dismissHint)).toBeVisible();

  const before = dismissals().length;
  await userEvent.click(dismiss);
  await vi.waitFor(() => expect(dismissals().length).toBe(before + 1));
  expect(dismissals().at(-1)).toEqual({
    threadId: threadRef.threadId,
    id: "Q8",
    state: "withdrawn",
  });
  await vi.waitFor(() => expect(composerResponses()).toEqual([]));
});

it("keeps a question's discussion in the composer when the server refuses its dismissal", async () => {
  using _composer = emptyComposer();
  const noted: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: { chosenOptionIds: [], notes: "Why the PC?", submittedAt: null, draftRevision: 1 },
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(<ComposerCard question={noted} />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() => expect(composerResponses()).toEqual([["Q8", "discussion"]]));

  const before = dismissals().length;
  writes.refuseNext = "offline";
  // A failed click leaves the refusal unspent, which would refuse the next test's write.
  using _refusal = { [Symbol.dispose]: () => (writes.refuseNext = null) };
  await userEvent.click(screen.getByRole("button", { name: "Dismiss Q8" }));
  await vi.waitFor(() => expect(dismissals().length).toBe(before + 1));
  await expect.element(screen.getByRole("button", { name: "Dismiss Q8" })).toBeEnabled();
  expect(composerResponses()).toEqual([["Q8", "discussion"]]);
  await expect
    .element(screen.getByRole("textbox", { name: "Note for Q8" }))
    .toHaveValue("Why the PC?");
});

it("offers Dismiss beside Snooze and beside a snoozed question's Reopen, inside a phone-width card", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  const snoozed: ThreadQuestion = {
    ...open,
    state: "deferred",
    snooze: { wake: { until: "reopened" }, since: "2026-11-24T12:00:00.000Z" },
  };
  for (const question of [open, snoozed]) {
    // router: false because the card never navigates.
    await using screen = await render(
      <div style={{ width: 320 }}>
        <ThreadQuestionCard question={question} threadRef={threadRef} />
      </div>,
      { router: false },
    );
    const dismiss = screen.getByRole("button", { name: "Dismiss Q8" });
    await expect.element(dismiss).toBeVisible();
    await expect.element(dismiss).toBeEnabled();
    const card = screen.getByRole("region", { name: /^Q8:/ }).element().getBoundingClientRect();
    const box = dismiss.element().getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(card.left);
    expect(box.right).toBeLessThanOrEqual(card.right);
  }
});

const drafted: ThreadQuestion = {
  ...answered,
  state: "open",
  closedAt: null,
  answer: { chosenOptionIds: ["mac"], notes: "", submittedAt: null, draftRevision: 1 },
  answeredBy: null,
};

function DraftedCard({
  question = drafted,
  onQueued = () => {},
}: {
  readonly question?: ThreadQuestion;
  readonly onQueued?: () => void;
}) {
  // Re-renders when the composer changes, as the timeline row does.
  useSyncExternalStore(useComposerDraftStore.subscribe, () =>
    useComposerDraftStore.getState().getComposerDraft(threadRef),
  );
  return <ThreadQuestionCard question={question} threadRef={threadRef} onQueued={onQueued} />;
}

const queuedAnswers = () =>
  (useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? []).map(
    (record) => [record.questionId, record.choice],
  );
const mod = () => (navigator.platform.includes("Mac") ? "Meta" : "Control");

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

it.each(["radio", "checkbox"] as const)(
  "answers with the shortcut while a picked %s has the keyboard",
  async (role) => {
    using _composer = emptyComposer();
    // router: false because the card never navigates.
    await using screen = await render(
      <DraftedCard question={{ ...drafted, multiSelect: role === "checkbox" }} />,
      { router: false },
    );
    const picked = screen.getByRole(role, { name: /Mac only/ });
    (picked.element() as HTMLElement).focus();

    await userEvent.keyboard("{Enter}");
    await expect.element(picked).toBeChecked();
    expect(queuedAnswers()).toEqual([]);

    await userEvent.keyboard(`{${mod()}>}{Enter}{/${mod()}}`);
    await vi.waitFor(() => expect(queuedAnswers()).toEqual([["Q8", "Mac only"]]));
    await expect.element(picked).toBeChecked();
  },
);

it("adds nothing for an answer shortcut that is still held down", async () => {
  using _composer = emptyComposer();
  // router: false because the card never navigates.
  await using screen = await render(<DraftedCard />, { router: false });
  const note = screen.getByRole("textbox", { name: "Note for Q8" });
  await userEvent.click(note);
  const mac = navigator.platform.includes("Mac");
  const held = new KeyboardEvent("keydown", {
    key: "Enter",
    ctrlKey: !mac,
    metaKey: mac,
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  expect(note.element().dispatchEvent(held)).toBe(false);
  // Typed after it, by when an answer that was added would have changed the card's button.
  await userEvent.keyboard("Sure");
  await expect.element(note).toHaveValue("Sure");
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

it("drops a quick second Ctrl+Enter, which would send what stands in the message box", async () => {
  using _composer = emptyComposer();
  await using screen = await render(
    <>
      <DraftedCard />
      <textarea aria-label="Message" />
    </>,
    // router: false because the card never navigates.
    { router: false },
  );
  const press = () => userEvent.keyboard(`{${mod()}>}{Enter}{/${mod()}}`);
  await userEvent.click(screen.getByRole("textbox", { name: "Note for Q8" }));
  await press();
  await vi.waitFor(() => expect(queuedAnswers()).toHaveLength(1));
  const box = screen.getByRole("textbox", { name: "Message" }).element() as HTMLElement;
  const arrived = vi.fn();
  box.addEventListener("keydown", (event) => event.key === "Enter" && arrived());
  box.focus();
  await press();
  expect(arrived).not.toHaveBeenCalled();
  // A plain Enter there is the user's own Send.
  await userEvent.keyboard("{Enter}");
  expect(arrived).toHaveBeenCalledTimes(1);
});

it("moves on to the message box when an answer is added, not when its pick changes there", async () => {
  using _composer = emptyComposer();
  const noted: ThreadQuestion = { ...drafted, answer: { ...drafted.answer!, notes: "Why" } };
  const onQueued = vi.fn();
  // router: false because the card never navigates.
  await using screen = await render(<DraftedCard question={noted} onQueued={onQueued} />, {
    router: false,
  });
  await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
  await vi.waitFor(() => expect(onQueued).toHaveBeenCalledTimes(1));

  // Without its pick, the note is a discussion, so the message box gets it anew.
  const added = useComposerDraftStore.getState().getComposerDraft(threadRef);
  await userEvent.click(screen.getByRole("radio", { name: /^Mac only/ }));
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)).not.toBe(added),
  );
  expect(onQueued).toHaveBeenCalledTimes(1);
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

it("copies the replaced question's note into the replacement's draft", async () => {
  const replaced: ThreadQuestion = {
    ...answered,
    id: "Q7",
    state: "replaced",
    replacedBy: "Q8",
    answer: { chosenOptionIds: ["mac"], notes: "Why the PC at all?", submittedAt: null },
    answeredBy: null,
  };
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={open} threadRef={threadRef} replaces={replaced} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: "Use note from Q7" }));
  // Through the card's own draft save, so the server stores it like a typed note.
  await vi.waitFor(() =>
    expect(writes.sent.at(-1)).toMatchObject({
      answers: { Q8: { chosenOptionIds: [], notes: "Why the PC at all?" } },
    }),
  );
});

it("keeps what was typed, on the card and once it closes, when the server refuses the draft", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(<ThreadQuestionCard question={open} threadRef={threadRef} />, {
    router: false,
  });
  const refreshesBefore = writes.refreshes;
  writes.refuseNext = "Q8 is withdrawn; reopen it to answer.";
  // The writer is module state, so the refused note must not stay unsaved for later tests.
  await using _saved = {
    [Symbol.asyncDispose]: async () => {
      await questionDraftWriter(scopedThreadKey(threadRef)).flush(
        "Q8",
        async () => ({ revision: 0 }) as ThreadWorkspace,
      );
    },
  };
  const note = screen.getByRole("textbox", { name: "Note for Q8" });
  await userEvent.type(note, "Still needed");
  await userEvent.tab();
  await vi.waitFor(() => expect(writes.refreshes).toBe(refreshesBefore + 1));
  await expect.element(note).toHaveValue("Still needed");
  // The refetch shows the agent replaced it meanwhile: the closed card still holds what was typed.
  await screen.rerender(
    <ThreadQuestionCard
      question={{
        ...open,
        state: "replaced",
        replacedBy: "Q9",
        closedAt: "2026-11-24T12:10:00.000Z",
      }}
      threadRef={threadRef}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Which machine/ }));
  await expect
    .element(screen.getByRole("paragraph"))
    .toHaveTextContent("Unsent note: Still needed");
});

it("types a note without rewriting its textarea, the option radios or another card", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  const other: ThreadQuestion = { ...open, id: "Q9", prompt: "Which branch should it use?" };
  const otherRenders = vi.fn();
  // router: false because the card never navigates.
  await using screen = await render(
    <>
      <ThreadQuestionCard question={open} threadRef={threadRef} />
      <Profiler id="Q9" onRender={otherRenders}>
        <ThreadQuestionCard question={other} threadRef={threadRef} />
      </Profiler>
    </>,
    { router: false },
  );
  const note = screen.getByRole("textbox", { name: "Note for Q8" });
  // The first character enables Answer, which is a real change; the rest change only the note.
  await userEvent.type(note, "M");
  otherRenders.mockClear();
  // React writes a controlled textarea's text as its child node, and a radio's name and type,
  // on each render; through the app's :has() rules either restyles the whole page.
  const rewrites: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const { target, type, attributeName } of records)
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)
        rewrites.push(
          `${target.tagName} ${target.getAttribute("aria-label")} ${type} ${attributeName}`,
        );
  });
  using _observer = { [Symbol.dispose]: () => observer.disconnect() };
  observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  // On a slow machine a save can begin while the test still types or looks. Its answer waits, as it
  // would replace the note with one that this file's server does not hold.
  let answerSaves = () => {};
  const looked = new Promise<void>((resolve) => {
    answerSaves = resolve;
  });
  writes.server = async () => {
    await looked;
    return { revision: 1, questions: [] };
  };
  await userEvent.type(note, "ac only, please");
  await expect.element(note).toHaveValue("Mac only, please");
  expect(rewrites).toEqual([]);
  expect(otherRenders).not.toHaveBeenCalled();
  writes.server = null;
  answerSaves();

  await userEvent.tab();
  await vi.waitFor(() =>
    expect(writes.sent.at(-1)).toMatchObject({
      answers: { Q8: { chosenOptionIds: [], notes: "Mac only, please" } },
    }),
  );
  // A card mounted again shows the saved draft.
  await screen.rerender(
    <ThreadQuestionCard
      key="again"
      question={{
        ...open,
        answer: { chosenOptionIds: [], notes: "Mac only, please", submittedAt: null },
      }}
      threadRef={threadRef}
    />,
  );
  await expect
    .element(screen.getByRole("textbox", { name: "Note for Q8" }))
    .toHaveValue("Mac only, please");
});

it("re-renders only the card whose question changed when the thread's questions come back", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  const other: ThreadQuestion = { ...open, id: "Q9", prompt: "Which branch should it use?" };
  // As a timeline row renders them: every question decoded afresh, each card's notes filtered anew.
  const cards = (questions: ReadonlyArray<ThreadQuestion>) => (
    <>
      {questions.map((question) => (
        <ThreadQuestionCard
          key={question.id}
          question={structuredClone(question)}
          threadRef={threadRef}
          sentNotes={[]}
        />
      ))}
    </>
  );
  // router: false because the card never navigates.
  await using screen = await render(cards([open, other]), { router: false });
  await expect.element(screen.getByRole("textbox", { name: "Note for Q9" })).toBeVisible();
  cardRenders.mockClear();

  // The workspace a note's save returns: Q8 holds the draft, Q9 is unchanged.
  await screen.rerender(
    cards([{ ...open, answer: { chosenOptionIds: [], notes: "Mac", submittedAt: null } }, other]),
  );
  await expect.element(screen.getByRole("textbox", { name: "Note for Q8" })).toHaveValue("Mac");
  expect(cardRenders).toHaveBeenCalledWith("Q8");
  expect(cardRenders).not.toHaveBeenCalledWith("Q9");
});

it("keeps a question the agent withdrew answerable, and says it was withdrawn", async () => {
  const withdrawn: ThreadQuestion = {
    ...answered,
    state: "withdrawn",
    closedAt: "2026-11-24T12:10:00.000Z",
    answer: null,
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={withdrawn} threadRef={threadRef} />,
    { router: false },
  );
  await expect
    .element(screen.getByText("The agent withdrew this. You can still answer it."))
    .toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Note for Q8" })).toBeEnabled();
  await expect.element(screen.getByRole("radio", { name: /Mac only/ })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Add to message" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Dismiss/ })).not.toBeInTheDocument();
});

it("turns Add to message off for a lone note longer than a discussion carries, and keeps it whole", async () => {
  const long = "x".repeat(16_001);
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: { chosenOptionIds: [], notes: long, submittedAt: null },
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(<ThreadQuestionCard question={open} threadRef={threadRef} />, {
    router: false,
  });
  await expect.element(screen.getByRole("button", { name: "Add to message" })).toBeDisabled();
  await expect.element(screen.getByRole("textbox", { name: "Note for Q8" })).toHaveValue(long);
});

it("lists the notes sent about a question, linking only to messages that went out", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  const sentNote = (messageId: string, note: string, delivery: "received" | "unsent") => ({
    questionId: "Q8",
    messageId: messageId as MessageId,
    note,
    sentAt: "2026-11-24T12:05:00.000Z",
    delivery,
  });
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard
      question={open}
      threadRef={threadRef}
      sentNotes={[
        sentNote("message-1", "Why the PC at all?", "received"),
        sentNote("message-2", "Cancelled before it went out.", "unsent"),
      ]}
    />,
    { router: false },
  );
  const sent = screen.getByRole("region", { name: "Notes sent about Q8" });
  await expect.element(sent.getByText("Why the PC at all?")).toBeVisible();
  await expect.element(sent.getByText("Received by the agent")).toBeVisible();
  await expect.element(sent.getByText("Cancelled before it went out.")).toBeVisible();
  await expect.element(sent.getByText("Not sent")).toBeVisible();
  expect(sent.getByRole("button", { name: "Show message" }).elements()).toHaveLength(1);
});

it("snoozes an open question at once with each Snooze menu entry and the agent note", async () => {
  const open: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
  };
  // router: false because the card never navigates.
  await using screen = await render(<ThreadQuestionCard question={open} threadRef={threadRef} />, {
    router: false,
  });
  const snoozes = () =>
    writes.sent.flatMap((input) =>
      (input as { state?: string }).state === "deferred"
        ? [(input as { snooze?: unknown }).snooze]
        : [],
    );
  const openMenu = () => userEvent.click(screen.getByRole("button", { name: "Snooze" }));
  const before = snoozes().length;

  await openMenu();
  await userEvent.type(
    page.getByRole("textbox", { name: "Tell the agent when to bring it back" }),
    "After the release",
  );
  await userEvent.click(page.getByRole("menuitem", { name: "Until I reopen it" }));
  await vi.waitFor(() =>
    expect(snoozes().slice(before)).toEqual([
      { wake: { until: "reopened" }, note: "After the release" },
    ]),
  );

  await openMenu();
  const turns = page.getByRole("spinbutton", { name: "Turns to snooze for" });
  await userEvent.clear(turns);
  await userEvent.type(turns, "3");
  await userEvent.click(page.getByRole("menuitem", { name: "For 3 turns" }));
  await openMenu();
  await userEvent.hover(page.getByRole("menuitem", { name: "For a time" }));
  await userEvent.click(page.getByRole("menuitem", { name: "4 hours" }));
  await openMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Until the agent needs it" }));
  await vi.waitFor(() => expect(snoozes().length).toBe(before + 4));

  const [, byTurns, byTime, needed] = snoozes().slice(before) as Array<{
    wake: { until: string; turns?: number; at?: string };
    note?: string;
  }>;
  expect(byTurns).toEqual({ wake: { until: "turns", turns: 3 }, note: "After the release" });
  expect(byTime).toEqual({
    wake: { until: "time", at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
    note: "After the release",
  });
  expect(needed).toEqual({ wake: { until: "needed" }, note: "After the release" });
});

it("says how a snoozed question comes back, beside Reopen, with the user's note", async () => {
  const snoozed: ThreadQuestion = {
    ...answered,
    state: "deferred",
    closedAt: null,
    answer: null,
    answeredBy: null,
    snooze: {
      wake: { until: "turns", turns: 5 },
      note: "Ask again once the release is out",
      since: "2026-11-24T12:00:00.000Z",
    },
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={snoozed} threadRef={threadRef} />,
    { router: false },
  );
  await expect.element(screen.getByText("Snoozed for 5 turns")).toBeVisible();
  await expect.element(screen.getByText("Ask again once the release is out")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Reopen" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Snooze" })).not.toBeInTheDocument();
});

const SHIP = GroupId.make("00000000-0000-4000-8000-000000000001");
const LAUNCH = GroupId.make("00000000-0000-4000-8000-000000000002");
const DELETED = GroupId.make("00000000-0000-4000-8000-000000000003");

const goal = (id: GroupId, name: string, kind: Group["kind"], parentId: GroupId | null = null) =>
  ({ id, name, kind, parentId, order: 0, status: "active" }) as unknown as Group;

const withGoals = (run: () => Promise<void>) => async () => {
  appAtomRegistry.set(
    groupState.atom!,
    new Map([
      [
        threadRef.environmentId,
        {
          sequence: 1,
          groups: [goal(SHIP, "Ship", "initiative"), goal(LAUNCH, "Launch", "goal", SHIP)],
          memberships: [],
        } satisfies GroupProjection,
      ],
    ]),
  );
  try {
    await run();
  } finally {
    appAtomRegistry.set(groupState.atom!, new Map());
    appAtomRegistry.set(updateAccess.atom!, true);
  }
};

// The goals and access these cards read live in the app's registry, as in the app.
const inApp = (question: ThreadQuestion) => (
  <AppAtomRegistryProvider>
    <ThreadQuestionCard question={question} threadRef={threadRef} />
  </AppAtomRegistryProvider>
);
// router: false because the card never navigates.
const renderCard = (question: ThreadQuestion) => render(inApp(question), { router: false });

// A partial draft the server already holds, as a card shows one after its note saved.
const partlyDrafted: ThreadQuestion = {
  ...openQuestion,
  answer: { chosenOptionIds: ["pc"], notes: "Half a thought", submittedAt: null },
};
const draftWrites = () =>
  writes.sent.filter((input) => Object.hasOwn(input as object, "answers")).length;

it(
  "tags a question with a goal from its card, sending only the tag and keeping the draft and focus",
  withGoals(async () => {
    await using screen = await renderCard(partlyDrafted);
    const note = screen.getByRole("textbox", { name: "Note for Q8" });
    await expect.element(note).toHaveValue("Half a thought");
    const before = writes.sent.length;
    const draftsBefore = draftWrites();
    const trigger = screen.getByRole("button", { name: "Goal for Q8: none" });
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("menuitemradio", { name: "Goal Ship / Launch" }));

    await vi.waitFor(() =>
      expect(writes.sent.slice(before)).toEqual([
        { threadId: threadRef.threadId, id: "Q8", targetGroupId: LAUNCH },
      ]),
    );
    expect(draftWrites()).toBe(draftsBefore);
    await expect.element(note).toHaveValue("Half a thought");
    await expect.element(screen.getByRole("radio", { name: /^Mac now/ })).toBeChecked();
    await expect.element(trigger).toHaveFocus();
    // The label follows the server's question, not the click.
    await expect.element(trigger).toHaveAccessibleName("Goal for Q8: none");
  }),
);

it(
  "shows a question's goal with its initiative, and clears it with No goal",
  withGoals(async () => {
    await using screen = await renderCard({ ...openQuestion, targetGroupId: LAUNCH });
    const trigger = screen.getByRole("button", { name: "Goal for Q8: Launch" });
    await expect.element(trigger).toHaveTextContent("Launch");
    await userEvent.click(trigger);
    await expect
      .element(page.getByRole("menuitemradio", { name: "Goal Ship / Launch" }))
      .toBeChecked();
    const before = writes.sent.length;
    await userEvent.click(page.getByRole("menuitemradio", { name: "No goal" }));
    await vi.waitFor(() =>
      expect(writes.sent.slice(before)).toEqual([
        { threadId: threadRef.threadId, id: "Q8", targetGroupId: null },
      ]),
    );
  }),
);

it(
  "says a tag is unavailable when its goal is gone or hidden, and offers the live ones instead",
  withGoals(async () => {
    await using screen = await renderCard({ ...openQuestion, targetGroupId: DELETED });
    await userEvent.click(screen.getByRole("button", { name: "Goal for Q8: Goal unavailable" }));
    await expect
      .element(page.getByRole("menuitemradio", { name: "Unavailable goal" }))
      .toBeDisabled();
    const before = writes.sent.length;
    await userEvent.click(page.getByRole("menuitemradio", { name: "Arc Ship" }));
    await vi.waitFor(() =>
      expect(writes.sent.slice(before)).toEqual([
        { threadId: threadRef.threadId, id: "Q8", targetGroupId: SHIP },
      ]),
    );
  }),
);

it(
  "says a refused retag and keeps the tag, the draft and the control usable",
  withGoals(async () => {
    await using screen = await renderCard(partlyDrafted);
    const trigger = screen.getByRole("button", { name: "Goal for Q8: none" });
    const toast = vi.spyOn(toastManager, "add");
    using _restore = { [Symbol.dispose]: () => toast.mockRestore() };
    const refreshesBefore = writes.refreshes;
    await userEvent.click(trigger);
    writes.refuseNext = `${LAUNCH} is not an open arc or goal in this environment.`;
    await userEvent.click(page.getByRole("menuitemradio", { name: "Goal Ship / Launch" }));
    await vi.waitFor(() => expect(writes.refuseNext).toBeNull());
    // The refusal is said, and the card refetches what the server holds.
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", title: "Q8's goal did not change" }),
      ),
    );
    await vi.waitFor(() => expect(writes.refreshes).toBe(refreshesBefore + 1));
    await expect.element(trigger).toBeEnabled();
    await expect.element(trigger).toHaveAccessibleName("Goal for Q8: none");
    await expect
      .element(screen.getByRole("textbox", { name: "Note for Q8" }))
      .toHaveValue("Half a thought");
  }),
);

it(
  "shows the current finished parent only once above its open child",
  withGoals(async () => {
    const child = GroupId.make("00000000-0000-4000-8000-000000000004");
    appAtomRegistry.set(
      groupState.atom!,
      new Map([
        [
          threadRef.environmentId,
          {
            sequence: 2,
            groups: [
              goal(SHIP, "Ship", "initiative"),
              { ...goal(LAUNCH, "Launch", "goal", SHIP), status: "done" },
              goal(child, "Check", "goal", LAUNCH),
            ],
            memberships: [],
          } satisfies GroupProjection,
        ],
      ]),
    );
    await using screen = await renderCard({ ...openQuestion, targetGroupId: LAUNCH });
    await userEvent.click(screen.getByRole("button", { name: "Goal for Q8: Launch" }));
    const parent = page.getByRole("menuitemradio", { name: /Ship \/ Launch \(/ });
    await expect
      .element(page.getByRole("menuitemradio", { name: /Launch \/ Check/ }))
      .toBeVisible();
    expect(parent.elements()).toHaveLength(1);
    await expect.element(parent).toBeChecked();
    await expect.element(parent).toBeDisabled();
    await userEvent.keyboard("{Escape}");
  }),
);

it(
  "shows a task's tag but turns its control off when the user may not update questions",
  withGoals(async () => {
    appAtomRegistry.set(updateAccess.atom!, false);
    await using screen = await renderCard({ ...openQuestion, kind: "task", targetGroupId: SHIP });
    const tag = screen.getByRole("button", { name: "Goal for Q8: Ship" });
    await expect.element(tag).toBeDisabled();
    await expect.element(tag).toHaveAttribute("aria-description", "Q8 is tagged with arc Ship.");
    await userEvent.hover(tag.element().parentElement!);
    await expect
      .element(page.getByText("Q8 is tagged with arc Ship.", { exact: true }))
      .toBeVisible();
  }),
);

it("leaves the tag control off a card when the environment has no initiatives or goals", async () => {
  await using screen = await renderCard(openQuestion);
  await expect.element(screen.getByRole("textbox", { name: "Note for Q8" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Goal for Q8/ }))
    .not.toBeInTheDocument();
});

it(
  "shows an answered question's goal read-only, and no tag control on an untagged one",
  withGoals(async () => {
    await using screen = await renderCard({ ...answered, targetGroupId: LAUNCH });
    await expect
      .element(screen.getByRole("button", { name: "Goal for Q8: Launch" }))
      .toBeDisabled();
    await screen.rerender(inApp(answered));
    await expect
      .element(screen.getByRole("button", { name: /^Goal for Q8/ }))
      .not.toBeInTheDocument();
  }),
);

describe("a double click on an option's text", () => {
  const spoken: ThreadQuestion = {
    ...answered,
    state: "open",
    closedAt: null,
    answeredBy: null,
    options: [
      { id: "mac", label: "Mac only", description: "Works today" },
      { id: "pc", label: "Both", description: "Needs a look at the PC" },
    ],
    answer: null,
  };
  const draft = (chosenOptionIds: string[], notes = "") => ({
    chosenOptionIds,
    notes,
    submittedAt: null,
    draftRevision: 1,
  });
  // A card over a server that holds the question and takes its time to answer a save.
  const served = {
    question: spoken,
    listeners: new Set<() => void>(),
    show(question: ThreadQuestion) {
      served.question = question;
      for (const listener of served.listeners) listener();
    },
  };
  function ServedCard() {
    const question = useSyncExternalStore(
      (listener) => {
        served.listeners.add(listener);
        return () => served.listeners.delete(listener);
      },
      () => served.question,
    );
    return <ComposerCard question={question} />;
  }
  const serve = (initial: ThreadQuestion, delayed: boolean) => {
    let held = initial;
    served.question = initial;
    let revision = 1;
    const waiting: Array<() => void> = [];
    writes.server = async (input: {
      answers: Record<string, { chosenOptionIds: string[]; notes: string }>;
    }) => {
      const answer = input.answers[initial.id]!;
      if (delayed) await new Promise<void>((resolve) => waiting.push(resolve));
      revision += 1;
      held = {
        ...held,
        answer: { ...draft([...answer.chosenOptionIds], answer.notes), draftRevision: revision },
      };
      served.show(held);
      return { revision, questions: [held] };
    };
    return {
      question: () => held,
      /** Answers every save, one after the other. */
      settle: async () => {
        for (let quiet = 0; quiet < 5; quiet += 1) {
          if (waiting.length > 0) quiet = 0;
          waiting.shift()?.();
          await act(async () => {});
        }
      },
      [Symbol.dispose]: () => {
        writes.server = null;
      },
    };
  };
  const other = { ...spoken, id: "Q9", prompt: "Another one?" };

  const cases = [
    { name: "nothing picked", question: spoken },
    { name: "another option picked", question: { ...spoken, answer: draft(["pc"]) } },
    { name: "this option picked", question: { ...spoken, answer: draft(["mac"], "Why?") } },
    {
      name: "several picked",
      question: { ...spoken, multiSelect: true, answer: draft(["pc", "mac"]) },
    },
    {
      name: "one of several picked",
      question: { ...spoken, multiSelect: true, answer: draft(["pc"], "And?") },
    },
    { name: "a note being discussed", question: { ...spoken, answer: draft([], "Why the PC?") } },
  ];
  it.each(
    cases.flatMap((entry) =>
      [false, true].flatMap((delayed) =>
        [false, true].map((added) => ({ ...entry, delayed, added })),
      ),
    ),
  )(
    "restores the choice and the message: $name (slow server: $delayed, in the message: $added)",
    async ({ question, delayed, added }) => {
      using _composer = emptyComposer();
      questionDraftWriter(scopedThreadKey(threadRef));
      using server = serve(question, delayed);
      if (added && question.answer !== null) {
        const store = useComposerDraftStore.getState();
        const otherAnswer = threadQuestionAnswerRecord(threadRef.threadId, {
          ...other,
          answer: draft(["mac"]),
        })!;
        store.setArtifactAnswers(threadRef, [otherAnswer]);
      }
      // router: false because the card never navigates.
      await using screen = await render(<ServedCard />, { router: false });
      if (added && question.answer !== null) {
        await userEvent.click(screen.getByRole("button", { name: "Add to message" }));
        await server.settle();
        await expect.element(screen.getByText("In message")).toBeVisible();
      }
      const message = () => {
        const held = useComposerDraftStore.getState().getComposerDraft(threadRef);
        return { answers: held?.artifactAnswers ?? [], discussions: held?.waitingItems ?? [] };
      };
      const picks = () =>
        [...screen.container.querySelectorAll("[role=radio], [role=checkbox]")].map((control) =>
          control.getAttribute("aria-checked"),
        );
      const before = { message: message(), picks: picks() };
      const sent = writes.sent.length;

      await userEvent.dblClick(screen.getByText("Works today"), {
        position: { x: 8, y: 8 },
      });
      expect(window.getSelection()?.toString().trim()).not.toBe("");
      await server.settle();
      await vi.waitFor(() => expect({ message: message(), picks: picks() }).toEqual(before));
      expect(server.question().answer?.chosenOptionIds ?? []).toEqual(
        question.answer?.chosenOptionIds ?? [],
      );
      expect(server.question().answer?.notes ?? "").toBe(question.answer?.notes ?? "");
      // Only drafts were saved: nothing was sent, answered or closed.
      for (const input of writes.sent.slice(sent)) expect(input).not.toHaveProperty("state");
    },
  );
});
