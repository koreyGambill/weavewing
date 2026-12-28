import {
  ComposerContextId,
  MessageId,
  RunAttemptId,
  RunId,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  type ArtifactAnswerContextRecord,
  type WaitingItemContextRecord,
  type OrchestrationV2Run,
  type ThreadQuestion,
} from "@weave/contracts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  answersAlreadySent,
  citedDiscussNotes,
  questionDeliveries,
  questionDiscussions,
  questionSentNotes,
  runsOfMessages,
  runsWithProviderTurn,
} from "./questionDelivery.ts";

const question = (id: string, extra: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
  id,
  prompt: id,
  options: [],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-11-05T12:00:00.000Z",
  closedAt: null,
  answer: { chosenOptionIds: [], notes: "yes", submittedAt: null, draftRevision: 3 },
  answeredBy: null,
  replacedBy: null,
  ...extra,
});
const record = (
  questionId: string,
  answerRevision = 3,
  artifactId = THREAD_QUESTIONS_ARTIFACT_ID,
): ArtifactAnswerContextRecord => ({
  version: 1,
  kind: "artifact-answer",
  contextId: ComposerContextId.make(`answer_${questionId}`),
  label: questionId,
  artifactId,
  questionId,
  answerRevision,
  title: questionId,
  artifactVersion: 1,
  question: questionId,
  choice: "",
  note: "yes",
});
// The text cites every record, as a composer writes it; `runId` is the run the message is on.
const message = (
  id: string,
  records: ReadonlyArray<ArtifactAnswerContextRecord | WaitingItemContextRecord>,
  createdBy: "user" | "agent" = "user",
  extra: { readonly text?: string; readonly runId?: string } = {},
) => ({
  id: MessageId.make(id),
  role: "user" as const,
  createdBy,
  text: extra.text ?? records.map((entry) => formatComposerContextReference(entry)).join(" "),
  createdAt: DateTime.makeUnsafe("2026-11-05T12:05:00.000Z"),
  runId: extra.runId === undefined ? null : RunId.make(extra.runId),
  context: { version: 1 as const, records: [...records] },
});
// `accepted`: a provider turn exists for one of the run's attempts.
const run = (
  id: string,
  userMessageId: string,
  status: OrchestrationV2Run["status"],
  extra: Partial<OrchestrationV2Run> & { readonly accepted?: boolean } = {},
) => ({
  id: RunId.make(id),
  userMessageId: MessageId.make(userMessageId),
  status,
  accepted: false,
  ...extra,
});
const reach = (
  questions: ReadonlyArray<ThreadQuestion>,
  messages: ReadonlyArray<ReturnType<typeof message>>,
  runs: ReadonlyArray<ReturnType<typeof run>>,
) =>
  Object.fromEntries(
    [
      ...questionDeliveries(
        questions,
        messages,
        runs,
        new Set(runs.filter((entry) => entry.accepted).map((entry) => entry.id)),
      ),
    ].map(([id, delivery]) => [
      id,
      `${delivery.messageId}:${delivery.received ? "received" : "sent"}`,
    ]),
  );

describe("runsWithProviderTurn", () => {
  it("finds the runs one of whose attempts has a provider turn", () => {
    const attempt = (id: string, runId: string) => ({
      id: RunAttemptId.make(id),
      runId: RunId.make(runId),
    });
    expect([
      ...runsWithProviderTurn(
        [attempt("a1", "r1"), attempt("a2", "r2"), attempt("a3", "r2")],
        [{ runAttemptId: RunAttemptId.make("a3") }, { runAttemptId: null }],
      ),
    ]).toEqual(["r2"]);
  });
});

describe("runsOfMessages", () => {
  const run = (id: string, userMessageId: string, extra: Partial<OrchestrationV2Run> = {}) =>
    ({
      id: RunId.make(id),
      status: "completed",
      userMessageId: MessageId.make(userMessageId),
      ...extra,
    }) as OrchestrationV2Run;

  it("finds the runs a message started or joined, and where they were merged, even in a circle", () => {
    const runs = [
      run("unrelated", "other"),
      run("started", "asked"),
      run("joined", "other", { inputMessageIds: [MessageId.make("asked")] }),
      run("queued", "asked", { mergedIntoRunId: RunId.make("steered") }),
      run("steered", "other", { mergedIntoRunId: RunId.make("last") }),
      run("last", "other", { mergedIntoRunId: RunId.make("queued") }),
    ];
    expect(runsOfMessages([{ id: MessageId.make("asked") }], runs)).toEqual([
      "started",
      "joined",
      "queued",
      "steered",
      "last",
    ]);
    expect(runsOfMessages([], runs)).toEqual([]);
  });
});

describe("questionDeliveries", () => {
  it("is sent until a provider accepts the carrying turn, whatever the run says", () => {
    const m1 = message("m1", [record("Q1")]);
    // The start service marks a run running, with a start time, before it calls the adapter.
    for (const status of ["preparing", "queued", "starting", "running", "waiting"] as const)
      expect(reach([question("Q1")], [m1], [run("r1", "m1", status)])).toEqual({
        Q1: "m1:sent",
      });
    for (const status of ["starting", "running", "completed", "interrupted", "failed"] as const)
      expect(reach([question("Q1")], [m1], [run("r1", "m1", status, { accepted: true })])).toEqual({
        Q1: "m1:received",
      });
  });

  it("returns an answer to the user when its run ended before a provider accepted it", () => {
    const m1 = message("m1", [record("Q1")]);
    for (const status of [
      "cancelled",
      "failed",
      "rolled_back",
      "completed",
      "interrupted",
    ] as const)
      expect(reach([question("Q1")], [m1], [run("r1", "m1", status)])).toEqual({});
    // A message whose run is not recorded carries nothing anywhere.
    expect(reach([question("Q1")], [m1], [])).toEqual({});
  });

  it("follows a queued message steered into a running turn", () => {
    const m2 = message("m2", [record("Q1")]);
    const placeholder = run("r2", "m2", "cancelled", { mergedIntoRunId: RunId.make("r1") });
    expect(reach([question("Q1")], [m2], [placeholder, run("r1", "m1", "queued")])).toEqual({
      Q1: "m2:sent",
    });
    for (const status of ["running", "completed"] as const) {
      const joined = run("r1", "m1", status, {
        inputMessageIds: [MessageId.make("m1"), MessageId.make("m2")],
        accepted: true,
      });
      expect(reach([question("Q1")], [m2], [placeholder, joined])).toEqual({ Q1: "m2:received" });
    }
  });

  it("matches only the current draft of a waiting question from the user", () => {
    const runs = [run("r1", "m1", "queued")];
    expect(reach([question("Q1")], [message("m1", [record("Q1", 2)])], runs)).toEqual({});
    expect(reach([question("Q1")], [message("m1", [record("Q1", 3, "artifact-1")])], runs)).toEqual(
      {},
    );
    expect(reach([question("Q1")], [message("m1", [record("Q1")], "agent")], runs)).toEqual({});
    // A question the user dismissed takes no answer; one the agent withdrew still does.
    expect(
      reach(
        [question("Q1", { state: "withdrawn", userChangedAt: "2026-11-05T12:01:00.000Z" })],
        [message("m1", [record("Q1")])],
        runs,
      ),
    ).toEqual({});
    expect(
      reach([question("Q1", { state: "withdrawn" })], [message("m1", [record("Q1")])], runs),
    ).toEqual({ Q1: "m1:sent" });
    expect(
      reach([question("Q1", { state: "replaced" })], [message("m1", [record("Q1")])], runs),
    ).toEqual({});
    expect(
      reach([question("Q1", { answer: null })], [message("m1", [record("Q1", 0)])], runs),
    ).toEqual({});
  });

  it("prefers a message whose turn was accepted over one still queued", () => {
    expect(
      reach(
        [question("Q1")],
        [message("m1", [record("Q1")]), message("m2", [record("Q1")])],
        [run("r1", "m1", "running", { accepted: true }), run("r2", "m2", "queued")],
      ),
    ).toEqual({ Q1: "m1:received" });
  });

  it("ignores a comment that discusses a question, queued or accepted", () => {
    const comment = message("m1", [record("Q1", 3, THREAD_QUESTION_COMMENTS_ARTIFACT_ID)]);
    expect(reach([question("Q1")], [comment], [run("r1", "m1", "queued")])).toEqual({});
    expect(
      reach([question("Q1")], [comment], [run("r1", "m1", "running", { accepted: true })]),
    ).toEqual({});
  });

  it("does not count a record whose answer differs from the draft under the same revision", () => {
    const edited = { ...record("Q1"), note: "no, actually" };
    expect(reach([question("Q1")], [message("m1", [edited])], [run("r1", "m1", "queued")])).toEqual(
      {},
    );
    expect(
      reach(
        [question("Q1")],
        [message("m1", [{ ...record("Q1"), choice: "Other" }])],
        [run("r1", "m1", "queued")],
      ),
    ).toEqual({});
  });
});

describe("questionDiscussions", () => {
  const comment = (questionId: string, answerRevision = 3, note = "yes") => ({
    ...record(questionId, answerRevision, THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
    note,
  });
  const discussed = (
    questions: ReadonlyArray<ThreadQuestion>,
    messages: ReadonlyArray<ReturnType<typeof message>>,
    runs: ReadonlyArray<ReturnType<typeof run>>,
  ) =>
    Object.fromEntries(
      [
        ...questionDiscussions(
          questions,
          messages,
          runs,
          new Set(runs.filter((entry) => entry.accepted).map((entry) => entry.id)),
        ),
      ].map(([id, entry]) => [id, `${entry.messageId}${entry.clearNote ? ":clear" : ""}`]),
    );

  it("discusses a question once its current note is sent, and clears the note once received", () => {
    const m1 = message("m1", [comment("Q1")]);
    expect(discussed([question("Q1")], [m1], [run("r1", "m1", "queued")])).toEqual({
      Q1: "m1",
    });
    expect(
      discussed([question("Q1")], [m1], [run("r1", "m1", "running", { accepted: true })]),
    ).toEqual({ Q1: "m1:clear" });
  });

  it("keeps a question discussed through its card's Discuss reference while the message can reach the agent", () => {
    const reference: WaitingItemContextRecord = {
      version: 1,
      kind: "waiting-item",
      contextId: ComposerContextId.make("waiting-item_Q1"),
      label: "Q1 · discuss · Q1",
      itemKind: "question",
      key: "Q1",
      ref: "Q1",
      title: "Q1",
    };
    const m1 = message("m1", [reference]);
    const marked = question("Q1", { answer: null, discussedInMessageId: MessageId.make("m1") });
    expect(discussed([marked], [m1], [run("r1", "m1", "queued")])).toEqual({ Q1: "m1" });
    expect(discussed([marked], [m1], [run("r1", "m1", "completed", { accepted: true })])).toEqual({
      Q1: "m1",
    });
    // A message that never started ends it, and a reference alone never starts one.
    expect(discussed([marked], [m1], [run("r1", "m1", "cancelled")])).toEqual({});
    expect(
      discussed([question("Q1", { answer: null })], [m1], [run("r1", "m1", "queued")]),
    ).toEqual({});
    expect(
      discussed([marked], [message("m1", [reference], "agent")], [run("r1", "m1", "queued")]),
    ).toEqual({});
  });

  it("leaves a draft alone when a received Discuss reference carried the same note", () => {
    const reference: WaitingItemContextRecord = {
      version: 1,
      kind: "waiting-item",
      contextId: ComposerContextId.make("waiting-item_Q1"),
      label: "Q1 · discuss · Q1",
      itemKind: "question",
      key: "Q1",
      ref: "Q1",
      title: "Q1",
      note: "yes",
    };
    // The card took the note off when it sent; the user typed the same words again since.
    const retyped = question("Q1", { discussedInMessageId: MessageId.make("m1") });
    expect(
      discussed(
        [retyped],
        [message("m1", [reference])],
        [run("r1", "m1", "completed", { accepted: true })],
      ),
    ).toEqual({ Q1: "m1" });
  });

  it("ends when the comment's turn ends before a provider accepted it", () => {
    const m1 = message("m1", [comment("Q1")]);
    for (const status of ["cancelled", "failed", "rolled_back"] as const)
      expect(discussed([question("Q1")], [m1], [run("r1", "m1", status)])).toEqual({});
    expect(
      discussed(
        [question("Q1", { discussedInMessageId: MessageId.make("m1") })],
        [m1],
        [run("r1", "m1", "cancelled")],
      ),
    ).toEqual({});
  });

  it("drops a discussion its draft or its queued message no longer matches", () => {
    // The draft's note changed after sending: the earlier comment no longer discusses it.
    const edited = question("Q1", {
      discussedInMessageId: MessageId.make("m1"),
      answer: { chosenOptionIds: [], notes: "changed", submittedAt: null, draftRevision: 3 },
    });
    expect(
      discussed(
        [edited],
        [message("m1", [comment("Q1")])],
        [run("r1", "m1", "running", { accepted: true })],
      ),
    ).toEqual({});
    // The queued message itself was edited to say something else.
    expect(
      discussed(
        [question("Q1", { discussedInMessageId: MessageId.make("m1") })],
        [message("m1", [comment("Q1", 3, "other words")])],
        [run("r1", "m1", "queued")],
      ),
    ).toEqual({});
  });

  it("drops a discussion whose message was edited to carry no comment on the question", () => {
    expect(
      discussed(
        [question("Q1", { discussedInMessageId: MessageId.make("m1") })],
        [message("m1", [comment("Q2")])],
        [run("r1", "m1", "queued")],
      ),
    ).toEqual({});
  });

  it("keeps a received discussion after its note was cleared, without clearing again", () => {
    const cleared = question("Q1", {
      discussedInMessageId: MessageId.make("m1"),
      answer: { chosenOptionIds: ["a"], notes: "", submittedAt: null, draftRevision: 3 },
    });
    expect(
      discussed(
        [cleared],
        [message("m1", [comment("Q1")])],
        [run("r1", "m1", "completed", { accepted: true })],
      ),
    ).toEqual({ Q1: "m1" });
    // Not yet accepted, a recorded message whose note is gone discusses nothing.
    expect(
      discussed([cleared], [message("m1", [comment("Q1")])], [run("r1", "m1", "queued")]),
    ).toEqual({});
  });

  it("ignores comments on an older draft, answers, closed questions and agent messages", () => {
    const runs = [run("r1", "m1", "queued")];
    expect(discussed([question("Q1")], [message("m1", [comment("Q1", 2)])], runs)).toEqual({});
    expect(discussed([question("Q1")], [message("m1", [record("Q1")])], runs)).toEqual({});
    expect(
      discussed([question("Q1", { state: "replaced" })], [message("m1", [comment("Q1")])], runs),
    ).toEqual({});
    expect(discussed([question("Q1")], [message("m1", [comment("Q1")], "agent")], runs)).toEqual(
      {},
    );
  });
});

describe("questionSentNotes", () => {
  const reference = (key: string, note?: string): WaitingItemContextRecord => ({
    version: 1,
    kind: "waiting-item",
    contextId: ComposerContextId.make(`waiting-item_${key}`),
    label: `${key} · discuss · ${key}`,
    itemKind: "question",
    key,
    ref: key,
    title: key,
    ...(note === undefined ? {} : { note }),
  });
  const comment = (questionId: string, note: string) => ({
    ...record(questionId, 3, THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
    contextId: ComposerContextId.make(`comment_${questionId}`),
    note,
  });
  const sent = (
    messages: ReadonlyArray<ReturnType<typeof message>>,
    runs: ReadonlyArray<ReturnType<typeof run>>,
  ) =>
    questionSentNotes(
      messages,
      runs,
      new Set(runs.filter((entry) => entry.accepted).map((entry) => entry.id)),
    ).map((entry) => [entry.questionId, entry.messageId, entry.note, entry.delivery]);

  it("lists each note a message sent about a question, with how far the message got", () => {
    expect(
      sent(
        [
          // Sent before the card took notes off on send, and still listed.
          message("m1", [reference("Q1", "why the proxy?"), reference("Q2")]),
          message("m2", [comment("Q3", "an older comment")]),
          message("m3", [reference("Q1", "and the cache?")]),
        ],
        [
          run("r1", "m1", "completed", { accepted: true }),
          run("r2", "m2", "cancelled"),
          run("r3", "m3", "queued"),
        ],
      ),
    ).toEqual([
      ["Q1", "m1", "why the proxy?", "received"],
      ["Q3", "m2", "an older comment", "unsent"],
      ["Q1", "m3", "and the cache?", "sent"],
    ]);
  });

  it("shows a steered note as sent until the turn it joined completes", () => {
    const steer = message("m2", [reference("Q1", "and the cache?")], "user", { runId: "r1" });
    const joined = (status: OrchestrationV2Run["status"]) =>
      run("r1", "m1", status, { inputMessageIds: [MessageId.make("m2")], accepted: true });
    expect(sent([steer], [joined("running")])).toEqual([["Q1", "m2", "and the cache?", "sent"]]);
    expect(sent([steer], [joined("completed")])).toEqual([
      ["Q1", "m2", "and the cache?", "received"],
    ]);
  });

  it("skips blank notes, uncited records and the agent's messages", () => {
    const runs = [run("r1", "m1", "queued")];
    expect(sent([message("m1", [reference("Q1", "  ")])], runs)).toEqual([]);
    expect(
      sent([message("m1", [reference("Q1", "yes")], "user", { text: "About Q1" })], runs),
    ).toEqual([]);
    expect(sent([message("m1", [reference("Q1", "yes")], "agent")], runs)).toEqual([]);
  });
});

describe("citedDiscussNotes", () => {
  it("reads the notes cited Discuss references carry, leaving out questions the message answers", () => {
    const reference = (key: string, note: string): WaitingItemContextRecord => ({
      version: 1,
      kind: "waiting-item",
      contextId: ComposerContextId.make(`waiting-item_${key}`),
      label: `${key} · discuss · ${key}`,
      itemKind: "question",
      key,
      ref: key,
      title: key,
      note,
    });
    const q1 = reference("Q1", "why?");
    const q2 = reference("Q2", "and this?");
    const q3 = reference("Q3", "answered too");
    const records = [q1, q2, q3, record("Q3")];
    const text = [q1, q3].map((entry) => formatComposerContextReference(entry)).join(" ");
    expect(citedDiscussNotes(text, { records })).toEqual([{ questionId: "Q1", note: "why?" }]);
  });
});

it("counts no answer as sent whose mention was taken out of its message", () => {
  const edited = message("m1", [record("Q1")], "user", { text: "Only these words are left" });
  const runs = [run("r1", "m1", "queued")];
  expect(reach([question("Q1")], [message("m1", [record("Q1")])], runs)).toEqual({
    Q1: "m1:sent",
  });
  expect(reach([question("Q1")], [edited], runs)).toEqual({});
});

describe("answersAlreadySent", () => {
  const again = message("again", [record("Q1")]);
  const sentOn = (runId: string, text?: string) =>
    message("sent", [record("Q1")], "user", { runId, ...(text === undefined ? {} : { text }) });
  const on = (
    id: string,
    status: OrchestrationV2Run["status"],
    extra: {
      readonly ordinal?: number;
      readonly inputs?: ReadonlyArray<string>;
      readonly mergedInto?: string;
    } = {},
  ) => {
    const inputs = (extra.inputs ?? ["sent"]).map((input) => MessageId.make(input));
    return {
      id: RunId.make(id),
      ordinal: extra.ordinal ?? 1,
      status,
      userMessageId: inputs[0]!,
      inputMessageIds: inputs,
      ...(extra.mergedInto === undefined ? {} : { mergedIntoRunId: RunId.make(extra.mergedInto) }),
    };
  };
  const heldBack = (
    sent: ReturnType<typeof message>,
    runs: Parameters<typeof answersAlreadySent>[1]["runs"],
    contextRewind?: { readonly runOrdinal: number },
  ) =>
    answersAlreadySent(again, {
      thread: contextRewind === undefined ? {} : { contextRewind: contextRewind as never },
      messages: [sent, again],
      runs,
    });

  it.each([
    ["waits in the queue", [on("a", "queued")], true],
    ["is being worked on", [on("a", "running")], true],
    ["was worked on to the end", [on("a", "completed")], true],
    [
      "joined a turn that ran to the end",
      [on("a", "completed", { inputs: ["first", "sent"] })],
      true,
    ],
    [
      "was merged into a turn that waits",
      [on("a", "cancelled", { mergedInto: "b" }), on("b", "queued", { inputs: ["first", "sent"] })],
      true,
    ],
    [
      "was merged into a turn that restarted without it",
      [on("a", "cancelled", { mergedInto: "b" }), on("b", "completed", { inputs: ["other"] })],
      false,
    ],
    ["was replaced as its turn restarted", [on("a", "completed", { inputs: ["other"] })], false],
    ["was stopped", [on("a", "interrupted")], false],
    ["failed", [on("a", "failed")], false],
    ["was cancelled", [on("a", "cancelled")], false],
    ["was taken back", [on("a", "rolled_back")], false],
  ] as const)("the same answer whose message %s", (_name, runs, held) => {
    expect(heldBack(sentOn("a"), runs)).toEqual(held ? ["Q1"] : []);
  });

  it("goes by the run a declined steer moved to, not the one that finished without it", () => {
    const runs = (followUp: OrchestrationV2Run["status"]) => [
      on("a", "completed", { inputs: ["first", "sent"] }),
      on("b", followUp, { ordinal: 2 }),
    ];
    expect(heldBack(sentOn("b"), runs("queued"))).toEqual(["Q1"]);
    expect(heldBack(sentOn("b"), runs("cancelled"))).toEqual([]);
  });

  it("holds back nothing the thread was rewound past", () => {
    const runs = [on("a", "completed", { ordinal: 4 })];
    expect(heldBack(sentOn("a"), runs, { runOrdinal: 3 })).toEqual(["Q1"]);
    expect(heldBack(sentOn("a"), runs, { runOrdinal: 4 })).toEqual([]);
  });

  it("holds back nothing for an answer whose mention was taken out of its message", () => {
    expect(heldBack(sentOn("a", "Only these words are left"), [on("a", "completed")])).toEqual([]);
  });

  it("names only the answers that are already on their way", () => {
    const both = message("both", [record("Q1"), record("Q2")]);
    expect(
      answersAlreadySent(both, { thread: {}, messages: [sentOn("a")], runs: [on("a", "queued")] }),
    ).toEqual(["Q1"]);
  });
});
