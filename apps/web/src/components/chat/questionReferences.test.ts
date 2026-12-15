import {
  ComposerContextId,
  MessageId,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  type ArtifactAnswerContextRecord,
  type WaitingItemContextRecord,
} from "@weave/contracts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { threadQuestionReferences } from "./questionReferences";

function record(
  contextId: string,
  questionId: string,
  artifactId: string = THREAD_QUESTIONS_ARTIFACT_ID,
): ArtifactAnswerContextRecord {
  return {
    version: 1,
    kind: "artifact-answer",
    contextId: ComposerContextId.make(contextId),
    label: questionId,
    artifactId,
    questionId,
    answerRevision: 0,
    title: questionId,
    artifactVersion: 1,
    question: "Which option?",
    choice: artifactId === THREAD_QUESTIONS_ARTIFACT_ID ? "Option A" : "",
    note: "A note",
  };
}

function message(
  id: string,
  records: Array<ArtifactAnswerContextRecord | WaitingItemContextRecord>,
  options: { role?: string; referenced?: ArtifactAnswerContextRecord[] } = {},
) {
  return {
    id: MessageId.make(id),
    role: options.role ?? "user",
    text: (options.referenced ?? records).map(formatComposerContextReference).join(" "),
    context: { version: 1 as const, records },
  };
}

describe("threadQuestionReferences", () => {
  it("lists a question's answers and comments in message order", () => {
    const comment = record("comment_q1", "Q1", THREAD_QUESTION_COMMENTS_ARTIFACT_ID);
    const answer = record("answer_q1", "Q1");
    const otherArtifact = record("other_q1", "Q1", "artifact-plan");
    const unreferenced = record("answer_q1_late", "Q1");
    expect(
      threadQuestionReferences(
        [
          message("m1", [comment, record("answer_q2", "Q2")]),
          message("m2", [otherArtifact]),
          message("m3", [answer], { role: "assistant" }),
          message("m4", [unreferenced], { referenced: [] }),
          message("m5", [answer]),
        ],
        "Q1",
      ),
    ).toEqual([
      { messageId: "m1", mode: "discuss" },
      { messageId: "m5", mode: "answer" },
    ]);
  });

  it("lists a Discuss reference to the question, but not one to a task with the same key", () => {
    const discuss = (itemKind: "question" | "task"): WaitingItemContextRecord => ({
      version: 1,
      kind: "waiting-item",
      contextId: ComposerContextId.make(`waiting-item_${itemKind}-Q1`),
      label: "Q1 · discuss",
      itemKind,
      key: "Q1",
      ref: "Q1",
      title: "Which option?",
    });
    expect(
      threadQuestionReferences(
        [message("m1", [discuss("task")]), message("m2", [discuss("question")])],
        "Q1",
      ),
    ).toEqual([{ messageId: "m2", mode: "discuss" }]);
  });
});
