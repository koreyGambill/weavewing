import { threadQuestionsInComposer } from "@weave/client-runtime/state/thread-questions";
import type { ArtifactAnswerContextRecord, OrchestrationMessageContext } from "@weave/contracts";
import { composerQuestionRecords } from "./questionComposerDraft";

const sameDraft = (left: ArtifactAnswerContextRecord, right: ArtifactAnswerContextRecord) =>
  left.contextId === right.contextId &&
  left.answerRevision === right.answerRevision &&
  left.choice === right.choice &&
  left.note === right.note;

export function leftOutAnswers(input: {
  readonly threadId: string;
  readonly submitted: boolean;
  readonly atSend: readonly ArtifactAnswerContextRecord[];
  readonly current: readonly ArtifactAnswerContextRecord[];
  readonly pendingContexts: readonly (OrchestrationMessageContext | undefined)[];
  readonly deliveredContexts: readonly (OrchestrationMessageContext | undefined)[];
}) {
  if (!input.submitted || input.atSend.length === 0) return [];
  const pending = new Set<string>();
  for (const context of input.pendingContexts) {
    for (const id of threadQuestionsInComposer(
      composerQuestionRecords(context),
      input.threadId,
    ).keys())
      pending.add(id);
    for (const record of context?.records ?? [])
      if (record.kind === "waiting-item" && "itemKind" in record && record.itemKind === "question")
        pending.add(record.key);
  }
  const delivered = input.deliveredContexts.flatMap(composerQuestionRecords);
  return input.current.filter(
    (answer) =>
      !pending.has(answer.questionId) &&
      input.atSend.some((prior) => sameDraft(answer, prior)) &&
      !delivered.some((prior) => sameDraft(answer, prior)),
  );
}
