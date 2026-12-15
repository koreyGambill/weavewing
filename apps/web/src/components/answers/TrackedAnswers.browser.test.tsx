import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type ThreadUpdateAskInput,
  type TrackedAsk,
  trackedAnswerCitationSource,
} from "@weave/contracts";
import { useState } from "react";
import { serializeAssistantCitation } from "@weave/shared/assistantCitations";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useThreadTrackedAsks } from "../../state/threads";
import { AnswersSection } from "./AnswersSection";
import { TrackAnswerToggle } from "./TrackAnswerToggle";
import { AssistantCitationEmbed } from "../chat/AssistantCitationChip";
import { servePendingQuestionReveal, subscribeQuestionReveal } from "../questions/questionReveal";
import { toastManager } from "../ui/toast";
import { ThreadAnswerCard } from "./ThreadAnswerCard";

const commands = vi.hoisted(() => ({
  update: vi.fn<(input: ThreadUpdateAskInput) => Promise<boolean>>(),
}));

vi.mock("./trackedAnswers-web-state", () => ({
  useUpdateTrackedAsk: () => ({ canUpdate: true, submit: commands.update }),
}));

vi.mock("../../state/threads", { spy: true });

it("explains why a rolled-back question cannot be revealed", async () => {
  const at = "2026-11-01T12:00:00.000Z";
  const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
  vi.mocked(useThreadTrackedAsks).mockReturnValue([
    {
      id: "A1",
      state: "withdrawn",
      withdrawnBecause: "rollback",
      question: "What resets the counter?",
      askedInMessageId: MessageId.make("removed"),
      createdAt: at,
      closedAt: null,
      answers: [],
      followUps: [],
    },
  ]);
  await using screen = await render(
    <AnswersSection threadRef={threadRef} scope="thread" actions={null} />,
  );
  await screen.getByRole("button", { name: /What resets the counter/ }).click();
  await expect
    .element(screen.getByText("The asking message was removed by a rollback."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Show in chat" }))
    .not.toBeInTheDocument();
});

it("shows Track answer as an icon that says where the answer is kept", async () => {
  await using screen = await render(
    <TrackAnswerToggle pressed={false} shortcut="⌘⇧Y" onToggle={() => {}} />,
  );
  const toggle = screen.getByRole("button", { name: "Track answer" });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  expect(toggle.element().textContent).toBe("");
  await toggle.hover();
  await expect
    .element(
      page.getByText(
        "Track the answer (⌘⇧Y). You get a card when the agent answers, and it stays in this thread's Marks.",
      ),
    )
    .toBeVisible();
});

it("reaches Track answer before Send and changes its pressed state with Space and Enter", async () => {
  function Composer() {
    const [pressed, setPressed] = useState(false);
    return (
      <form>
        <textarea aria-label="Message" />
        <TrackAnswerToggle pressed={pressed} onToggle={() => setPressed(!pressed)} />
        <button type="button">Send</button>
      </form>
    );
  }
  await using screen = await render(<Composer />);
  const toggle = screen.getByRole("button", { name: "Track answer" });
  await screen.getByRole("textbox", { name: "Message" }).click();
  await userEvent.tab();
  await expect.element(toggle).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Enter}");
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: "Send" })).toHaveFocus();
});

it("returns focus to the collapsed answer after Got it and to Got it after Reopen", async () => {
  const at = "2026-11-01T12:00:00.000Z";
  const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
  const ask: TrackedAsk = {
    id: "A1",
    state: "answered",
    question: "What resets the counter?",
    askedInMessageId: MessageId.make("message"),
    createdAt: at,
    closedAt: null,
    answers: [
      {
        n: 1,
        text: "The **reconnect** handler.\n\nA second paragraph.",
        answeredAt: at,
        runId: null,
      },
    ],
    followUps: [],
  };
  commands.update.mockReset();
  function Card() {
    const [closed, setClosed] = useState(false);
    commands.update.mockImplementation(async (input) => {
      setClosed(input.action === "close");
      return true;
    });
    return (
      <ThreadAnswerCard
        ask={{ ...ask, state: closed ? "closed" : "answered" }}
        answer={ask.answers[0]!}
        threadRef={threadRef}
        askedMessage={null}
        goTo={[]}
        onDiscuss={() => {}}
        discussInComposer={false}
      />
    );
  }
  await using screen = await render(<Card />);
  const gotIt = screen.getByRole("button", { name: "Got it" });
  await gotIt.click();
  const closedLine = screen.getByRole("button", { name: /What resets the counter/ });
  await expect.element(closedLine).toHaveFocus();
  expect(closedLine.element().textContent).toContain("The reconnect handler.");
  expect(closedLine.element().textContent).not.toContain("**reconnect**");
  expect(closedLine.element().textContent).not.toContain("A second paragraph.");
  await screen.getByRole("button", { name: "Reopen" }).click();
  await expect.element(gotIt).toHaveFocus();
  expect(commands.update.mock.calls.map(([input]) => input.action)).toEqual(["close", "reopen"]);
});

it("opens what was asked from the card's Asked pill, and goes to the message from there", async () => {
  const goToMessage = vi.fn();
  const at = "2026-11-01T12:00:00.000Z";
  const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
  const quote = serializeAssistantCitation({
    version: 1,
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    messageId: MessageId.make("reply"),
    text: "The base adds no cost of its own.",
    start: 0,
    end: 33,
    prefix: "",
    suffix: "",
    comment: "Is this written anyway?",
  });
  const ask: TrackedAsk = {
    id: "A1",
    state: "answered",
    // Titled from the raw quote link, as asks made of quotes were before their quotes were read.
    question: "[Assistant quote](weave-citation://v1/environment/thread/reply?",
    askedInMessageId: MessageId.make("message"),
    createdAt: at,
    closedAt: null,
    answers: [{ n: 1, text: "Yes.", answeredAt: at, runId: null }],
    followUps: [],
  };
  await using screen = await render(
    <ThreadAnswerCard
      ask={ask}
      answer={ask.answers[0]!}
      threadRef={threadRef}
      askedMessage={{ text: quote }}
      goTo={[{ label: "Go to message", onSelect: goToMessage }]}
      onDiscuss={() => {}}
      discussInComposer={false}
    />,
  );
  await expect.element(screen.getByText("Is this written anyway?")).toBeVisible();
  expect(screen.container.textContent).not.toContain("[Assistant");
  await userEvent.click(
    screen.getByRole("button", { name: "What you asked for A1. Show details" }),
  );
  const popup = page.getByRole("dialog");
  await expect
    .element(popup.getByRole("link", { name: /The base adds no cost of its own\./ }))
    .toBeVisible();
  await expect.element(popup.getByText("Is this written anyway?")).toBeVisible();
  await userEvent.click(popup.getByRole("button", { name: "Go to message" }));
  expect(goToMessage).toHaveBeenCalledOnce();
  await expect.element(popup).not.toBeInTheDocument();
});

it("lets the chat quote an answer card's body and goes back to the card from the quote", async () => {
  const at = "2026-11-01T12:00:00.000Z";
  const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
  const ask: TrackedAsk = {
    id: "A1",
    state: "answered",
    question: "What resets the counter?",
    askedInMessageId: MessageId.make("message"),
    createdAt: at,
    closedAt: null,
    answers: [{ n: 1, text: "The reconnect handler.", answeredAt: at, runId: null }],
    followUps: [],
  };
  const reveal = vi.fn(() => true);
  using _subscription = {
    [Symbol.dispose]: subscribeQuestionReveal(scopedThreadKey(threadRef), reveal),
  };
  await using screen = await render(
    <>
      <ThreadAnswerCard
        ask={ask}
        answer={ask.answers[0]!}
        threadRef={threadRef}
        askedMessage={null}
        goTo={[]}
        onDiscuss={() => {}}
        discussInComposer={false}
      />
      <AssistantCitationEmbed
        citation={{
          version: 1,
          ...threadRef,
          messageId: trackedAnswerCitationSource("A1", 1),
          text: "reconnect handler",
          start: 4,
          end: 21,
          prefix: "The ",
          suffix: ".",
        }}
        leading
        trailing
      />
    </>,
  );
  const source = screen.container.querySelector(
    '[data-assistant-citation-source="tracked-answer:A1:1"]',
  );
  expect(source?.textContent).toBe("The reconnect handler.");
  // The answer is quoted, never bookmarked or drilled into.
  expect(screen.container.querySelector("[data-bookmark-source], [data-side-chat-source]")).toBe(
    null,
  );
  await userEvent.click(screen.getByRole("link", { name: /^Go to quoted response: A1 · / }));
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("answer:A1:1", expect.any(Function)));
});

it("queues an answer quote reveal for an unmounted thread and handles a missing answer safely", async () => {
  const otherRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("other-thread"));
  const missingRef = scopeThreadRef(
    EnvironmentId.make("environment"),
    ThreadId.make("missing-answer-thread"),
  );
  const missingReveal = vi.fn(() => false);
  using _missingSub = {
    [Symbol.dispose]: subscribeQuestionReveal(scopedThreadKey(missingRef), missingReveal),
  };
  using toastSpy = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <>
      <AssistantCitationEmbed
        citation={{
          version: 1,
          ...otherRef,
          messageId: trackedAnswerCitationSource("A2", 1),
          text: "remote answer",
          start: 0,
          end: 13,
          prefix: "",
          suffix: "",
        }}
        leading
        trailing
      />
      <AssistantCitationEmbed
        citation={{
          version: 1,
          ...missingRef,
          messageId: trackedAnswerCitationSource("A9", 1),
          text: "gone answer",
          start: 0,
          end: 11,
          prefix: "",
          suffix: "",
        }}
        leading
        trailing
      />
    </>,
  );

  await userEvent.click(screen.getByRole("link", { name: /^Go to quoted response: A2 · / }));
  const lateReveal = vi.fn(() => true);
  expect(servePendingQuestionReveal(scopedThreadKey(otherRef), lateReveal)).toBe(true);
  expect(lateReveal).toHaveBeenCalledWith("answer:A2:1", expect.any(Function));

  await userEvent.click(screen.getByRole("link", { name: /^Go to quoted response: A9 · / }));
  expect(missingReveal).toHaveBeenCalledWith("answer:A9:1", expect.any(Function));
  expect(toastSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "info",
      title: "A9's answer is not in the loaded part of the chat",
    }),
  );
});
