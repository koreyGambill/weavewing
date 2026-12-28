import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { threadDesignGroup, threadQuestionAnswerable, type ThreadQuestion } from "@weave/contracts";

import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { useWaitingItemsInComposer } from "../waiting/waitingItemComposer";
import { useQuestionsInComposer } from "./questionComposer";
import { useSentAnswers } from "./sentAnswers";
import type { WaitingToolRow } from "./waitingTool.logic";

export interface RowAnswer {
  /** Null while only some choices of a design group are made, so the row still needs the user. */
  readonly status: "drafted" | "in-composer" | null;
  /** The answer in short; empty until the thread's questions have loaded. */
  readonly text: string;
}

function answerText(question: ThreadQuestion): string {
  const record = threadQuestionAnswerRecord("", question);
  const note = record?.note.trim().replace(/\s+/g, " ") ?? "";
  if (!record?.choice) return note === "" || question.options.length === 0 ? note : `Note: ${note}`;
  return note === "" ? record.choice : `${record.choice} · ${note}`;
}

/**
 * What the user has answered on a question's row, or null while it waits for them. The thread's
 * questions are read only once it has a draft, since the row itself says no more than that.
 */
export function useRowAnswer(row: WaitingToolRow): RowAnswer | null {
  const asksUser = row.tab === "questions";
  const answered = useQuestionsInComposer(asksUser ? row.thread : null);
  const discussing = useWaitingItemsInComposer(asksUser ? row.thread : null, "question");
  const { isOnTheWay } = useSentAnswers(row.thread);
  const { workspace } = useThreadQuestionsWorkspace(row.thread, asksUser && row.drafted === true);
  if (!asksUser) return null;
  const inMessage = (id: string) => answered.has(id) || discussing.has(id);
  const questions =
    workspace == null
      ? []
      : row.group === undefined
        ? workspace.questions.filter((question) => question.id === row.itemKey)
        : (threadDesignGroup(workspace, row.group)?.questions ?? []).filter((question) =>
            threadQuestionAnswerable(question),
          );
  if (questions.length === 0) {
    if (row.group !== undefined || !(row.drafted || inMessage(row.itemKey))) return null;
    return { status: inMessage(row.itemKey) ? "in-composer" : "drafted", text: "" };
  }
  const given = questions.filter(
    (question) => inMessage(question.id) || threadQuestionAnswerRecord("", question) !== null,
  );
  if (given.length === 0) return null;
  if (given.length < questions.length)
    return { status: null, text: `${given.length} of ${questions.length} answered` };
  return {
    status: given.every((question) => inMessage(question.id) || isOnTheWay(question))
      ? "in-composer"
      : "drafted",
    text: given.map(answerText).filter(Boolean).join(", "),
  };
}
