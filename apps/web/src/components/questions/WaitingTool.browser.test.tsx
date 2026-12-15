import {
  type EnvironmentId,
  type ProjectId,
  type ThreadQuestion,
  type ThreadWorkspace,
  type ThreadId,
} from "@weave/contracts";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";

import { RegistryContext } from "@effect/atom-react";

import { act, fakeTimers, render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  ALL_THREADS_SCOPE,
  setPanelThreadScope,
  usePanelThreadScopes,
} from "../../panelThreadScope";
import { useComposerDraftStore } from "../../composerDraftStore";
import { toastManager } from "../ui/toast";
import { questionDraftWriter } from "./questionDraftWriter";
import { WaitingTool } from "./WaitingTool";
import { turnAgeKey } from "../../state/userTurnAges.logic";
import { focusWaitingThread, useWaitingToolStore } from "./waitingToolState";
import type { WaitingToolLists, WaitingToolRow } from "./waitingTool.logic";

const rowRender = vi.hoisted(() => vi.fn());
const commands = vi.hoisted(() => vi.fn());
const permission = vi.hoisted(() => ({ allowed: true }));
// While set, every draft save is refused, as a server that cannot store one does.
const refusal = vi.hoisted(() => ({ drafts: false }));
// Sets which environments have waiting cards on, in the app registry; `known` is false while
// any environment's settings are still loading.
const cards = vi.hoisted(() => ({
  set: (_ids: ReadonlyArray<EnvironmentId>, _known = true) => {},
}));

// Snoozes threads, by thread id, in the lists the app registry holds; empty wakes every thread.
const snoozes = vi.hoisted(() => ({ set: (_until: Readonly<Record<string, string>>) => {} }));

const { ENV, here, elsewhere, designing } = vi.hoisted(() => {
  const ENV = "env-1" as EnvironmentId;
  return {
    ENV,
    here: { environmentId: ENV, threadId: "thread-a" as ThreadId },
    elsewhere: { environmentId: ENV, threadId: "thread-b" as ThreadId },
    designing: { environmentId: ENV, threadId: "thread-c" as ThreadId },
  };
});

const question = (id: string, prompt: string): ThreadQuestion => ({
  id,
  prompt,
  options: [
    { id: "yes", label: "Yes", description: "" },
    { id: "no", label: "No", description: "" },
  ],
  recommendedOptionIds: ["yes"],
  multiSelect: false,
  state: "open",
  createdAt: "2026-12-09T10:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
});

const workspaces = vi.hoisted(() => new Map<string, unknown>());
// Turn ages as the server would answer them, by `turnAgeKey`; empty unless a test sets some.
const turnAges = vi.hoisted(() => ({
  ages: new Map<string, number>(),
  requests: [] as Array<ReadonlyArray<{ readonly at: string | null | undefined }>>,
}));
vi.mock(import("../../state/userTurnAges"), () => ({
  useUserTurnAges: (requests) => {
    turnAges.requests.push(requests);
    return turnAges.ages;
  },
}));

vi.mock(import("../waiting/waitingKindIcon"), async (original) => {
  const actual = await original();
  const Counted = (props: object) => {
    rowRender();
    return <actual.WAITING_KIND_ICON.question {...props} />;
  };
  return {
    ...actual,
    WAITING_KIND_ICON: { ...actual.WAITING_KIND_ICON, question: Counted as never },
  };
});
// A draft save answers with the thread's workspace holding the draft, as the server does.
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() =>
    async ({
      input,
    }: {
      input: {
        threadId: string;
        answers?: Record<string, { chosenOptionIds: string[]; notes: string }>;
      };
    }) => {
      commands(input);
      if (refusal.drafts) {
        const { fail } = await import("effect/Cause");
        return { _tag: "Failure", cause: fail(new Error("Disk full.")) };
      }
      const workspace = workspaces.get(input.threadId) as ThreadWorkspace;
      const value = {
        ...workspace,
        questions: workspace.questions.map((entry) => {
          const draft = input.answers?.[entry.id];
          return draft ? { ...entry, answer: { ...draft, submittedAt: null } } : entry;
        }),
      };
      workspaces.set(input.threadId, value);
      return { _tag: "Success", value };
    }) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQueryRefresh: () => ({ refresh: () => {}, isPending: () => false }),
}));
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { appAtomRegistry } = await import("../../rpc/atomRegistry");
  const actual = await original();
  const enabled = Atom.make<ReadonlyArray<EnvironmentId>>([ENV]).pipe(Atom.keepAlive);
  const knownOff = Atom.make(false).pipe(Atom.keepAlive);
  cards.set = (ids, known = true) => {
    appAtomRegistry.set(enabled, ids);
    appAtomRegistry.set(knownOff, known && ids.length === 0);
  };
  return {
    ...actual,
    waitingCardsEnvironmentIdsAtom: enabled,
    waitingCardsKnownOffAtom: knownOff,
    threadQuestionDraft: {
      ...actual.threadQuestionDraft,
      permissionAtom: () => Atom.make(permission.allowed),
    } as never,
    useThreadQuestionsWorkspace: (ref: { threadId: string } | null) => ({
      workspace: (ref && workspaces.get(ref.threadId)) as ThreadWorkspace,
      sentNotes: [],
      refresh: () => {},
      error: null,
    }),
  };
});
vi.mock(import("../../state/entities"), async (original) => {
  const actual = await original();
  // Only the other thread is loaded here, so only it has a symbol to show.
  const useQuietThreadShell: typeof actual.useQuietThreadShell = (ref) =>
    ref?.threadId === elsewhere.threadId
      ? ({ id: elsewhere.threadId, glyphSeed: 7 } as never)
      : actual.useQuietThreadShell(ref);
  return { ...actual, useQuietThreadShell };
});

// Decisions' own behavior has its tests; here it only says which thread it was given.
vi.mock(import("../decisions/DecisionsView"), () => ({
  DecisionsView: ({ threadRef }: { threadRef: { threadId: string } }) => (
    <p>Decisions of {threadRef.threadId}</p>
  ),
}));

vi.mock(import("./waitingToolState"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const row = (thread: typeof here, ref: string, title: string): WaitingToolRow => ({
    key: `${thread.environmentId}:${thread.threadId}:questions:${ref}`,
    tab: "questions",
    thread,
    threadKey: `${thread.environmentId}:${thread.threadId}`,
    threadTitle:
      thread === here ? "Retry toast" : thread === designing ? "Settings page" : "Webhook backoff",
    projectId: "project-1" as ProjectId,
    ref,
    itemKey: ref,
    title,
    since: null,
    blocksThread: false,
    snoozedUntil: null,
  });
  const lists: WaitingToolLists = {
    questions: [
      { ...row(designing, "G1", "Settings page layout"), itemKey: "Q6", group: "G1" },
      { ...row(here, "Q1", "Keep the retry cap?"), since: "2026-12-09T10:00:00.000Z" },
      { ...row(here, "Q2", "Toast on every retry?"), since: "2026-12-09T11:00:00.000Z" },
      row(elsewhere, "Q3", "Back off exponentially?"),
      row(elsewhere, "Q4", "Cap the delay?"),
    ],
    deferred: [row(here, "Q5", "Log each retry?")],
    answers: [],
    tasks: [],
    decisions: [
      {
        threadKey: `${elsewhere.environmentId}:${elsewhere.threadId}`,
        thread: elsewhere,
        threadTitle: "Webhook backoff",
        projectId: "project-1" as ProjectId,
        decisions: 2,
        proposals: 1,
        snoozedUntil: null,
      },
    ],
  };
  const { appAtomRegistry } = await import("../../rpc/atomRegistry");
  const listsAtom = Atom.make(lists).pipe(Atom.keepAlive);
  snoozes.set = (until) => {
    const snooze = <Row extends { readonly thread: { readonly threadId: string } }>(
      rows: ReadonlyArray<Row>,
    ) => rows.map((entry) => ({ ...entry, snoozedUntil: until[entry.thread.threadId] ?? null }));
    appAtomRegistry.set(listsAtom, {
      questions: snooze(lists.questions),
      deferred: snooze(lists.deferred),
      answers: snooze(lists.answers),
      tasks: snooze(lists.tasks),
      decisions: snooze(lists.decisions),
    });
  };
  return { ...actual, waitingToolListsAtom: listsAtom };
});

function setup() {
  rowRender.mockClear();
  commands.mockClear();
  permission.allowed = true;
  refusal.drafts = false;
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  cards.set([ENV]);
  snoozes.set({});
  const workspace = (threadId: string, questions: ThreadQuestion[]) => ({
    threadId,
    revision: 1,
    items: [],
    artifacts: [],
    questions,
    summaryNotes: "",
    childPreamble: "",
    updatedAt: null,
  });
  workspaces.set(
    "thread-a",
    workspace("thread-a", [
      question("Q1", "Keep the retry cap?"),
      question("Q2", "Toast on every retry?"),
    ]),
  );
  workspaces.set(
    "thread-b",
    workspace("thread-b", [
      {
        ...question("Q3", "Back off exponentially?"),
        answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
      },
      question("Q4", "Cap the delay?"),
    ]),
  );
  const choice = (id: string, prompt: string): ThreadQuestion => ({
    ...question(id, prompt),
    answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
    design: { groupId: "G1", options: [] },
  });
  workspaces.set("thread-c", {
    ...workspace("thread-c", [
      choice("Q6", "How should the sections sit?"),
      choice("Q7", "Where does search go?"),
    ]),
    designGroups: [
      {
        id: "G1",
        title: "Settings page layout",
        summary: "",
        createdAt: "2026-12-09T10:00:00.000Z",
      },
    ],
  });
}

it("keeps a keystroke in an open card's note from re-rendering the other rows", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  const note = screen.getByRole("textbox");
  await expect.element(note).toBeVisible();
  const before = rowRender.mock.calls.length;
  await userEvent.type(note, "Only after three tries");
  await expect.element(note).toHaveValue("Only after three tries");
  expect(rowRender).toHaveBeenCalledTimes(before);
  // The note saves after a delay on a module-level writer, so it must land before the next test.
  await vi.waitFor(() => expect(commands).toHaveBeenCalled());
});

it("shows an open row's age once, in its question card's header", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  const card = screen.getByRole("region", { name: /^Q1:/ });
  await expect.element(card).toBeVisible();
  const ages = document.querySelectorAll(
    '[data-waiting-detail] time[datetime="2026-12-09T10:00:00.000Z"]',
  );
  expect(ages).toHaveLength(1);
  expect(card.element().contains(ages[0] ?? null)).toBe(true);
});

it("shows each row's turn age in wide and narrow tools", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  turnAges.ages = new Map([
    [turnAgeKey(here, "2026-12-09T10:00:00.000Z"), 0],
    [turnAgeKey(here, "2026-12-09T11:00:00.000Z"), 3],
  ]);
  const Host = ({ width }: { width: number }) => (
    <div style={{ width, height: 600 }}>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </div>
  );
  await using screen = await render(<Host width={480} />, { router: "/env-1/thread-a" });
  const first = screen.getByRole("button", {
    name: /^Q1 Keep the retry cap\?, in Retry toast, this turn/,
  });
  await expect.element(first).toBeVisible();
  await expect.element(first.getByText("· This turn")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Q2 / }).getByText("· 3 turns ago"))
    .toBeVisible();
  // Q3 has no time, so nothing says how many turns ago it was.
  expect(
    screen
      .getByRole("button", { name: /^Q3 Back off/ })
      .element()
      .querySelector("[data-turn-age]"),
  ).toBeNull();
  // Every listed row's time goes in one read.
  expect(turnAges.requests.at(-1)?.map((request) => request.at)).toContain(
    "2026-12-09T11:00:00.000Z",
  );

  await screen.rerender(<Host width={320} />);
  await expect.element(first.getByText("This turn", { exact: true })).toBeVisible();
  turnAges.ages = new Map();
});

it("answers another thread's question into that thread's composer and opens it there", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q3 Back off exponentially/ }).click();
  await screen.getByRole("button", { name: "Add to message", exact: true }).click();
  await vi.waitFor(() =>
    expect(
      useComposerDraftStore
        .getState()
        .getComposerDraft(elsewhere)
        ?.artifactAnswers?.some((record) => "questionId" in record && record.questionId === "Q3"),
    ).toBe(true),
  );
  expect(useComposerDraftStore.getState().getComposerDraft(here)?.artifactAnswers ?? []).toEqual(
    [],
  );
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("keeps another thread's open row and tab when it opens that thread", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q4 Cap the delay/ }).click();
  await screen.getByRole("button", { name: "Open in thread" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
  await expect
    .element(screen.getByRole("button", { name: /^Q4 Cap the delay/ }))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(screen.getByRole("button", { name: /^Q3 Back off/ }))
    .toHaveAttribute("aria-expanded", "false");
});

it("ignores the choose and defer keys where answering is not allowed", async () => {
  setup();
  permission.allowed = false;
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await expect.element(screen.getByRole("textbox")).toBeVisible();
  await userEvent.keyboard("1n");
  expect(commands).not.toHaveBeenCalled();
});

it("opens the chosen thread when Refresh questions writes to its composer", async () => {
  setup();
  setPanelThreadScope("questions", { kind: "thread", thread: elsewhere });
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Refresh questions" }).click();
  expect(useComposerDraftStore.getState().getComposerDraft(elsewhere)?.prompt).toBeTruthy();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("opens the chosen thread when Answer queues its drafted answers", async () => {
  setup();
  setPanelThreadScope("questions", { kind: "thread", thread: elsewhere });
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Answer 1" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("reports only the failure when Answer cannot save a drafted answer", async () => {
  setup();
  setPanelThreadScope("questions", { kind: "thread", thread: elsewhere });
  const writer = questionDraftWriter("env-1:thread-b");
  const saved = { chosenOptionIds: ["yes"], notes: "" };
  await writer.edit("Q3", saved, { notes: "Up to a minute" }, async () => null);
  // Answer sends the refused edit again; the server still refuses it.
  refusal.drafts = true;
  // The writer is module state, so a failed assertion must not leave Q3 failed for later tests.
  await using _saved = {
    [Symbol.asyncDispose]: async () => {
      refusal.drafts = false;
      await writer.edit("Q3", saved, {}, async () => workspaces.get("thread-b") as ThreadWorkspace);
    },
  };
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Answer 1" }).click();
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "An answer did not save" }),
    ),
  );
  expect(toast).toHaveBeenCalledTimes(1);
  expect(screen.router?.state.location.pathname).toBe("/env-1/thread-a");
  expect(
    useComposerDraftStore.getState().getComposerDraft(elsewhere)?.artifactAnswers ?? [],
  ).toEqual([]);
});

it("steps past the folded Set aside rows with J", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q4 Cap the delay/ }).click();
  await userEvent.keyboard("j");
  await expect
    .element(screen.getByRole("button", { name: /^Q4 Cap the delay/ }))
    .toHaveAttribute("aria-expanded", "true");
  expect(useWaitingToolStore.getState().openKey).toBe("env-1:thread-b:questions:Q4");
});

it("switches between tagged choices in the same open design group", async () => {
  setup();
  const focusChoice = (questionId: string) =>
    focusWaitingThread(designing, here, {
      tab: "questions",
      key: "env-1:thread-c:questions:G1",
      questionId,
    });
  focusChoice("Q6");
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const choice = (number: number) =>
    screen.getByRole("button", { name: new RegExp(`^Choice ${number}:`) });
  await expect.element(choice(1)).toHaveAttribute("aria-current", "step");
  await act(() => focusChoice("Q7"));
  await expect.element(choice(2)).toHaveAttribute("aria-current", "step");
  await choice(1).click();
  await expect.element(choice(1)).toHaveAttribute("aria-current", "step");
  await act(() => focusChoice("Q7"));
  await expect.element(choice(2)).toHaveAttribute("aria-current", "step");
  const note = screen.getByRole("textbox");
  await userEvent.type(note, "Keep this draft");
  await screen.getByRole("button", { name: "All choices" }).click();
  await act(() => focusChoice("Q7"));
  await expect.element(screen.getByRole("textbox")).toHaveValue("Keep this draft");
  await vi.waitFor(() => expect(commands).toHaveBeenCalled());
  await screen.getByRole("button", { name: /^G1 Settings page layout/ }).click();
  expect(useWaitingToolStore.getState().openChoice).toBeNull();
});

it("says once where Answer all put another thread's design answers", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^G1 Settings page layout/ }).click();
  await screen.getByRole("button", { name: "Answer G1" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-c"));
  expect(toast.mock.calls).toEqual([
    [
      expect.objectContaining({
        type: "success",
        title: "2 responses in Settings page's composer",
      }),
    ],
  ]);
});

const quiet = { environmentId: ENV, threadId: "thread-d" as ThreadId };
const tool = (thread: typeof here, onClose = () => {}) => (
  <WaitingTool threadRef={thread} active={false} onClose={onClose} />
);
const expanded = () => document.querySelectorAll('[data-waiting-row][aria-expanded="true"]');

it("opens on the attached thread and widens to every thread from its filter", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const filter = screen.getByRole("button", { name: "Show threads: This thread" });
  await expect.element(filter).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  await filter.click();
  await page.getByRole("menuitemradio", { name: "All threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("leads each thread in its filter and rows with the thread's symbol when it is loaded", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const glyph = resolveThreadGlyph(elsewhere.threadId, 7);
  const symbol = `svg[aria-label="${glyph.colorName} ${glyph.name}"]`;
  await screen.getByRole("button", { name: "Show threads: This thread" }).click();
  const picked = page.getByRole("menuitemradio", { name: "Webhook backoff" });
  await expect.element(picked).toBeVisible();
  expect(picked.element().querySelector(symbol)).not.toBeNull();
  expect(
    page
      .getByRole("menuitemradio", { name: "Settings page" })
      .element()
      .querySelector("svg[aria-label]"),
  ).toBeNull();
  await picked.click();
  const row = screen.getByRole("button", { name: /^Q3 Back off/ });
  await expect.element(row).toBeVisible();
  expect(row.element().querySelector(symbol)).not.toBeNull();
  expect(
    screen
      .getByRole("button", { name: /^Show threads:/ })
      .element()
      .querySelector(symbol),
  ).not.toBeNull();
});

it("follows the attached thread, and keeps a picked thread or All threads", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  await screen.rerender(tool(elsewhere));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  expect(document.body.textContent).not.toContain("Keep the retry cap");
  setPanelThreadScope("questions", { kind: "thread", thread: here });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await screen.rerender(tool(here));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
});

it("keeps the thread an opener named through a StrictMode mount", async () => {
  setup();
  focusWaitingThread(elsewhere, here);
  const onClose = vi.fn();
  await using screen = await render(<StrictMode>{tool(here, onClose)}</StrictMode>, {
    router: "/env-1/thread-a",
  });
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  expect(document.body.textContent).not.toContain("Keep the retry cap");
  await screen.getByRole("button", { name: /^Collaboration tabs: / }).click();
  await page.getByRole("menuitemradio", { name: /^Answers/ }).click();
  screen.container.querySelector<HTMLElement>('[aria-label="Collaboration"]')!.focus();
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("keeps All threads when the tool moves from the side area to a tile", async () => {
  setup();
  const side = await render(tool(here), { router: "/env-1/thread-a" });
  await side.getByRole("button", { name: "Show threads: This thread" }).click();
  await page.getByRole("menuitemradio", { name: "All threads" }).click();
  await side.unmount();
  side.container.remove();
  await using tile = await render(tool(here), { router: "/env-1/thread-a" });
  await expect
    .element(tile.getByRole("button", { name: "Show threads: All threads" }))
    .toBeVisible();
  await expect.element(tile.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("leaves the other copy's scope when one of two copies closes", async () => {
  setup();
  const first = await render(tool(here), { router: "/env-1/thread-a" });
  await using second = await render(tool(here), { router: "/env-1/thread-a" });
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await first.unmount();
  first.container.remove();
  // The first container is gone, so the second is found from the page.
  expect(second.container.isConnected).toBe(true);
  await expect
    .element(page.getByRole("button", { name: "Show threads: All threads" }))
    .toBeVisible();
});

it("closes on Escape once a thread switch hides the open row", async () => {
  setup();
  const onClose = vi.fn();
  await using screen = await render(tool(here, onClose), { router: "/env-1/thread-a" });
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await screen.rerender(tool(elsewhere, onClose));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  screen.container.querySelector<HTMLElement>('[aria-label="Collaboration"]')?.focus();
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("expands no row when Show all threads widens an empty thread's list", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await screen.rerender(tool(quiet));
  await screen.getByRole("button", { name: "Show all threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  expect(expanded()).toHaveLength(0);
});

it("shows This thread with a way to every thread when nothing waits in it", async () => {
  setup();
  await using screen = await render(tool(quiet), { router: "/env-1/thread-d" });
  await expect
    .element(screen.getByRole("button", { name: "Show threads: This thread" }))
    .toBeVisible();
  await expect.element(screen.getByText("No questions are waiting on you")).toBeVisible();
  await screen.getByRole("button", { name: "Show all threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("lists every thread's decisions awaiting you and acts on the one it opens", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  act(() => useWaitingToolStore.setState({ tab: "decisions" }));
  // This thread has nothing awaiting, but its decisions show so they can be read and edited.
  await expect.element(screen.getByText("Decisions of thread-a")).toBeVisible();
  await screen.getByRole("button", { name: "Show threads: This thread" }).click();
  await page.getByRole("menuitemradio", { name: "All threads" }).click();
  expect(document.body.textContent).not.toContain("Decisions of");
  await screen
    .getByRole("button", {
      name: "Webhook backoff: 2 decisions to confirm, 1 record proposal to review",
    })
    .click();
  await expect.element(screen.getByText("Decisions of thread-b")).toBeVisible();
  expect(usePanelThreadScopes.getState().questions).toEqual({ kind: "thread", thread: elsewhere });
});

it("counts each thread's decisions and proposals once on the Decisions tab", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  await screen.getByRole("button", { name: /^Collaboration tabs: / }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Decisions 3" })).toBeVisible();
});

it("shows only Decisions while no environment has waiting cards on", async () => {
  setup();
  cards.set([]);
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>{tool(here)}</RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
  await expect.element(screen.getByText("Decisions of thread-a")).toBeVisible();
  await screen.getByRole("button", { name: "Collaboration tabs: Decisions 0" }).click();
  await expect.element(page.getByRole("menuitemradio")).toHaveTextContent("Decisions 0");
  expect(document.body.textContent).not.toContain("Keep the retry cap");
});

it("keeps every tab and the chosen one while settings load, and only then folds to Decisions", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  cards.set([], false);
  useWaitingToolStore.setState({ tab: "answers" });
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>{tool(here)}</RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
  const picker = screen.getByRole("button", { name: /^Collaboration tabs: / });
  const offNote = "Turn on agent questions for an environment";
  await expect.element(picker).toHaveAccessibleName(/^Collaboration tabs: Answers/);
  expect(document.body.textContent).not.toContain(offNote);

  act(() => cards.set([]));
  await expect.element(picker).toHaveAccessibleName("Collaboration tabs: Decisions 3");
  await expect.element(screen.getByText(offNote, { exact: false })).toBeVisible();
  expect(useWaitingToolStore.getState().tab).toBe("answers");

  act(() => cards.set([ENV]));
  await expect.element(picker).toHaveAccessibleName(/^Collaboration tabs: Answers/);
  expect(document.body.textContent).not.toContain(offNote);
});

const registryTool = (thread: typeof here) => (
  <RegistryContext.Provider value={appAtomRegistry}>{tool(thread)}</RegistryContext.Provider>
);

it("leaves snoozed threads out of every thread's lists and counts until Show snoozed threads", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  snoozes.set({ [elsewhere.threadId]: "2999-01-01T00:00:00.000Z" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  await screen.getByRole("button", { name: /^Collaboration tabs: / }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Questions 3" })).toBeVisible();
  await page.getByRole("menuitemradio", { name: "Decisions 0" }).click();
  await screen.getByRole("button", { name: "Show 3 in snoozed threads" }).click();
  await expect
    .element(
      screen.getByRole("button", {
        name: "Webhook backoff: 2 decisions to confirm, 1 record proposal to review",
      }),
    )
    .toBeVisible();
  expect(useWaitingToolStore.getState().showSnoozed).toBe(true);
  act(() => useWaitingToolStore.setState({ tab: "questions" }));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  await screen.getByRole("button", { name: "Show threads: All threads" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Show snoozed threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).not.toBeInTheDocument();
});

it("offers snoozed threads' questions from an empty list when every waiting thread is snoozed", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const later = "2999-01-01T00:00:00.000Z";
  snoozes.set({ [here.threadId]: later, [elsewhere.threadId]: later, [designing.threadId]: later });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect.element(screen.getByText("No questions are waiting on you")).toBeVisible();
  await screen.getByRole("button", { name: "Show 5 in snoozed threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("keeps a snoozed thread's rows when the filter names that thread", async () => {
  setup();
  snoozes.set({ [here.threadId]: "2999-01-01T00:00:00.000Z" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
});

it("returns a snoozed thread's rows to every thread's list when its snooze ends", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  using _timers = fakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
    now: new Date("2026-12-09T12:00:00.000Z"),
  });
  snoozes.set({ [elsewhere.threadId]: "2026-12-09T12:05:00.000Z" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  act(() => void vi.advanceTimersByTime(5 * 60_000));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});
