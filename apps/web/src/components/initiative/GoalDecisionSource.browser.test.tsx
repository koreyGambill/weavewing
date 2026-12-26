import {
  EnvironmentId,
  GoalDecisionId,
  GroupId,
  MessageId,
  ThreadId,
  type GoalDecision,
  type GoalDecisionBasis,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { messageRevealNavigation } from "../../lib/assistantCitationNavigation";
import { render } from "../../../test/render";
import { GoalDecisionRecord } from "./GoalDecisions";

const reveal = vi.hoisted(() => ({ question: vi.fn() }));
const sources = vi.hoisted(() => ({ basis: vi.fn() }));
vi.mock(import("./state"), async (original) => ({
  ...(await original()),
  useDecisionBasis: sources.basis,
}));
vi.mock(import("../questions/questionReveal"), async (original) => ({
  ...(await original()),
  revealQuestionInChat: reveal.question,
}));

const environmentId = EnvironmentId.make("local");
const recorder = ThreadId.make("recorder");
const sourceThread = ThreadId.make("source");
const threads = [
  { environmentId, id: recorder, title: "Recorder thread" },
  { environmentId, id: sourceThread, title: "Source thread" },
];

function decision(source?: Partial<NonNullable<GoalDecision["source"]>>): GoalDecision {
  return {
    id: GoalDecisionId.make("8b0f9f5e-0f0a-4c3e-9d4e-2b1c0a9f8e7d"),
    version: 1,
    kind: "product",
    choice: "Ship the compact layout",
    rationale: "It fits the sidebar.",
    decidedBy: "user",
    recordedBy: { kind: "thread", environmentId, threadId: recorder },
    recordedAt: "2026-01-01T00:00:00.000Z",
    withdrawn: false,
    ...(source ? { source: { environmentId, threadId: sourceThread, ...source } } : {}),
  };
}

it("links the cited question and message apart from the source thread and names who cited them", async () => {
  await using screen = await render(
    <GoalDecisionRecord
      record={decision({ questionRef: "Q3", messageId: MessageId.make("source-user-0") })}
      threads={threads}
    />,
  );
  const row = screen.getByText(/Decision source/).element().parentElement!;
  expect(row.textContent).toBe("Decision source · Q3 · Source message · Source thread");
  await expect.element(screen.getByRole("link", { name: "Recorder thread" })).toBeVisible();
  const { hash } = messageRevealNavigation(
    environmentId,
    sourceThread,
    MessageId.make("source-user-0"),
  );
  await expect
    .element(screen.getByRole("link", { name: "Source message" }))
    .toHaveAttribute("href", `/${environmentId}/${sourceThread}#${hash}`);
  await expect
    .element(screen.getByRole("link", { name: "Q3" }))
    .toHaveAttribute("href", `/${environmentId}/${sourceThread}`);
  expect(screen.getByRole("link", { name: "Recording turn" }).query()).toBeNull();
});

it("opens the cited message and question from the keyboard on the source thread's route", async () => {
  await using screen = await render(
    <GoalDecisionRecord
      record={decision({ questionRef: "Q3", messageId: MessageId.make("source-user-0") })}
      threads={threads}
    />,
    { router: "/initiatives/goal" },
  );
  screen.getByRole("link", { name: "Source message" }).element().focus();
  await userEvent.keyboard("{Enter}");
  const { hash } = messageRevealNavigation(
    environmentId,
    sourceThread,
    MessageId.make("source-user-0"),
  );
  await vi.waitFor(() =>
    expect(screen.router!.state.location).toMatchObject({
      pathname: `/${environmentId}/${sourceThread}`,
      hash,
    }),
  );

  reveal.question.mockClear();
  screen.getByRole("link", { name: "Q3" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(reveal.question).toHaveBeenCalledWith(`${environmentId}:${sourceThread}`, "Q3"),
  );
});

it("cites only what the recorder supplied", async () => {
  await using screen = await render(
    <GoalDecisionRecord record={decision({ questionRef: "Q3" })} threads={threads} />,
  );
  await expect.element(screen.getByRole("link", { name: "Q3" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Source message" }).query()).toBeNull();
  await screen.rerender(<GoalDecisionRecord record={decision({})} threads={threads} />);
  expect(screen.getByRole("link", { name: "Q3" }).query()).toBeNull();
  await expect.element(screen.getByRole("link", { name: "Source thread" })).toBeVisible();
  await screen.rerender(<GoalDecisionRecord record={decision()} threads={threads} />);
  expect(screen.getByText(/Decision source/).query()).toBeNull();
});

it("names a cited source in a thread the reader cannot open without linking it", async () => {
  await using screen = await render(
    <GoalDecisionRecord
      record={decision({ questionRef: "Q3", messageId: MessageId.make("source-user-0") })}
      threads={threads.slice(0, 1)}
    />,
  );
  const row = screen.getByText(/Decision source/).element().parentElement!;
  expect(row.textContent).toBe("Decision source · Q3 · Source message · Thread unavailable");
  expect(row.querySelector("a")).toBeNull();
});

it("shows the user's own words beside an agent's record, or says that none back it", async () => {
  const goal = { environmentId, goalId: GroupId.make("00000000-0000-4000-8000-000000000003") };
  const messageId = MessageId.make("source-user-0");
  const record = decision({ messageId });
  const basis = { decisionId: record.id, version: record.version };
  const answer: GoalDecisionBasis = {
    ...basis,
    state: "yours",
    words: {
      question: null,
      text: "No, keep the wide layout",
      partial: false,
      thread: { environmentId, threadId: sourceThread },
      messageId,
    },
  };
  sources.basis.mockReturnValue(answer);
  await using screen = await render(
    <GoalDecisionRecord record={record} threads={threads} goal={goal} />,
  );
  await expect.element(screen.getByRole("blockquote")).toHaveTextContent(answer.words!.text);
  await expect.element(screen.getByText(record.choice)).toBeVisible();
  const { hash } = messageRevealNavigation(environmentId, sourceThread, messageId);
  await expect
    .element(screen.getByRole("link", { name: "Go to the message" }))
    .toHaveAttribute("href", `/${environmentId}/${sourceThread}#${hash}`);
  expect(screen.getByText(/Decision source/).query()).toBeNull();

  sources.basis.mockReturnValue({ ...basis, state: "not_yours", words: null });
  await screen.rerender(<GoalDecisionRecord record={record} threads={threads} goal={goal} />);
  await expect.element(screen.getByText(/isn't from you/)).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Go to the message" })).toBeVisible();
  expect(screen.getByText(/Decision source/).query()).toBeNull();
  expect(screen.getByRole("blockquote").query()).toBeNull();
  sources.basis.mockReset();
});
