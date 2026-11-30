import { threadQuestionStatus } from "@t3tools/client-runtime/state/thread-questions";
import type { ScopedThreadRef, ThreadQuestion } from "@t3tools/contracts";

import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import ChatMarkdown from "../ChatMarkdown";
import { QuestionOptions } from "./QuestionOptions";
import { CardStatusBadge, QuestionStatusBadge } from "./QuestionStatusBadge";

/**
 * The stored question a sent message's reference is about, read only while `enabled`, so a
 * collapsed reference costs nothing. Null while loading and once the question is gone.
 */
export function useSentQuestion(
  threadRef: ScopedThreadRef | null,
  questionId: string | null,
  enabled: boolean,
): ThreadQuestion | null {
  const { workspace } = useThreadQuestionsWorkspace(threadRef, enabled && questionId !== null);
  return workspace?.questions.find((question) => question.id === questionId) ?? null;
}

/** Whether the question is a task or a question, and where it stands now. */
export function SentQuestionStatus({ question }: { readonly question: ThreadQuestion }) {
  return (
    <>
      <span className="shrink-0 text-muted-foreground">
        {question.kind === "task" ? "Task" : "Question"}
      </span>
      {question.state === "replaced" && question.replacedBy !== null ? (
        <CardStatusBadge
          label={`Replaced by ${question.replacedBy}`}
          variant="outline"
          help={`The agent asked this again as ${question.replacedBy}.`}
        />
      ) : (
        <QuestionStatusBadge status={threadQuestionStatus(question, undefined)} />
      )}
    </>
  );
}

/**
 * What a question offered, read-only, as its card showed it: the details, then every option with
 * its description and recommendation, and `chosenOptionIds` marked. Thread find skips it, since
 * the message never sent it.
 */
export function SentQuestionOffer({
  question,
  threadRef,
  chosenOptionIds,
}: {
  readonly question: ThreadQuestion;
  readonly threadRef: ScopedThreadRef | null;
  readonly chosenOptionIds: ReadonlyArray<string>;
}) {
  if (!question.details && question.options.length === 0) return null;
  return (
    <div data-thread-find-ignore className="space-y-1.5">
      {question.details ? (
        <div className="text-sm text-muted-foreground">
          <ChatMarkdown
            text={question.details}
            cwd={undefined}
            threadRef={threadRef ?? undefined}
          />
        </div>
      ) : null}
      {question.options.length > 0 ? (
        <QuestionOptions question={question} chosenOptionIds={chosenOptionIds} disabled />
      ) : null}
    </div>
  );
}
