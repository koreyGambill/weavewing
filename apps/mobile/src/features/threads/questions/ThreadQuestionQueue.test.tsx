import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { QuestionCardActions } from "./ThreadQuestionCard";

const harness = vi.hoisted(() => ({
  questions: [] as ReadonlyArray<Record<string, unknown>>,
  inComposer: new Map<string, "answer" | "discuss">(),
}));

vi.mock("react-native", () => ({
  Pressable: (props: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.children}
    </button>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../../state/thread-questions", () => ({
  useThreadQuestionsWorkspace: () => ({
    workspace: { revision: 1, questions: harness.questions },
    error: null,
  }),
}));
vi.mock("./questionComposer", () => ({
  useQuestionsInComposer: () => new Map(harness.inComposer),
}));
// The card's own answer and defer paths are covered by its tests; here each just reports back.
vi.mock("./ThreadQuestionCard", () => ({
  ThreadQuestionCard: (props: {
    questionId: string;
    onAddedToComposer: () => void;
    onSetAside: () => void;
    renderFrame: (body: ReactNode, actions: QuestionCardActions) => ReactNode;
  }) =>
    props.renderFrame(<p data-card={props.questionId}>Card {props.questionId}</p>, {
      answer: async () => {
        harness.inComposer.set(props.questionId, "answer");
        props.onAddedToComposer();
        return true;
      },
      canAnswer: true,
      defer: async () => {
        props.onSetAside();
        return true;
      },
      canDefer: true,
      inComposer: harness.inComposer.get(props.questionId) === "answer",
    }),
}));

import { ThreadQuestionQueue } from "./ThreadQuestionQueue";

const question = (id: string, state: string) => ({
  id,
  state,
  prompt: `Prompt ${id}`,
  options: [{ id: `${id}-a`, label: `Choice ${id}`, description: "" }],
  answer: { chosenOptionIds: [`${id}-a`], notes: "" },
});

async function renderQueue(input: {
  readonly onSend?: () => Promise<string | null>;
  readonly startQuestionId?: string;
}) {
  harness.inComposer.clear();
  harness.questions = [
    question("Q1", "answered"),
    question("Q2", "open"),
    question("Q3", "open"),
    question("Q4", "deferred"),
    question("Q5", "open"),
  ];
  const onSent = vi.fn();
  const onShowOthers = vi.fn();
  const onSend = vi.fn(input.onSend ?? (async () => null));
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ThreadQuestionQueue
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
        workspaceRoot={null}
        composerActionsDisabled={false}
        {...(input.startQuestionId === undefined ? {} : { startQuestionId: input.startQuestionId })}
        onSend={onSend}
        onSent={onSent}
        onShowOthers={onShowOthers}
      />,
    ),
  );
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === label)
        ?.click(),
    );
  const cards = () =>
    [...container.querySelectorAll("[data-card]")].map((card) => card.getAttribute("data-card"));
  return {
    container,
    press,
    cards,
    onSend,
    onSent,
    onShowOthers,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("shows one open question at a time and leaves answered and deferred ones out", async () => {
  await using queue = await renderQueue({});
  expect(queue.cards()).toEqual(["Q2"]);
  expect(queue.container.textContent).toContain("1 of 3");
  await queue.press("Answered and deferred (2)");
  expect(queue.onShowOthers).toHaveBeenCalledOnce();
});

it("answers in a row, skipping one, then sends the answers once from the review", async () => {
  await using queue = await renderQueue({});
  await queue.press("Skip");
  expect(queue.cards()).toEqual(["Q3"]);
  expect(queue.container.textContent).toContain("2 of 3");
  await queue.press("Add · next");
  expect(queue.cards()).toEqual(["Q5"]);
  await queue.press("Add · next");
  expect(queue.cards()).toEqual([]);
  expect(queue.container.textContent).toContain("Ready to send");
  expect(queue.container.textContent).toContain("Prompt Q3");
  expect(queue.container.textContent).toContain("Choice Q5");
  expect(queue.container.textContent).not.toContain("Prompt Q2");
  expect(queue.container.textContent).toContain("1 question is still open.");
  await queue.press("Send 2 answers");
  expect(queue.onSend).toHaveBeenCalledOnce();
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("returns from the review to the skipped questions", async () => {
  await using queue = await renderQueue({});
  await queue.press("Skip");
  await queue.press("Skip");
  await queue.press("Add · next");
  await queue.press("Answer");
  expect(queue.cards()).toEqual(["Q2"]);
});

it("moves on once a question is deferred", async () => {
  await using queue = await renderQueue({});
  await queue.press("Defer");
  expect(queue.cards()).toEqual(["Q3"]);
});

it("keeps the review open with the reason when the message does not send", async () => {
  await using queue = await renderQueue({ onSend: async () => "Starting compaction…" });
  await queue.press("Add · next");
  await queue.press("Add · next");
  await queue.press("Add · next");
  await queue.press("Send 3 answers");
  expect(queue.onSent).not.toHaveBeenCalled();
  expect(queue.container.textContent).toContain(
    "Starting compaction… Your answers stay in the message.",
  );
});

it("opens on the question it was asked to start from", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  expect(queue.cards()).toEqual(["Q5"]);
  expect(queue.container.textContent).toContain("3 of 3");
});
