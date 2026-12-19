import {
  threadQuestionAnswerRecord,
  threadQuestionDiscussRecord,
} from "@weave/client-runtime/state/thread-questions";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationMessageContext,
  type ThreadQuestion,
} from "@weave/contracts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  draft: { text: "", context: undefined } as {
    text: string;
    context: OrchestrationMessageContext | undefined;
  },
  flushes: new Map<string, { saved: unknown } | null>(),
  flushed: [] as string[],
  dropped: [] as string[],
}));

vi.mock("../../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: () => harness.draft,
  useComposerDraft: () => harness.draft,
  updateComposerDraftContent: (
    _key: string,
    update: (draft: typeof harness.draft) => typeof harness.draft | null,
  ) => {
    harness.draft = update(harness.draft) ?? harness.draft;
  },
}));
vi.mock("./questionDrafts", () => ({
  questionDraft: (_ref: unknown, id: string) => ({
    flush: async () => {
      harness.flushed.push(id);
      return harness.flushes.has(id) ? harness.flushes.get(id) : { saved: null };
    },
  }),
}));
vi.mock("../waiting/waitingItemDiscuss", () => ({
  removeWaitingItemDiscuss: (_key: string, _kind: string, id: string) => harness.dropped.push(id),
}));

import {
  addQuestionRecordToComposer,
  addQuestionRecordsToComposer,
  addQuestionResponseToComposer,
  questionAnswersInComposer,
  removeQuestionResponseFromComposer,
  settleComposerQuestionAnswers,
  useQuestionsInComposer,
} from "./questionComposer";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

const question = (overrides: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
  id: "Q1",
  prompt: "Which cache should we keep?",
  options: [
    { id: "redis", label: "Redis", description: "" },
    { id: "memory", label: "Memory", description: "" },
  ],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answer: { chosenOptionIds: ["redis"], notes: "", submittedAt: null, draftRevision: 1 },
  answeredBy: null,
  replacedBy: null,
  ...overrides,
});

const stage = (staged: ThreadQuestion) => {
  const record = threadQuestionAnswerRecord("chat", staged)!;
  harness.draft = {
    text: `${formatComposerContextReference(record)} `,
    context: { version: 1, records: [record] },
  };
};
const records = () => harness.draft.context?.records ?? [];

beforeEach(() => {
  harness.draft = { text: "", context: undefined };
  harness.flushes.clear();
  harness.flushed = [];
  harness.dropped = [];
});

it("stages a note with no pick as an ordinary answer, in place of a Discuss reference", () => {
  const noteOnly = question({
    answer: { chosenOptionIds: [], notes: "Whichever is cheaper", submittedAt: null },
  });
  expect(addQuestionResponseToComposer(threadRef, noteOnly)).toBe(true);
  expect(records()).toEqual([
    expect.objectContaining({ kind: "artifact-answer", questionId: "Q1", choice: "" }),
  ]);
  expect(harness.dropped).toEqual(["Q1"]);
});

it("stages nothing for a question without a draft", () => {
  expect(addQuestionResponseToComposer(threadRef, question({ answer: null }))).toBe(false);
  expect(records()).toEqual([]);
});

it("rewrites a staged answer to the edit that saved before the message sends", async () => {
  stage(question());
  const edited = question({
    answer: { chosenOptionIds: ["memory"], notes: "Smaller", submittedAt: null, draftRevision: 2 },
  });
  harness.flushes.set("Q1", { saved: { revision: 5, questions: [edited] } });
  await expect(
    settleComposerQuestionAnswers(threadRef, { revision: 4, questions: [question()] }),
  ).resolves.toBeNull();
  expect(harness.flushed).toEqual(["Q1"]);
  expect(records()).toEqual([
    expect.objectContaining({ questionId: "Q1", choice: "Memory", note: "Smaller" }),
  ]);
});

it("stops the send and keeps the chip when a staged answer's edit did not save", async () => {
  stage(question());
  harness.flushes.set("Q1", null);
  await expect(
    settleComposerQuestionAnswers(threadRef, { revision: 4, questions: [question()] }),
  ).resolves.toBe("Q1 is not saved. Try again once the connection is back.");
  expect(records()).toHaveLength(1);
});

it("stops the send when a staged answer's question closed on another device", async () => {
  stage(question());
  await expect(
    settleComposerQuestionAnswers(threadRef, {
      revision: 6,
      questions: [question({ state: "answered" })],
    }),
  ).resolves.toBe("Q1 no longer takes its answer. Change or remove the chip, then send again.");
});

it("sends a staged answer to a question deferred on another device, as saved", async () => {
  stage(question());
  await expect(
    settleComposerQuestionAnswers(threadRef, {
      revision: 6,
      questions: [question({ state: "deferred" })],
    }),
  ).resolves.toBeNull();
  expect(records()).toEqual([expect.objectContaining({ questionId: "Q1", choice: "Redis" })]);
});

it("saves nothing when the message stages no answers", async () => {
  await expect(settleComposerQuestionAnswers(threadRef, null)).resolves.toBeNull();
  expect(harness.flushed).toEqual([]);
});

it("edits, discusses, sends and removes local Q3 without changing another thread's Q3", async () => {
  const local = question({ id: "Q3" });
  const edited = question({
    id: "Q3",
    answer: { chosenOptionIds: ["memory"], notes: "Smaller", submittedAt: null, draftRevision: 2 },
  });
  const foreign = threadQuestionAnswerRecord("other-chat", local)!;
  const answer = threadQuestionAnswerRecord(threadRef.threadId, local)!;
  const discussion = threadQuestionDiscussRecord(threadRef.threadId, edited)!;
  harness.draft = {
    text: formatComposerContextReference(foreign),
    context: { version: 1, records: [foreign] },
  };

  expect(useQuestionsInComposer(threadRef).size).toBe(0);
  expect(questionAnswersInComposer(threadRef).size).toBe(0);
  await expect(settleComposerQuestionAnswers(threadRef, null)).resolves.toBeNull();
  expect(harness.flushed).toEqual([]);

  addQuestionRecordsToComposer(threadRef, [answer]);
  expect(records()).toEqual([foreign, answer]);
  addQuestionRecordToComposer(threadRef, discussion);
  expect(records()).toEqual([foreign, discussion]);
  expect(useQuestionsInComposer(threadRef).get("Q3")).toBe("discuss");
  expect(questionAnswersInComposer(threadRef).size).toBe(0);

  expect(addQuestionResponseToComposer(threadRef, local)).toBe(true);
  expect(records()).toEqual([foreign, answer]);
  expect(questionAnswersInComposer(threadRef)).toEqual(new Set(["Q3"]));
  harness.flushes.set("Q3", { saved: { revision: 5, questions: [edited] } });
  await expect(settleComposerQuestionAnswers(threadRef, null)).resolves.toBeNull();
  expect(harness.flushed).toEqual(["Q3"]);
  expect(records()).toEqual([foreign, threadQuestionAnswerRecord(threadRef.threadId, edited)]);

  removeQuestionResponseFromComposer(threadRef, "Q3");
  expect(records()).toEqual([foreign]);
});
