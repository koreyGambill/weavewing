import {
  ComposerContextId,
  MessageId,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  type ComposerContextRecord,
  type ListItem,
  type ThreadQuestion,
  type WaitingItemContextRecord,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  discussesStillWaiting,
  itemReferences,
  nextReferencePosition,
  qaPointers,
  questionPointers,
  trackedAnswerPointers,
  waitingItemDiscussRecord,
  discussNotesToTakeOff,
  waitingItemReferenceIndex,
  withDiscussNotes,
} from "./waitingItemReferences.ts";

const answer = (questionId: string, artifactId = THREAD_QUESTIONS_ARTIFACT_ID) =>
  ({
    version: 1,
    kind: "artifact-answer",
    contextId: ComposerContextId.make(`answer_${artifactId}_${questionId}`),
    label: questionId,
    artifactId,
    questionId,
    answerRevision: 1,
    title: questionId,
    artifactVersion: 1,
    question: `${questionId}?`,
    choice: "Yes",
    note: "",
  }) satisfies ComposerContextRecord;
const discuss = (itemKind: "question" | "qa" | "task", key: string) =>
  ({
    version: 1,
    kind: "waiting-item",
    contextId: ComposerContextId.make(`waiting-item_${itemKind}-${key.replace("/", "-")}`),
    label: `${key} · discuss`,
    itemKind,
    key,
    ref: key,
    title: key,
  }) satisfies ComposerContextRecord;
const message = (
  id: string,
  records: ReadonlyArray<ComposerContextRecord>,
  options: { role?: string; cite?: boolean } = {},
) => ({
  id: MessageId.make(id),
  role: options.role ?? "user",
  text: [
    "About these:",
    ...(options.cite === false
      ? []
      : records.map((record) => formatComposerContextReference(record))),
  ].join(" "),
  context: { records: [...records] },
});
const ids = (references: ReadonlyArray<{ readonly messageId: string }> | undefined) =>
  (references ?? []).map((reference) => reference.messageId);

it("cycles a tracked answer's asking message and delivered follow-ups in chat order", () => {
  const first = MessageId.make("ask");
  const followUp = MessageId.make("follow-up");
  const cropped = MessageId.make("earlier-follow-up");
  const at = "2026-10-01T00:00:00.000Z";
  const pointers = trackedAnswerPointers({
    askedInMessageId: first,
    followUps: [
      { messageId: cropped, at },
      { messageId: followUp, at },
    ],
  });
  const references = itemReferences({
    index: new Map(),
    item: { kind: "answer", answerId: "A1" },
    messageOrder: new Map([
      [first, 0],
      [followUp, 1],
    ]),
    pointers,
  });
  expect(ids(references)).toEqual([first, followUp]);
});

describe("waitingItemReferenceIndex", () => {
  it("collects answers, comments and Discuss references per item, oldest first", () => {
    const index = waitingItemReferenceIndex([
      message("m1", [answer("Q1", THREAD_QUESTION_COMMENTS_ARTIFACT_ID)]),
      message("m2", [discuss("question", "Q1"), discuss("qa", "landing/toast")]),
      message("m3", [answer("Q1"), discuss("task", "task-1")]),
    ]);
    expect(index.get("question:Q1")).toEqual([
      { messageId: "m1", target: "block" },
      { messageId: "m2", target: "message" },
      { messageId: "m3", target: "block" },
    ]);
    expect(ids(index.get("qa:landing/toast"))).toEqual(["m2"]);
    expect(ids(index.get("task:task-1"))).toEqual(["m3"]);
  });

  it("counts only user messages, only cited records, and each message once per item", () => {
    const index = waitingItemReferenceIndex([
      message("agent", [answer("Q1")], { role: "assistant" }),
      message("uncited", [answer("Q1")], { cite: false }),
      message("twice", [answer("Q1"), discuss("question", "Q1")]),
    ]);
    expect(index.get("question:Q1")).toEqual([{ messageId: "twice", target: "block" }]);
  });
});

describe("itemReferences", () => {
  const index = waitingItemReferenceIndex([message("m2", [discuss("task", "task-1")])]);
  const messageOrder = new Map([
    ["m1", 0],
    ["m2", 1],
    ["m3", 2],
  ]);

  it("adds the loaded messages an item names itself, in timeline order", () => {
    expect(
      ids(
        itemReferences({
          index,
          item: { kind: "task", taskId: "task-1" },
          messageOrder,
          pointers: [MessageId.make("m3"), MessageId.make("m1"), MessageId.make("m2")],
        }),
      ),
    ).toEqual(["m1", "m2", "m3"]);
  });

  it("finds a question answered in prose at the message the agent recorded it from", () => {
    expect(
      ids(
        itemReferences({
          index,
          item: { kind: "question", questionId: "Q2" },
          messageOrder,
          pointers: questionPointers({ settledFromMessageId: MessageId.make("m3") }),
        }),
      ),
    ).toEqual(["m3"]);
  });

  it("leaves out the message an agent recorded a QA outcome from, even when it is loaded", () => {
    // The reviewer's sequence: the agent confirmed the user's earlier approval during an unrelated
    // message, and a re-recorded landing time let the service name that message.
    expect(
      ids(
        itemReferences({
          index,
          item: { kind: "qa", landingId: "landing", changeId: "toast" },
          messageOrder,
          pointers: qaPointers({ messageId: MessageId.make("m3") } as const),
        }),
      ),
    ).toEqual([]);
    expect(qaPointers({ discussedMessageId: MessageId.make("m1") })).toEqual(["m1"]);
  });

  it("leaves out pointers to messages that are not loaded", () => {
    expect(
      ids(
        itemReferences({
          index,
          item: { kind: "qa", landingId: "landing", changeId: "toast" },
          messageOrder,
          pointers: [MessageId.make("older"), undefined],
        }),
      ),
    ).toEqual([]);
  });
});

describe("nextReferencePosition", () => {
  it("starts with the oldest, steps forward and wraps after the last", () => {
    expect(nextReferencePosition(null, 3)).toBe(0);
    expect(nextReferencePosition(0, 3)).toBe(1);
    expect(nextReferencePosition(1, 3)).toBe(2);
    expect(nextReferencePosition(2, 3)).toBe(0);
  });

  it("starts over when the list shrank past the one shown", () => {
    expect(nextReferencePosition(4, 2)).toBe(0);
  });
});

describe("discussesStillWaiting", () => {
  const reference = (itemKind: WaitingItemContextRecord["itemKind"], key: string) =>
    waitingItemDiscussRecord({ itemKind, key, ref: key, title: key });
  const question = (id: string, patch: Partial<ThreadQuestion> = {}) =>
    ({ id, state: "open", ...patch }) as ThreadQuestion;
  const task = (id: string, patch: Partial<ListItem> = {}) =>
    ({ id, owner: "you", state: "open", ...patch }) as ListItem;

  it("drops references to questions and tasks that no longer wait, and keeps QA", () => {
    const records = [
      reference("question", "Q1"),
      reference("question", "Q2"),
      reference("question", "Q3"),
      reference("task", "t1"),
      reference("task", "t2"),
      reference("qa", "landing/change"),
    ];
    expect(
      discussesStillWaiting(records, {
        questions: [
          question("Q1", { state: "deferred" }),
          question("Q2", { state: "answered" }),
          question("Q3", { sentInMessageId: MessageId.make("m") }),
        ],
        items: [task("t1"), task("t2", { state: "done" })],
      })?.map((record) => record.key),
    ).toEqual(["Q1", "t1", "landing/change"]);
    expect(
      discussesStillWaiting([reference("task", "t1")], { questions: [], items: [task("t1")] }),
    ).toBeNull();
  });
});

describe("withDiscussNotes", () => {
  const draft = (id: string, notes: string) => ({
    id,
    answer: { chosenOptionIds: [], notes, submittedAt: null },
  });

  it("gives each question reference its card's note at send time, the unsaved edit first", () => {
    const records = [
      discuss("question", "Q1"),
      discuss("question", "Q2"),
      { ...discuss("question", "Q3"), note: "sent before" },
      discuss("question", "Q4"),
      discuss("task", "t1"),
      answer("Q5"),
    ];
    const sent = withDiscussNotes(records, {
      questions: [draft("Q1", "saved note"), draft("Q2", "saved"), draft("Q3", "  ")],
      pendingNote: (id) => (id === "Q2" ? "typed after Discuss" : undefined),
    });
    expect(sent.map((record) => ("note" in record ? record.note : undefined))).toEqual([
      "saved note",
      "typed after Discuss",
      // A blank note, or a question with no draft, sends none, even after an earlier send did.
      undefined,
      undefined,
      undefined,
      "",
    ]);
    expect(sent[4]).toBe(records[4]);
    expect(sent[5]).toBe(records[5]);
  });

  it("sends a note without its image markers, which a Discuss does not send", () => {
    const [sent] = withDiscussNotes([discuss("question", "Q1")], {
      questions: [draft("Q1", "see [Q1 image 1] here")],
      pendingNote: () => undefined,
    });
    expect(sent && "note" in sent ? sent.note : null).toBe("see here");
    const [imageOnly] = withDiscussNotes([discuss("question", "Q1")], {
      questions: [draft("Q1", "[Q1 image 1]")],
      pendingNote: () => undefined,
    });
    expect(imageOnly).not.toHaveProperty("note");
  });
});

describe("discussNotesToTakeOff", () => {
  const card = (id: string, notes: string, chosenOptionIds: string[] = []) => ({
    id,
    answer: { chosenOptionIds, notes, submittedAt: null },
  });

  it("empties a card that still holds the note its sent Discuss carried, keeping its choice", () => {
    expect(
      discussNotesToTakeOff([{ ...discuss("question", "Q1"), note: "why the proxy?" }], {
        questions: [card("Q1", "why the proxy?", ["a"])],
        pendingNote: () => undefined,
      }),
    ).toEqual([{ questionId: "Q1", saved: { chosenOptionIds: ["a"], notes: "why the proxy?" } }]);
  });

  it("keeps a note the card changed since the send, or a reference that carried none", () => {
    const sent = { ...discuss("question", "Q1"), note: "why the proxy?" };
    expect(
      discussNotesToTakeOff([sent], {
        questions: [card("Q1", "why the proxy?")],
        pendingNote: () => "why the proxy? and the cache?",
      }),
    ).toEqual([]);
    expect(
      discussNotesToTakeOff([discuss("question", "Q1"), discuss("task", "t1")], {
        questions: [card("Q1", "")],
        pendingNote: () => undefined,
      }),
    ).toEqual([]);
  });
});
