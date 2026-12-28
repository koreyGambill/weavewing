import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type EnvironmentId,
  type ThreadDesignGroup,
  type ThreadQuestion,
  type ThreadWorkspace,
  ThreadId,
} from "@weave/contracts";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { DesignGroupCard } from "./DesignGroupCard";

// The server's workspace: each draft write lands in it and is returned, as the app's returned
// workspace atom shows it before the query refetches.
const server = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    workspace: null as unknown as ThreadWorkspace,
    sent: [] as unknown[],
    listeners,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async () => {
  const command = async ({ input }: { input: Record<string, unknown> }) => {
    server.sent.push(input);
    const answers = (input.answers ?? {}) as Record<
      string,
      { chosenOptionIds: string[]; notes: string }
    >;
    const revision = server.workspace.revision + 1;
    server.workspace = {
      ...server.workspace,
      revision,
      questions: server.workspace.questions.map((question) =>
        answers[question.id] === undefined
          ? question
          : {
              ...question,
              answer: { ...answers[question.id]!, submittedAt: null, draftRevision: revision },
            },
      ),
    };
    for (const listener of server.listeners) listener();
    return { _tag: "Success", value: server.workspace };
  };
  return { useAtomCommand: (() => command) as never };
});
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
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQueryRefresh: () => ({ refresh: () => {}, isPending: () => false }),
}));
// The frame loads its page from the environment; the test reads which page it was given.
const frames = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock(import("../chat/HtmlRenderFrame"), () => ({
  HtmlRenderFrame: (
    props: Parameters<typeof import("../chat/HtmlRenderFrame").HtmlRenderFrame>[0],
  ) => {
    frames.push(props);
    return (
      <div
        data-testid="mock-frame"
        data-attachment={props.htmlRender.attachmentId}
        data-title={props.htmlRender.title}
      />
    );
  },
}));

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));

const group: ThreadDesignGroup = {
  id: "G1",
  title: "Settings layout",
  summary: "How the settings page groups its sections.",
  createdAt: "2026-12-10T12:00:00.000Z",
};
const choice = (id: string, prompt: string, optionCount = 2): ThreadQuestion => ({
  id,
  prompt,
  options: [
    { id: "tabs", label: "Tabs", description: "One section at a time." },
    { id: "scroll", label: "One scroll", description: "Every section on one page." },
  ].slice(0, optionCount),
  recommendedOptionIds: ["tabs"],
  multiSelect: false,
  state: "open",
  createdAt: "2026-12-10T12:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  design: {
    groupId: "G1",
    options: [
      { optionId: "tabs", cost: "A day", mockAttachmentId: "thread-1-tabs-html" },
      { optionId: "scroll", why: "Nothing hides", mockAttachmentId: "thread-1-scroll-html" },
    ],
  },
});

function LiveCard() {
  const workspace = useSyncExternalStore(server.subscribe, () => server.workspace);
  return (
    <DesignGroupCard
      threadRef={threadRef}
      workspace={workspace}
      group={group}
      questions={workspace.questions.filter((question) => question.state !== "replaced")}
      sentNotes={[]}
    />
  );
}

function resetServer(questions: ReadonlyArray<ThreadQuestion>) {
  server.workspace = {
    revision: 1,
    questions,
    designGroups: [group],
  } as unknown as ThreadWorkspace;
  server.sent.length = 0;
  frames.length = 0;
}

it("switches the mock with its tab, and puts a pick and note in the composer without sending", async () => {
  resetServer([choice("Q1", "How should sections sit?"), choice("Q2", "Where do actions go?")]);
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  using _composer = {
    [Symbol.dispose]: () => useComposerDraftStore.setState({ draftsByThreadKey: {} }),
  };
  // router: false because the card never navigates.
  await using screen = await render(<LiveCard />, { router: false });

  await expect.element(screen.getByText("Choice 1 of 2")).toBeVisible();
  const frame = screen.getByTestId("mock-frame");
  // The recommended option shows first.
  await expect.element(frame).toHaveAttribute("data-attachment", "thread-1-tabs-html");
  await userEvent.click(screen.getByRole("tab", { name: /One scroll/ }));
  await expect.element(frame).toHaveAttribute("data-attachment", "thread-1-scroll-html");
  await expect.element(frame).toHaveAttribute("data-title", "Mock: One scroll");
  await expect.element(screen.getByText("Nothing hides")).toBeVisible();
  // A mock is shown only: its page never gets the answer bridge.
  expect(frames.every((props) => !("onAnswer" in props))).toBe(true);

  await userEvent.click(screen.getByRole("button", { name: "Pick One scroll" }));
  await expect
    .element(screen.getByRole("button", { name: "Pick One scroll" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(screen.getByRole("button", { name: "Choice 1: How should sections sit?, picked" }))
    .toBeVisible();
  await userEvent.type(screen.getByRole("textbox", { name: "Note for Q1" }), "Keep it short.");
  await userEvent.click(screen.getByRole("button", { name: /message: G1$/ }));

  await vi.waitFor(() =>
    expect(
      (useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? []).map(
        ({ questionId, question, choice: picked, note }) => ({
          questionId,
          question,
          picked,
          note,
        }),
      ),
    ).toEqual([
      {
        questionId: "Q1",
        question: "How should sections sit?",
        picked: "One scroll",
        note: "Keep it short.",
      },
    ]),
  );
  // Only drafts were written; the answer waits in the composer for the user to send.
  expect(server.sent.every((input) => "answers" in (input as object))).toBe(true);
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toMatch(
    /^\[Q1: How should sections sit\?\]\(weave-context:/,
  );
});

it("puts the group's age on the line under its title, as a question card does", async () => {
  resetServer([choice("Q1", "How should sections sit?"), choice("Q2", "Where do actions go?")]);
  // router: false because the card never navigates.
  await using screen = await render(<LiveCard />, { router: false });
  const group = screen.getByRole("region", { name: /^G1:/ });
  await expect.element(group).toBeVisible();
  const header = group.element().querySelector("header")!;
  const age = group.element().querySelector("time")!;
  expect(header.contains(age)).toBe(false);
  expect(age.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    header.getBoundingClientRect().bottom,
  );
  await expect.element(screen.getByRole("button", { name: /message: G1$/ })).toBeVisible();
});

it("compares a choice's options side by side, and a pick there saves like a pick in a tab", async () => {
  await page.viewport(1200, 900);
  resetServer([choice("Q1", "How should sections sit?")]);
  await using screen = await render(<LiveCard />, { router: false });

  await expect
    .element(screen.getByRole("button", { name: "Pick One scroll" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Compare" }));
  await expect
    .element(screen.getByRole("button", { name: "Compare" }))
    .toHaveAttribute("aria-pressed", "true");
  const mocks = screen.getByTestId("mock-frame");
  await expect.element(mocks.nth(0)).toHaveAttribute("data-attachment", "thread-1-tabs-html");
  await expect.element(mocks.nth(1)).toHaveAttribute("data-attachment", "thread-1-scroll-html");
  await expect.element(screen.getByText("A day")).toBeVisible();
  await expect.element(screen.getByText("Nothing hides")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Pick One scroll" }));
  await expect
    .element(screen.getByRole("button", { name: "Pick One scroll" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(server.sent).toContainEqual(
    expect.objectContaining({
      answers: { Q1: expect.objectContaining({ chosenOptionIds: ["scroll"] }) },
    }),
  );

  // A tab leaves Compare for that option, which shows its pick.
  await userEvent.click(screen.getByRole("tab", { name: /Tabs/ }));
  await expect
    .element(screen.getByTestId("mock-frame"))
    .toHaveAttribute("data-attachment", "thread-1-tabs-html");
  await expect
    .element(screen.getByRole("button", { name: "Compare" }))
    .toHaveAttribute("aria-pressed", "false");
});

it("offers Compare only for a choice with two or more options and room for two columns", async () => {
  await page.viewport(1200, 900);
  resetServer([choice("Q1", "Which section style?", 1)]);
  {
    await using screen = await render(<LiveCard />, { router: false });
    await expect.element(screen.getByRole("button", { name: "Pick Tabs" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Compare" })).not.toBeInTheDocument();
  }

  resetServer([choice("Q1", "How should sections sit?")]);
  await using narrow = await render(
    <div style={{ width: 360 }}>
      <LiveCard />
    </div>,
    { router: false },
  );
  await expect.element(narrow.getByRole("button", { name: "Pick Tabs" })).toBeVisible();
  await expect
    .element(narrow.getByRole("button", { name: "Compare", includeHidden: true }))
    .not.toBeVisible();
});

it("lists every choice with its pick in All choices, and a row opens that choice", async () => {
  resetServer([
    {
      ...choice("Q1", "How should sections sit?"),
      answer: {
        chosenOptionIds: ["scroll"],
        notes: "",
        submittedAt: null,
        draftRevision: 1,
      } as ThreadQuestion["answer"],
    },
    choice("Q2", "Where do actions go?"),
  ]);
  await using screen = await render(<LiveCard />, { router: false });

  await expect.element(screen.getByText("Choice 2 of 2")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "All choices" }));
  await expect
    .element(screen.getByRole("button", { name: "All choices" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(screen.getByRole("button", { name: /How should sections sit\?\s*One scroll/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Where do actions go\?\s*Not picked/ }))
    .toBeVisible();
  // Only the picked choice has a mock thumbnail, and it is the picked option's.
  await expect
    .element(screen.getByTestId("mock-frame"))
    .toHaveAttribute("data-attachment", "thread-1-scroll-html");
  await expect.element(screen.getByRole("tab", { name: /Tabs/ })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /message: G1$/ })).toBeVisible();

  await userEvent.click(
    screen.getByRole("button", { name: /How should sections sit\?\s*One scroll/ }),
  );
  await expect.element(screen.getByText("Choice 1 of 2")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Pick One scroll" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(screen.getByRole("button", { name: "All choices" }))
    .toHaveAttribute("aria-pressed", "false");
});

it("offers All choices only for a group with two or more choices", async () => {
  resetServer([choice("Q1", "How should sections sit?"), choice("Q2", "Where do actions go?")]);
  {
    await using two = await render(<LiveCard />, { router: false });
    await expect.element(two.getByRole("button", { name: "All choices" })).toBeVisible();
  }

  resetServer([choice("Q1", "How should sections sit?")]);
  await using screen = await render(<LiveCard />, { router: false });
  await expect.element(screen.getByRole("button", { name: "Pick Tabs" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "All choices" })).not.toBeInTheDocument();
});

it("shows the original question and prior answer for a reopened design choice", async () => {
  const original = choice("Q1", "Where do actions go?");
  resetServer([
    {
      ...original,
      state: "replaced",
      replacedBy: "Q2",
      answeredBy: "user",
      answer: { chosenOptionIds: ["tabs"], notes: "Prior answer", submittedAt: original.createdAt },
    },
    { ...original, id: "Q2" },
  ]);
  // router: false because opening the inline history does not navigate.
  await using screen = await render(<LiveCard />, { router: false });
  const history = screen.getByText("Answer history", { exact: true });
  await expect.element(history).toBeVisible();
  await history.click({ force: true });
  await expect.element(screen.getByText("Prior answer", { exact: false })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Replaces Q1" })).not.toBeInTheDocument();
});
