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
import { ThreadAnswerReply } from "./ThreadAnswerCard";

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
        "Track the answer (⌘⇧Y). The answer appears in chat and stays in this thread's Marks.",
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

it("keeps the full reply and keyboard focus after Got it and Reopen", async () => {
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
      <ThreadAnswerReply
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
  await expect.element(screen.getByText("A second paragraph.")).toBeVisible();
  await gotIt.click();
  const reopen = screen.getByRole("button", { name: "Reopen" });
  await expect.element(reopen).toHaveFocus();
  await expect.element(screen.getByText("reconnect", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("A second paragraph.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(gotIt).toHaveFocus();
  expect(commands.update.mock.calls.map(([input]) => input.action)).toEqual(["close", "reopen"]);
});

it("previews the original question by keyboard without acknowledging the reply", async () => {
  commands.update.mockReset();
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
    <ThreadAnswerReply
      ask={ask}
      answer={ask.answers[0]!}
      threadRef={threadRef}
      askedMessage={{ text: quote }}
      goTo={[{ label: "Go to question", onSelect: goToMessage }]}
      onDiscuss={() => {}}
      discussInComposer={false}
    />,
  );
  await expect.element(screen.getByText("Is this written anyway?")).not.toBeInTheDocument();
  const reference = screen.getByRole("button", { name: "What you asked for A1. Show details" });
  await userEvent.tab();
  await expect.element(reference).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const popup = page.getByRole("dialog");
  await expect
    .element(popup.getByRole("link", { name: /The base adds no cost of its own\./ }))
    .toBeVisible();
  await expect.element(popup.getByText("Is this written anyway?")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(reference).toHaveFocus();
  await userEvent.keyboard(" ");
  await popup.getByRole("button", { name: "Go to question" }).click();
  expect(goToMessage).toHaveBeenCalledOnce();
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Got it" })).toBeVisible();
  expect(commands.update).not.toHaveBeenCalled();
});

it("lets the chat quote a saved reply and go back to it from the quote", async () => {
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
      <ThreadAnswerReply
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
  await vi.waitFor(() =>
    expect(reveal).toHaveBeenCalledWith("answer:A1:1", expect.any(Function), true),
  );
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
  expect(lateReveal).toHaveBeenCalledWith("answer:A2:1", expect.any(Function), true);

  await userEvent.click(screen.getByRole("link", { name: /^Go to quoted response: A9 · / }));
  expect(missingReveal).toHaveBeenCalledWith("answer:A9:1", expect.any(Function), true);
  expect(toastSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "info",
      title: "A9's answer is not in the loaded part of the chat",
    }),
  );
});
