import { assert, it } from "@effect/vitest";
import { RunId, ThreadBrief, ThreadId, ThreadQuestion, ThreadRecordEntry } from "@weave/contracts";
import * as Schema from "effect/Schema";

import { renderSavedContextHandoff, type SavedContextInput } from "./savedContextHandoff.ts";

const decodeThreadBrief = Schema.decodeUnknownSync(ThreadBrief);
const decodeThreadQuestion = Schema.decodeUnknownSync(ThreadQuestion);
const decodeThreadRecordEntry = Schema.decodeUnknownSync(ThreadRecordEntry);

const threadId = ThreadId.make("thread:saved-context");
const cutoff = "2026-03-01T12:00:00.000Z";
const before = "2026-03-01T11:00:00.000Z";
const later = "2026-03-01T13:00:00.000Z";

const brief = (updatedAt: string) =>
  decodeThreadBrief({
    text: "Objective: keep the release on Friday.",
    revision: 1,
    author: "agent",
    updatedAt,
    sourceThreadId: threadId,
    sourceRunId: null,
    sourceRunAt: null,
  });

const question = (id: string, createdAt: string, closedAt: string | null) =>
  decodeThreadQuestion({
    id,
    prompt: `Ship ${id}?`,
    options: [{ id: "yes", label: "Yes", description: "" }],
    recommendedOptionIds: [],
    multiSelect: false,
    state: closedAt === null ? "open" : "answered",
    createdAt,
    closedAt,
    answer:
      closedAt === null ? null : { chosenOptionIds: ["yes"], notes: "", submittedAt: closedAt },
    answeredBy: closedAt === null ? null : "user",
    replacedBy: null,
  });

const entry = (label: string, writtenAt: string) =>
  decodeThreadRecordEntry({
    kind: "instruction",
    label,
    text: `${label} always.`,
    appliesTo: "this thread",
    id:
      label === "Earlier rule"
        ? "00000000-0000-4000-8000-000000000001"
        : "00000000-0000-4000-8000-000000000002",
    threadId,
    revision: 1,
    position: 1,
    author: "user",
    writtenAt,
    state: "active",
  });

const input = (overrides: Partial<SavedContextInput>): SavedContextInput => ({
  thread: { id: threadId, title: "Release" },
  throughRunId: null,
  cutoffMs: null,
  latestCompletedRunMs: null,
  messages: [
    { label: "User", text: "Plan the release." },
    { label: "Assistant", text: "Here is the plan." },
  ],
  earlierMessages: false,
  attachments: 0,
  brief: null,
  questions: [],
  olderQuestions: 0,
  record: [],
  unreadable: [],
  ...overrides,
});

it("leaves out the brief, answers and instructions written after the chosen reply", () => {
  const { text } = renderSavedContextHandoff(
    input({
      throughRunId: RunId.make("run:saved-context"),
      cutoffMs: Date.parse(cutoff),
      brief: brief(later),
      questions: [question("Q1", before, before), question("Q2", before, later)],
      record: [entry("Earlier rule", before), entry("Later rule", later)],
    }),
  );
  assert.notInclude(text, "keep the release on Friday");
  assert.include(text, "The saved brief changed after this reply, so it is left out.");
  assert.include(text, "- Q1 Ship Q1?\n  Answered: Yes");
  assert.include(text, "- Q2 Ship Q2?\n  Not answered by this point.");
  assert.include(text, "Earlier rule always.");
  assert.notInclude(text, "Later rule always.");
  assert.include(text, "through the reply of run run:saved-context");
});

it("keeps a brief saved before the chosen reply", () => {
  const { text } = renderSavedContextHandoff(
    input({ cutoffMs: Date.parse(cutoff), brief: brief(before) }),
  );
  assert.include(text, "Objective: keep the release on Friday.");
});

it("flags a whole-thread brief saved before the latest reply as possibly out of date", () => {
  const { text } = renderSavedContextHandoff(
    input({ brief: brief(before), latestCompletedRunMs: Date.parse(later) }),
  );
  assert.include(text, "Objective: keep the release on Friday.");
  assert.include(text, "may be out of date");
});

it("keeps the newest messages in speaker order when the conversation does not fit", () => {
  const messages = Array.from({ length: 40 }, (_, index) => ({
    label: index % 2 === 0 ? ("User" as const) : ("Assistant" as const),
    text: `Message ${index} ${"detail ".repeat(100)}`,
  }));
  const result = renderSavedContextHandoff(input({ messages }));
  assert.isTrue(result.truncated);
  assert.include(result.text, "User: Message 38");
  assert.isBelow(
    result.text.indexOf("User: Message 38"),
    result.text.indexOf("Assistant: Message 39"),
  );
  assert.notInclude(result.text, "Message 0 ");
  assert.match(result.text, /Only the latest \d+ message\(s\) fit/);
});

it("says which saved records could not be read", () => {
  const { text } = renderSavedContextHandoff(
    input({ unreadable: ["brief"], latestCompletedRunMs: Date.parse(later) }),
  );
  assert.include(text, "The brief could not be read, so this handoff has none.");
  assert.notInclude(text, "has no saved brief");
});
