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
import { userEvent } from "vite-plus/test/browser";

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
const choice = (id: string, prompt: string): ThreadQuestion => ({
  id,
  prompt,
  options: [
    { id: "tabs", label: "Tabs", description: "One section at a time." },
    { id: "scroll", label: "One scroll", description: "Every section on one page." },
  ],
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
      questions={workspace.questions}
      sentNotes={[]}
    />
  );
}

it("switches the mock with its tab, and puts a pick and note in the composer without sending", async () => {
  server.workspace = {
    revision: 1,
    questions: [choice("Q1", "How should sections sit?"), choice("Q2", "Where do actions go?")],
    designGroups: [group],
  } as unknown as ThreadWorkspace;
  server.sent.length = 0;
  frames.length = 0;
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
  await userEvent.click(screen.getByRole("button", { name: "Answer G1" }));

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
