import {
  EnvironmentId,
  GoalDecisionId,
  MessageId,
  ThreadId,
  type GoalDecision,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { messageRevealNavigation } from "../../lib/assistantCitationNavigation";
import { render } from "../../../test/render";
import { GoalDecisionRecord } from "./GoalDecisions";

const reveal = vi.hoisted(() => ({ question: vi.fn() }));
vi.mock(import("../questions/openThreadQuestions"), async (original) => ({
  ...(await original()),
  openQuestionCard: reveal.question,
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
    expect(reveal.question).toHaveBeenCalledWith(
      { environmentId, threadId: sourceThread },
      "Q3",
      true,
    ),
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
