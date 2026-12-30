import { THREAD_QUESTIONS_REFRESH_REQUEST, type ThreadQuestion } from "@weave/contracts";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "@weave/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  isThreadQuestionRecord,
  nextThreadQuestionImageNumber,
  sectionThreadQuestions,
  questionCorrectionChains,
  questionComposerDisplayRef,
  sentAnswerChosenOptionIds,
  syncComposerQuestionAnswers,
  composerQuestionAnswer,
  composerQuestionAnswersForSend,
  threadQuestionChipLabel,
  threadQuestionAnswerRecord,
  threadQuestionCounts,
  threadQuestionDiscussRecord,
  threadQuestionImageMarker,
  threadQuestionImageMarkerNumbers,
  threadQuestionImageName,
  threadQuestionImageNumber,
  threadQuestionImagesWithoutMarkers,
  threadQuestionMarkersDroppedByChip,
  threadQuestionsInComposer,
  threadQuestionNoteWithoutImageMarkers,
  withoutThreadQuestionImageMarkers,
  threadQuestionReplaced,
  threadQuestionStatus,
  withQuestionsRefreshRequest,
  withComposerQuestionAnswer,
  withScopedComposerQuestionAnswer,
  withoutComposerQuestionAnswer,
  withoutThreadQuestionRecords,
} from "./threadQuestions.ts";

const question = (
  id: string,
  state: ThreadQuestion["state"],
  extra: Partial<ThreadQuestion> = {},
): ThreadQuestion => ({
  id,
  prompt: `Prompt ${id}`,
  options: [
    { id: "a", label: "Alpha", description: "" },
    { id: "b", label: "Beta", description: "" },
  ],
  recommendedOptionIds: [],
  multiSelect: false,
  state,
  createdAt: "2026-09-04T12:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  ...extra,
});
const draft = (chosenOptionIds: string[], notes = "", draftRevision = 1) => ({
  chosenOptionIds,
  notes,
  submittedAt: null,
  draftRevision,
});
const sentIn = "message-1" as ThreadQuestion["sentInMessageId"];

describe("thread questions", () => {
  it("groups submitted corrections in order and leaves ordinary or broken replacements visible", () => {
    const answer = { ...draft(["a"]), submittedAt: "2026-09-04T12:00:00.000Z" };
    const original = question("Q1", "replaced", { answer, answeredBy: "user", replacedBy: "Q2" });
    const prior = { ...original, id: "Q2", answeredBy: "agent" as const, replacedBy: "Q3" };
    const latest = { ...prior, id: "Q3", state: "answered" as const, replacedBy: null };
    const ordinary = question("Q4", "replaced", { answer: draft(["a"]), replacedBy: "Q3" });
    const broken = { ...original, id: "Q5", replacedBy: "Q6" };
    const cycle = { ...original, id: "Q7", replacedBy: "Q7" };
    const chains = questionCorrectionChains([latest, ordinary, prior, broken, cycle, original]);
    expect([...chains.keys()]).toEqual(["Q1", "Q2", "Q3"]);
    expect(chains.get("Q3")).toEqual({ latest, prior: [original, prior] });
    expect(
      questionCorrectionChains([
        original,
        { ...latest, id: "Q2", state: "open", answer: null, answeredBy: null },
      ]).get("Q1")?.latest.state,
    ).toBe("open");
  });

  it("sections waiting and deferred in asked order and closed newest first", () => {
    const sections = sectionThreadQuestions([
      question("Q1", "answered", { closedAt: "2026-09-04T12:01:00.000Z" }),
      question("Q2", "open"),
      question("Q3", "deferred"),
      question("Q4", "withdrawn", { closedAt: "2026-09-04T12:05:00.000Z" }),
      question("Q5", "open"),
      question("Q6", "replaced", { closedAt: "2026-09-04T12:03:00.000Z" }),
    ]);
    expect({
      waiting: sections.waiting.map((entry) => entry.id),
      deferred: sections.deferred.map((entry) => entry.id),
      closed: sections.closed.map((entry) => entry.id),
    }).toEqual({ waiting: ["Q2", "Q5"], deferred: ["Q3"], closed: ["Q4", "Q6", "Q1"] });
  });

  it("counts only open questions as waiting and only unsent choices or notes as drafts", () => {
    expect(
      threadQuestionCounts([
        question("Q1", "open", { answer: draft(["a"]) }),
        question("Q2", "open", { answer: draft([], "  ") }),
        question("Q3", "deferred", { answer: draft([], "later") }),
        question("Q4", "answered", { answer: draft(["b"]) }),
        question("Q5", "open", {
          answer: { ...draft(["a"]), submittedAt: "2026-09-04T12:00:00.000Z" },
        }),
        question("Q6", "open", { answer: draft(["a"]), sentInMessageId: sentIn }),
        question("Q7", "deferred", { answer: draft(["b"]), sentInMessageId: sentIn }),
        // Answerable on its card, but the agent withdrew it, so it neither waits nor counts.
        question("Q8", "withdrawn", { answer: draft(["a"]) }),
      ]),
    ).toEqual({ waiting: 3, deferred: 1, drafted: 2 });
  });

  it("names where each answer or comment is", () => {
    const discussedIn = "message-2" as ThreadQuestion["discussedInMessageId"];
    const cases: Array<[ThreadQuestion, "answer" | "discuss" | undefined, string]> = [
      [question("Q1", "open"), undefined, "open"],
      [question("Q1", "open"), "answer", "open"],
      [question("Q1", "deferred"), undefined, "deferred"],
      [question("Q1", "open", { answer: draft([], " ") }), "answer", "open"],
      [question("Q1", "open", { answer: draft(["a"]) }), undefined, "drafted"],
      // A snoozed question keeps its draft but reads as snoozed.
      [question("Q1", "deferred", { answer: draft([], "later") }), undefined, "deferred"],
      [question("Q1", "open", { answer: draft(["a"]) }), "answer", "in-composer"],
      [question("Q1", "open", { answer: draft(["a"], "why") }), "discuss", "comment-in-composer"],
      [question("Q1", "open", { answer: draft(["a"]), sentInMessageId: sentIn }), "answer", "sent"],
      // A sent comment outranks the choice it left behind as a draft.
      [
        question("Q1", "open", { answer: draft(["a"]), discussedInMessageId: discussedIn }),
        undefined,
        "discussing",
      ],
      [
        question("Q1", "open", { answer: draft([], "why"), discussedInMessageId: discussedIn }),
        undefined,
        "discussing",
      ],
      // An answer the agent reopened to reply to keeps its choice and note as a draft.
      [
        question("Q1", "open", { answer: draft(["a"], "why"), discussedInMessageId: discussedIn }),
        undefined,
        "discussing",
      ],
      [
        question("Q1", "open", { answer: draft(["a"]), discussedInMessageId: discussedIn }),
        "answer",
        "in-composer",
      ],
      [
        question("Q1", "open", { answer: draft([], "more"), discussedInMessageId: discussedIn }),
        "discuss",
        "comment-in-composer",
      ],
      [
        question("Q1", "open", {
          answer: draft(["a"]),
          discussedInMessageId: discussedIn,
          sentInMessageId: sentIn,
        }),
        undefined,
        "sent",
      ],
      [
        question("Q1", "answered", { answeredBy: "user", sentInMessageId: sentIn }),
        undefined,
        "received",
      ],
      [question("Q1", "answered", { answeredBy: "agent" }), undefined, "recorded"],
      [
        question("Q1", "withdrawn", { userChangedAt: "2026-09-04T12:06:00.000Z" }),
        undefined,
        "dismissed",
      ],
      [question("Q1", "withdrawn"), undefined, "withdrawn"],
      [question("Q1", "withdrawn", { answer: draft(["a"]) }), "answer", "in-composer"],
      [
        question("Q1", "withdrawn", { answer: draft(["a"]), sentInMessageId: sentIn }),
        undefined,
        "sent",
      ],
      [question("Q1", "replaced", { discussedInMessageId: discussedIn }), undefined, "replaced"],
    ];
    for (const [entry, inComposer, status] of cases)
      expect([entry.state, inComposer, threadQuestionStatus(entry, inComposer)]).toEqual([
        entry.state,
        inComposer,
        status,
      ]);
  });

  it("adds the refresh request after what the composer holds, once", () => {
    expect(withQuestionsRefreshRequest("")).toBe(THREAD_QUESTIONS_REFRESH_REQUEST);
    const added = withQuestionsRefreshRequest("Also rename the flag.\n");
    expect(added).toBe(`Also rename the flag.\n\n${THREAD_QUESTIONS_REFRESH_REQUEST}`);
    expect(withQuestionsRefreshRequest(added)).toBe(added);
  });

  it("finds the question a replacement replaced", () => {
    const questions = [
      question("Q1", "replaced", { replacedBy: "Q2" }),
      question("Q2", "replaced", { replacedBy: "Q3" }),
      question("Q3", "open"),
    ];
    expect(
      ["Q1", "Q2", "Q3"].map((id) => threadQuestionReplaced(questions, id)?.id ?? null),
    ).toEqual([null, "Q1", "Q2"]);
  });

  it("builds a composer answer only from a draft, with one context id per question", () => {
    expect(threadQuestionAnswerRecord("t1", question("Q1", "open"))).toBeNull();
    expect(
      threadQuestionAnswerRecord(
        "t1",
        question("Q1", "open", { answer: draft(["a"]), sentInMessageId: sentIn }),
      ),
    ).toBeNull();
    const first = threadQuestionAnswerRecord(
      "t1",
      question("Q1", "open", { answer: draft(["a"]) }),
    );
    const edited = threadQuestionAnswerRecord(
      "t1",
      question("Q1", "open", { answer: draft(["b"], "why", 4) }),
    );
    expect(first).toMatchObject({
      kind: "artifact-answer",
      artifactId: "thread-questions",
      questionId: "Q1",
      answerRevision: 1,
      label: "Q1: Prompt Q1",
      question: "Prompt Q1",
      choice: "Alpha",
      note: "",
    });
    expect(edited).toMatchObject({ answerRevision: 4, choice: "Beta", note: "why" });
    expect(edited?.contextId).toBe(first?.contextId);
    expect(
      threadQuestionAnswerRecord("t2", question("Q1", "open", { answer: draft(["a"]) }))?.contextId,
    ).not.toBe(first?.contextId);
  });

  it("marks the options a sent answer chose, and none when a label holds the separator", () => {
    const options = [
      { id: "a", label: "Alpha", description: "" },
      { id: "b", label: "Beta", description: "" },
      { id: "c", label: "Gamma", description: "" },
    ];
    const asked = (answer: ThreadQuestion["answer"] = null, extra: Partial<ThreadQuestion> = {}) =>
      question("Q1", "answered", { options, multiSelect: true, answer, ...extra });
    const sent = (chosenOptionIds: string[]) => ({
      answerRevision: 1,
      choice: threadQuestionAnswerRecord(
        "t1",
        question("Q1", "open", { options, multiSelect: true, answer: draft(chosenOptionIds) }),
      )!.choice,
    });
    for (const chosen of [["a"], ["b", "c"], ["a", "b", "c"]])
      expect(sentAnswerChosenOptionIds(asked(), sent(chosen))).toEqual(chosen);
    for (const choice of ["", "Delta"])
      expect(sentAnswerChosenOptionIds(asked(), { answerRevision: 1, choice })).toEqual([]);

    const ambiguous = [
      { id: "yes", label: "Yes", description: "" },
      { id: "later", label: "later", description: "" },
      { id: "both", label: "Yes, later", description: "" },
    ];
    const record = { answerRevision: 4, choice: "Yes, later" };
    expect(sentAnswerChosenOptionIds(asked(null, { options: ambiguous }), record)).toEqual([]);
    // The stored answer settles it when this message sent it, by message or by draft revision.
    const stored = draft(["both"], "", 4);
    expect(sentAnswerChosenOptionIds(asked(stored, { options: ambiguous }), record)).toEqual([
      "both",
    ]);
    expect(
      sentAnswerChosenOptionIds(
        asked({ ...stored, draftRevision: 9 }, { options: ambiguous, sentInMessageId: sentIn }),
        { ...record, messageId: "message-1" },
      ),
    ).toEqual(["both"]);
    // A later answer, sent by another message, is not this message's choice.
    expect(
      sentAnswerChosenOptionIds(
        asked(draft(["yes"], "", 9), { options: ambiguous, sentInMessageId: sentIn }),
        { ...record, messageId: "message-0" },
      ),
    ).toEqual([]);
  });

  it("reads a choice among many options without searching their combinations", () => {
    // Every subset of these options is a partial reading of the choice, and none is complete.
    const options = Array.from({ length: 60 }, (_, index) => ({
      id: `o${index}`,
      label: "Same",
      description: "",
    }));
    const choice = [...Array.from({ length: 30 }, () => "Same"), "Other"].join(", ");
    expect(
      sentAnswerChosenOptionIds(question("Q1", "answered", { options, multiSelect: true }), {
        answerRevision: 1,
        choice,
      }),
    ).toHaveLength(60);
  });

  it("keeps composer answers in step with their questions", () => {
    const drafted = question("Q1", "open", { answer: draft(["a"]) });
    const record = threadQuestionAnswerRecord("t1", drafted)!;
    const other = { ...record, artifactId: "artifact-1", contextId: record.contextId };
    const snapshot = (revision: number, ...questions: ThreadQuestion[]) => ({
      revision,
      questions,
    });
    expect(syncComposerQuestionAnswers("t1", [record, other], snapshot(1, drafted))).toBeNull();
    // A newer draft: the chip follows it in place.
    const moved = question("Q1", "open", { answer: draft(["b"], "", 3) });
    const forwarded = threadQuestionAnswerRecord("t2", drafted)!;
    expect(syncComposerQuestionAnswers("t1", [record, forwarded], snapshot(3, moved))).toEqual([
      threadQuestionAnswerRecord("t1", moved),
      forwarded,
    ]);
    // Closed or sent in any snapshot: the chip leaves, unless kept to say so; an artifact answer
    // stays either way.
    for (const gone of [
      question("Q1", "withdrawn", {
        answer: draft(["a"]),
        userChangedAt: "2026-09-04T12:06:00.000Z",
      }),
      question("Q1", "replaced", { answer: draft(["a"]) }),
      question("Q1", "answered", { answer: draft(["a"]), answeredBy: "agent" }),
      question("Q1", "open", { answer: draft(["a"]), sentInMessageId: sentIn }),
    ]) {
      expect(syncComposerQuestionAnswers("t1", [record, other], snapshot(1, gone))).toEqual([
        other,
      ]);
      expect(
        syncComposerQuestionAnswers("t1", [record, other], snapshot(1, gone), {
          keepAnswers: true,
        }),
      ).toBeNull();
    }
    // The agent received this very answer, so its chip can only be one an ended browser brought back.
    const received = question("Q1", "answered", {
      answer: draft(["a"]),
      answeredBy: "user",
      sentInMessageId: sentIn,
    });
    expect(
      syncComposerQuestionAnswers("t1", [record, other], snapshot(1, received), {
        keepAnswers: true,
      }),
    ).toEqual([other]);
    // The agent withdrew it: still answerable, so the chip stays.
    expect(
      syncComposerQuestionAnswers(
        "t1",
        [record, other],
        snapshot(1, question("Q1", "withdrawn", { answer: draft(["a"]) })),
      ),
    ).toBeNull();
    // A draft cleared in a snapshot at least as new as the chip removes it, unless kept, as the
    // web composer keeps it so unticking the only pick leaves the chip and its popover open.
    const cleared = question("Q1", "open", { answer: draft([], "", 2) });
    expect(syncComposerQuestionAnswers("t1", [record, other], snapshot(2, cleared))).toEqual([
      other,
    ]);
    expect(
      syncComposerQuestionAnswers("t1", [record, other], snapshot(2, cleared), {
        keepAnswers: true,
      }),
    ).toBeNull();
  });

  it("lets no older snapshot from another tile change a chip", () => {
    const newer = threadQuestionAnswerRecord(
      "t1",
      question("Q1", "open", { answer: draft(["b"], "", 5) }),
    )!;
    const older = question("Q1", "open", { answer: draft(["a"], "", 3) });
    expect(
      syncComposerQuestionAnswers("t1", [newer], { revision: 3, questions: [older] }),
    ).toBeNull();
    const notYetDrafted = question("Q1", "open");
    expect(
      syncComposerQuestionAnswers("t1", [newer], { revision: 4, questions: [notYetDrafted] }),
    ).toBeNull();
    // A snapshot from before the question existed.
    expect(syncComposerQuestionAnswers("t1", [newer], { revision: 1, questions: [] })).toBeNull();
    // Draft A was sent and cancelled, then draft B chipped; a stale snapshot still shows A sent.
    const staleSent = question("Q1", "open", {
      answer: draft(["a"], "", 3),
      sentInMessageId: sentIn,
    });
    expect(
      syncComposerQuestionAnswers("t1", [newer], { revision: 3, questions: [staleSent] }),
    ).toBeNull();
    // From before the question was reopened and redrafted, when it was still answered.
    const staleAnswered = question("Q1", "answered", {
      answer: draft(["a"], "", 3),
      answeredBy: "user",
    });
    expect(
      syncComposerQuestionAnswers("t1", [newer], { revision: 4, questions: [staleAnswered] }),
    ).toBeNull();
  });

  it("takes every question chip out of the composer and leaves other answers", () => {
    const answer = threadQuestionAnswerRecord(
      "t1",
      question("Q1", "open", { answer: draft(["a"], "hm") }),
    )!;
    const discuss = threadQuestionDiscussRecord(
      "t1",
      question("Q2", "open", { answer: draft([], "why?") }),
    )!;
    const artifact = { ...answer, artifactId: "artifact-1", questionId: "q-1" };
    expect(withoutThreadQuestionRecords([answer, artifact, discuss])).toEqual([artifact]);
    expect(withoutThreadQuestionRecords([artifact])).toBeNull();
  });

  it("adds, replaces and removes one question's composer answer", () => {
    const first = threadQuestionAnswerRecord(
      "t1",
      question("Q1", "open", { answer: draft(["a"]) }),
    )!;
    const second = threadQuestionAnswerRecord(
      "t1",
      question("Q2", "open", { answer: draft(["b"]) }),
    )!;
    const replaced = { ...first, choice: "Beta", answerRevision: 2 };
    const forwarded = threadQuestionAnswerRecord(
      "t2",
      question("Q1", "open", { answer: draft(["b"]) }),
    )!;
    expect(withScopedComposerQuestionAnswer([forwarded], first, "t1")).toEqual([forwarded, first]);
    expect(withoutComposerQuestionAnswer([forwarded, first], "Q1", "t1")).toEqual([forwarded]);
    expect([...threadQuestionsInComposer([forwarded], "t1")]).toEqual([]);
    expect(withComposerQuestionAnswer([first], second)).toEqual([first, second]);
    expect(withComposerQuestionAnswer([first, second], replaced)).toEqual([replaced, second]);
    expect(withoutComposerQuestionAnswer([first, second], "Q1")).toEqual([second]);
    expect(withoutComposerQuestionAnswer([first], "Q9")).toEqual([first]);
    const artifact = { ...first, artifactId: "artifact-1", questionId: "Q7" };
    expect([...threadQuestionsInComposer([first, second, artifact])]).toEqual([
      ["Q1", "answer"],
      ["Q2", "answer"],
    ]);
  });

  it("holds an answer or a discussion for a question in the composer, never both", () => {
    const drafted = question("Q1", "open", { answer: draft(["a"], "why not b?") });
    const answer = threadQuestionAnswerRecord("t1", drafted)!;
    const discuss = threadQuestionDiscussRecord("t1", drafted)!;
    // The discussion carries the note alone, so the chosen option stays a draft.
    expect(discuss).toMatchObject({
      artifactId: "thread-question-comments",
      questionId: "Q1",
      label: "Q1 · discuss: Prompt Q1",
      choice: "",
      note: "why not b?",
    });
    expect(discuss.contextId).not.toBe(answer.contextId);
    const forwarded = threadQuestionDiscussRecord("other", drafted)!;
    expect(withScopedComposerQuestionAnswer([forwarded, answer], discuss, "t1")).toEqual([
      forwarded,
      discuss,
    ]);
    expect(
      syncComposerQuestionAnswers("t1", [forwarded], { revision: 2, questions: [] }),
    ).toBeNull();
    const withDiscuss = withComposerQuestionAnswer([answer], discuss);
    expect(withDiscuss).toEqual([discuss]);
    expect([...threadQuestionsInComposer(withDiscuss)]).toEqual([["Q1", "discuss"]]);
    expect(withComposerQuestionAnswer(withDiscuss, answer)).toEqual([answer]);
    expect(withoutComposerQuestionAnswer(withDiscuss, "Q1")).toEqual([]);
  });

  it("discusses only a waiting question with a note, and follows that note", () => {
    expect(
      threadQuestionDiscussRecord("t1", question("Q1", "open", { answer: draft(["a"]) })),
    ).toBeNull();
    expect(threadQuestionDiscussRecord("t1", question("Q1", "open"))).toBeNull();
    expect(
      threadQuestionDiscussRecord("t1", question("Q1", "answered", { answer: draft([], "hm") })),
    ).toBeNull();
    expect(
      threadQuestionDiscussRecord(
        "t1",
        question("Q1", "open", { answer: draft([], "hm"), sentInMessageId: sentIn }),
      ),
    ).toBeNull();
    const before = question("Q1", "deferred", { answer: draft([], "first") });
    const record = threadQuestionDiscussRecord("t1", before)!;
    const after = question("Q1", "deferred", { answer: draft([], "second", 4) });
    expect(
      syncComposerQuestionAnswers("t1", [record], { revision: 4, questions: [after] }),
    ).toEqual([threadQuestionDiscussRecord("t1", after)]);
    expect(
      syncComposerQuestionAnswers("t1", [record], {
        revision: 4,
        questions: [question("Q1", "deferred", { answer: draft([], " ", 4) })],
      }),
    ).toEqual([]);
    expect(threadQuestionStatus(after, undefined)).toBe("deferred");
    expect(threadQuestionStatus(after, "discuss")).toBe("comment-in-composer");
  });

  it("labels a reopened note-only answer by its original question without changing its identity", () => {
    const answer = { ...draft([], "Earlier answer"), submittedAt: "2026-09-04T12:00:00.000Z" };
    const original = question("Q1", "replaced", { answer, answeredBy: "user", replacedBy: "Q2" });
    const prior = { ...original, id: "Q2", replacedBy: "Q3" };
    const latest = question("Q3", "open", {
      prompt: original.prompt,
      answer: draft([], "New answer"),
    });
    const questions = [latest, prior, original];
    const record = threadQuestionAnswerRecord("t1", latest)!;
    const ref = questionComposerDisplayRef(record.questionId, questions);

    expect(ref).toBe("Q1");
    expect(
      threadQuestionChipLabel(record, composerQuestionAnswer("t1", record, questions), ref),
    ).toEqual({ text: "Q1 · Prompt Q1 · New answer", note: false });
    expect(record.questionId).toBe("Q3");

    const discussion = threadQuestionDiscussRecord("t1", latest)!;
    const workspace = { revision: 5, questions };
    expect(syncComposerQuestionAnswers("t1", [record, discussion], workspace)).toEqual([
      { ...record, label: "Q1: Prompt Q1" },
      { ...discussion, label: "Q1 · discuss: Prompt Q1" },
    ]);
    const sent = composerQuestionAnswersForSend("t1", [record], workspace);
    expect(sent).toEqual({
      records: [{ ...record, label: "Q1: Prompt Q1" }],
      closed: [],
    });
    expect(threadQuestionChipLabel(sent.records[0]!, null)?.text).toMatch(/^Q1 ·/u);
    const provider = projectComposerContextForProvider({
      text: formatComposerContextReference(sent.records[0]!),
      records: sent.records,
    });
    expect(provider).toContain("Q1: Prompt Q1");
    expect(provider).toContain(
      "question Q3 (shown to the user as Q1, question_update id=Q3): Prompt Q1",
    );
  });

  it("labels an answer chip with its question's live picks by their text and a note glyph", () => {
    const options = ["Lint", "Type check", "Unit tests", "Migration dry run"].map((label, i) => ({
      id: `o${i}`,
      label,
      description: "",
    }));
    const asked = (answer: ReturnType<typeof draft>) =>
      question("Q1", "open", { prompt: "Which checks should block a merge?", options, answer });
    // The record was staged with an older draft; the label follows the question, not the copy.
    const record = threadQuestionAnswerRecord("t1", asked(draft(["o0"])))!;
    const label = (live: ThreadQuestion) =>
      threadQuestionChipLabel(record, composerQuestionAnswer("t1", record, [live]));
    expect(label(asked(draft(["o3", "o0", "o2"], "Keep e2e advisory", 3)))).toEqual({
      text: "Q1 · Which checks should block a… · Lint, Unit tests, Migration…",
      note: true,
    });
    expect(label(asked(draft(["o1"], " ", 3)))).toEqual({
      text: "Q1 · Which checks should block a… · Type check",
      note: false,
    });
    expect(label(asked(draft([], "Block on\nlint, and leave the rest advisory", 3)))).toEqual({
      text: "Q1 · Which checks should block a… · Block on lint, and leave…",
      note: false,
    });
    // An image has no words to show.
    expect(label(asked(draft([], "[Q1 image 1]", 3)))?.text).toMatch(/ · note only$/u);
    expect(label(asked(draft([], "Like this: [Q1 image 1]", 3)))?.text).toMatch(/ · Like this:$/u);
    expect(label(asked(draft([], "", 3)))).toEqual({
      text: "Q1 · Which checks should block a… · no answer yet",
      note: false,
    });
    expect(
      label(question("Q1", "answered", { prompt: "Which checks should block a merge?" })),
    ).toEqual({ text: "Q1 · Which checks should block a… · no longer waiting", note: false });
  });

  it("labels a sent answer by what its message carries and a discussion as discuss", () => {
    const sent = question("Q2", "open", {
      prompt: "Retry policy?",
      answer: draft(["b"], "why", 2),
      sentInMessageId: sentIn,
    });
    const record = {
      ...threadQuestionAnswerRecord("t1", { ...sent, sentInMessageId: undefined })!,
    };
    expect(threadQuestionChipLabel(record, composerQuestionAnswer("t1", record, [sent]))).toEqual({
      text: "Q2 · Retry policy? · Beta",
      note: true,
    });
    const discuss = threadQuestionDiscussRecord(
      "t1",
      question("Q3", "open", {
        prompt: "Should the CSV export run on a schedule?",
        answer: draft([], "double storage"),
      }),
    )!;
    expect(threadQuestionChipLabel(discuss, null)).toEqual({
      text: "Q3 · Should the CSV export run… · discuss",
      note: true,
    });
    expect(threadQuestionChipLabel({ ...record, artifactId: "artifact-1" }, null)).toBeNull();
  });

  it("names a sent answer's options by its text when the question is not known", () => {
    const record = threadQuestionAnswerRecord(
      "t1",
      question("Q2", "open", { prompt: "Retry policy?", answer: draft(["a", "b"], "why", 2) }),
    )!;
    expect(threadQuestionChipLabel(record, null)).toEqual({
      text: "Q2 · Retry policy? · Alpha, Beta",
      note: true,
    });
    expect(
      threadQuestionChipLabel({ ...record, choice: "Retry three times with backoff" }, null),
    ).toEqual({ text: "Q2 · Retry policy? · Retry three times with…", note: true });
    for (const choice of [
      "Lint, Unit tests, Typechecking",
      "Lint; Unit tests; Typechecking",
      "Lint: Unit tests: Typechecking",
      "Lint · Unit tests · Typechecking",
    ])
      expect(threadQuestionChipLabel({ ...record, choice }, null)?.text).toMatch(
        /^Q2 · Retry policy\? · Lint[,;:]? (· )?Unit tests…$/u,
      );
    expect(threadQuestionChipLabel({ ...record, choice: "" }, { status: "unknown" })).toEqual({
      text: "Q2 · Retry policy? · why",
      note: false,
    });
    expect(threadQuestionChipLabel({ ...record, choice: "", note: " " }, null)).toEqual({
      text: "Q2 · Retry policy?",
      note: false,
    });
  });

  it("knows a chip's question only in its own thread once the questions are loaded", () => {
    const drafted = question("Q1", "open", { answer: draft(["a"]) });
    const record = threadQuestionAnswerRecord("t1", drafted)!;
    expect(composerQuestionAnswer("t1", record, null)).toEqual({ status: "unknown" });
    expect(composerQuestionAnswer("t2", record, [drafted])).toEqual({ status: "unknown" });
    expect(composerQuestionAnswer("t1", record, [])).toEqual({ status: "closed", question: null });
    expect(composerQuestionAnswer("t1", record, [drafted])?.status).toBe("draft");
    // The agent withdrawing a question leaves it answerable; the user dismissing it closes it.
    const withdrawn = question("Q1", "withdrawn", { answer: draft(["a"]) });
    expect(composerQuestionAnswer("t1", record, [withdrawn])?.status).toBe("draft");
    const dismissed = { ...withdrawn, userChangedAt: "2026-09-04T12:05:00.000Z" };
    expect(composerQuestionAnswer("t1", record, [dismissed])?.status).toBe("closed");
    expect(
      composerQuestionAnswer("t1", record, [question("Q1", "replaced", { replacedBy: "Q2" })])
        ?.status,
    ).toBe("closed");
  });

  it("sends each answer chip as its question's current draft in the Answer button's shape", () => {
    const staged = question("Q1", "open", { answer: draft(["a"], "first", 1) });
    const record = threadQuestionAnswerRecord("t1", staged)!;
    const edited = question("Q1", "open", { answer: draft(["b"], "second", 5) });
    expect(
      composerQuestionAnswersForSend("t1", [record], { revision: 5, questions: [edited] }),
    ).toEqual({ records: [threadQuestionAnswerRecord("t1", edited)], closed: [] });
    expect(threadQuestionAnswerRecord("t1", edited)).toMatchObject({
      choice: "Beta",
      note: "second",
      answerRevision: 5,
    });
  });

  it("keeps a closed, sent or emptied question's chip out of the message", () => {
    const record = threadQuestionAnswerRecord(
      "t1",
      question("Q1", "open", { answer: draft(["a"]) }),
    )!;
    const other = { ...record, contextId: "other" as typeof record.contextId, questionId: "Q9" };
    for (const now of [
      question("Q1", "answered", { answer: draft(["a"], "", 2) }),
      question("Q1", "replaced", { replacedBy: "Q2" }),
      question("Q1", "open", { answer: draft(["a"], "", 2), sentInMessageId: sentIn }),
      question("Q1", "open", { answer: draft([], " ", 2) }),
    ])
      expect(
        composerQuestionAnswersForSend("t1", [record, other], { revision: 2, questions: [now] }),
      ).toEqual({ records: [other], closed: ["Q1"] });
    // Without the questions, or with an older snapshot, the chip goes as staged.
    expect(composerQuestionAnswersForSend("t1", [record], null)).toEqual({
      records: [record],
      closed: [],
    });
    expect(composerQuestionAnswersForSend("t1", [record], { revision: 0, questions: [] })).toEqual({
      records: [record],
      closed: [],
    });
  });

  it("pairs a question's pasted images with the markers in its note", () => {
    expect(threadQuestionImageMarker("Q1", 2)).toBe("[Q1 image 2]");
    expect(threadQuestionImageName("Q1", 2, "png")).toBe("Q1-image-2.png");
    expect(threadQuestionImageNumber("Q1", "Q1-image-2.png")).toBe(2);
    // Another question's image, or a name that only starts the same way, is not this one's.
    expect(threadQuestionImageNumber("Q1", "Q12-image-2.png")).toBeNull();
    expect(threadQuestionImageNumber("Q1", "image.png")).toBeNull();
    expect([
      ...threadQuestionImageMarkerNumbers("Q1", "see [Q1 image 1] and [Q1 image 3], [Q12 image 2]"),
    ]).toEqual([1, 3]);
  });

  it("deletes a marker in whatever spelling counts as that image", () => {
    const note = "like [Q1 image 01] and [Q1 image 2], not [Q12 image 1]";
    expect([...threadQuestionImageMarkerNumbers("Q1", note)]).toEqual([1, 2]);
    expect(withoutThreadQuestionImageMarkers("Q1", note, new Set([1]))).toBe(
      "like and [Q1 image 2], not [Q12 image 1]",
    );
    expect(withoutThreadQuestionImageMarkers("Q1", "[Q1 image 1] [Q1 image 2]", new Set([1]))).toBe(
      "[Q1 image 2]",
    );
    expect(
      withoutThreadQuestionImageMarkers("Q1", "[Q1 image 1] [Q1 image 2]", new Set([1, 2])),
    ).toBe("");
  });

  it("shows a note without any of its question's image markers", () => {
    expect(
      threadQuestionNoteWithoutImageMarkers(
        "Q1",
        "Skip docs. [Q1 image 1]\n[Q1 image 2] see [Q12 image 1]",
      ),
    ).toBe("Skip docs.\nsee [Q12 image 1]");
    expect(threadQuestionNoteWithoutImageMarkers("Q1", "no images")).toBe("no images");
  });

  it("drops from the note only markers the chip lost whose image is gone", () => {
    const note = "[Q1 image 1] [Q1 image 2] [Q1 image 3]";
    // Image 1 left the message; image 2 was pasted after staging and is still held.
    expect([
      ...threadQuestionMarkersDroppedByChip("Q1", note, "[Q1 image 3]", [
        "Q1-image-2.png",
        "Q1-image-3.png",
      ]),
    ]).toEqual([1]);
    // On a device that holds none of the images, a chip carrying every marker drops nothing.
    expect([...threadQuestionMarkersDroppedByChip("Q1", note, note, [])]).toEqual([]);
  });

  it("numbers a new image past every held image and every marker still in the note", () => {
    expect(nextThreadQuestionImageNumber("Q1", [], "")).toBe(1);
    expect(nextThreadQuestionImageNumber("Q1", ["Q1-image-1.png", "Q2-image-7.png"], "")).toBe(2);
    expect(nextThreadQuestionImageNumber("Q1", ["Q1-image-1.png"], "[Q1 image 4]")).toBe(5);
  });

  it("finds the held images whose markers were deleted from the note", () => {
    const images = [
      { id: "one", name: "Q1-image-1.png" },
      { id: "two", name: "Q1-image-2.png" },
    ];
    expect(threadQuestionImagesWithoutMarkers("Q1", images, "[Q1 image 2] only")).toEqual(["one"]);
    expect(threadQuestionImagesWithoutMarkers("Q1", images, "[Q1 image 1][Q1 image 2]")).toEqual(
      [],
    );
  });

  it("tells question answers and comments from other artifacts' answers", () => {
    const answer = threadQuestionAnswerRecord(
      "t1",
      question("Q1", "open", { answer: draft(["a"], "") }),
    )!;
    expect(isThreadQuestionRecord(answer)).toBe(true);
    expect(isThreadQuestionRecord({ ...answer, artifactId: "rollout" })).toBe(false);
  });
});
