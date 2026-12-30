import { EnvironmentId, ThreadId, type ThreadQuestion } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  cardsOn: true,
  questions: [] as ThreadQuestion[],
}));

vi.mock("react-native", () => ({
  Pressable: (props: {
    children: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../../state/thread-questions", () => ({
  useWaitingCardsEnabled: () => harness.cardsOn,
  useThreadQuestionsWorkspace: () => ({
    workspace: { revision: 1, questions: harness.questions },
  }),
}));
vi.mock("../ThreadFollowUps", () => ({
  QuestionFollowUpButton: (props: { questionId: string }) => <s>{`Mark ${props.questionId}`}</s>,
}));
vi.mock("./questionComposer", () => ({ useQuestionsInComposer: () => new Map() }));
vi.mock("./ThreadQuestionCard", () => ({
  StatusBadge: ({ status }: { status: string }) => <em>{status}</em>,
  QuestionOptions: (props: {
    question: ThreadQuestion;
    chosenOptionIds: ReadonlyArray<string>;
    disabled: boolean;
  }) =>
    props.question.options.map((option) => (
      <i
        key={option.id}
        data-option={option.label}
        data-selected={props.chosenOptionIds.includes(option.id)}
        data-disabled={props.disabled}
      />
    )),
}));

import { ThreadQuestionChatRows } from "./ThreadQuestionChatRows";

const question = (id: string, state: ThreadQuestion["state"]): ThreadQuestion => ({
  id,
  prompt: `Which checks should run for ${id}?`,
  options: [
    { id: "a", label: "Focused tests", description: "" },
    { id: "b", label: "Full suite", description: "" },
  ],
  recommendedOptionIds: [],
  multiSelect: false,
  state,
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answer: {
    chosenOptionIds: ["a"],
    notes: "Only the mobile ones",
    submittedAt: null,
  } as ThreadQuestion["answer"],
  answeredBy: null,
  replacedBy: null,
});

async function renderRows(questionIds: ReadonlyArray<string>) {
  const onOpenQuestion = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ThreadQuestionChatRows
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
        questionIds={questionIds}
        onOpenQuestion={onOpenQuestion}
        renderToolRow={() => <p>Tool row</p>}
      />,
    ),
  );
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find(
          (button) => button.getAttribute("aria-label") === label || button.textContent === label,
        )
        ?.click(),
    );
  return {
    container,
    press,
    onOpenQuestion,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("shows each asked question as one line that expands to its answer, read-only", async () => {
  harness.cardsOn = true;
  harness.questions = [question("Q1", "open"), question("Q2", "answered")];
  await using rows = await renderRows(["Q1", "Q2"]);
  expect(rows.container.textContent).toContain("Q1");
  expect(rows.container.textContent).toContain("Q2");
  expect(rows.container.querySelector("[data-option]")).toBeNull();
  await rows.press("Q1: Which checks should run for Q1?");
  const options = [...rows.container.querySelectorAll("[data-option]")];
  expect(options.map((option) => option.getAttribute("data-selected"))).toEqual(["true", "false"]);
  expect(options.every((option) => option.getAttribute("data-disabled") === "true")).toBe(true);
  expect(rows.container.textContent).toContain("Only the mobile ones");
  await rows.press("Answer");
  expect(rows.onOpenQuestion).toHaveBeenCalledWith("Q1");
});

it("offers no Answer once the question closed", async () => {
  harness.cardsOn = true;
  harness.questions = [question("Q2", "answered")];
  await using rows = await renderRows(["Q2"]);
  await rows.press("Q2: Which checks should run for Q2?");
  expect(rows.container.textContent).not.toContain("Answer");
});

it("can mark a question once its row is opened, answered or not", async () => {
  harness.cardsOn = true;
  harness.questions = [question("Q1", "open"), question("Q2", "answered")];
  await using rows = await renderRows(["Q1", "Q2"]);
  expect(rows.container.textContent).not.toContain("Mark");
  await rows.press("Q1: Which checks should run for Q1?");
  await rows.press("Q2: Which checks should run for Q2?");
  expect([...rows.container.querySelectorAll("s")].map((mark) => mark.textContent)).toEqual([
    "Mark Q1",
    "Mark Q2",
  ]);
});

it("keeps the tool row while waiting cards are off or the questions are unknown", async () => {
  harness.cardsOn = false;
  harness.questions = [question("Q1", "open")];
  {
    await using rows = await renderRows(["Q1"]);
    expect(rows.container.textContent).toBe("Tool row");
  }
  harness.cardsOn = true;
  await using rows = await renderRows(["Q9"]);
  expect(rows.container.textContent).toBe("Tool row");
});
