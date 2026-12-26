import { questionAnswerLine } from "@weave/client-runtime/state/thread-question-card";
import type { QuestionCorrectionChain } from "@weave/client-runtime/state/thread-questions";
import type { ScopedThreadRef, ThreadQuestion, ThreadQuestionSentNote } from "@weave/contracts";

import { revealItemReference } from "../chat/questionReferenceReveal";
import { QuestionSentNotes } from "./QuestionSentNotes";
import { InlineButton } from "../ui/button";

export function QuestionCorrectionHistory({
  correction,
  threadRef,
  sentNotes,
  openInThread,
}: {
  readonly correction: QuestionCorrectionChain;
  readonly threadRef: ScopedThreadRef;
  readonly sentNotes: readonly ThreadQuestionSentNote[];
  readonly openInThread: ((reveal: () => void) => void) | undefined;
}) {
  const source = (question: ThreadQuestion, label: string, messageId: string | undefined) =>
    messageId === undefined ? null : (
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <InlineButton
          tone="muted"
          onClick={() => {
            const reveal = () => revealItemReference(threadRef, { label: question.id, messageId });
            if (openInThread === undefined) reveal();
            else openInThread(reveal);
          }}
        >
          {label}
        </InlineButton>
        {question.correctionSourceHasAttachments === true ? (
          <span className="text-muted-foreground">Source includes attachments or context</span>
        ) : null}
      </div>
    );
  const { latest, prior } = correction;
  const latestLabel = latest.answeredBy === "user" ? "Show your answer" : "Show source message";
  const latestSource = latest.settledFromMessageId ?? latest.sentInMessageId;
  return (
    <div className="space-y-2 text-xs">
      {latest.state === "answered" ? source(latest, latestLabel, latestSource) : null}
      <details>
        <summary className="cursor-pointer text-muted-foreground">Answer history</summary>
        <ol className="mt-2 space-y-2">
          {prior.map((question, index) => (
            <li key={question.id} className="space-y-0.5">
              <p className="font-medium">
                {index === 0 ? "Original answer" : "Previous answer"} ·{" "}
                {question.answeredBy === "agent" ? "Recorded by the agent" : "Answered by you"}
              </p>
              <p className="wrap-anywhere">{questionAnswerLine(question)}</p>
              {source(
                question,
                "Show source message",
                question.settledFromMessageId ?? question.sentInMessageId,
              )}
              <QuestionSentNotes
                threadRef={threadRef}
                questionId={question.id}
                notes={sentNotes.filter((entry) => entry.questionId === question.id)}
                openInThread={openInThread}
              />
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}
