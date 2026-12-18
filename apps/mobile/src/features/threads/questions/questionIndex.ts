import { questionCorrectionChains } from "@weave/client-runtime/state/thread-questions";
import type { ThreadQuestion } from "@weave/contracts";

function indexQuestions(questions: readonly ThreadQuestion[]) {
  const corrections = questionCorrectionChains(questions);
  const byId = new Map<string, ThreadQuestion>();
  const replacedBy = new Map<string, ThreadQuestion>();
  for (const question of questions) {
    if (!byId.has(question.id)) byId.set(question.id, question);
    if (question.replacedBy !== null && !replacedBy.has(question.replacedBy))
      replacedBy.set(question.replacedBy, question);
  }
  return { corrections, byId, replacedBy };
}

// Cards share the immutable question snapshot from the workspace query.
const questionIndexes = new WeakMap<readonly ThreadQuestion[], ReturnType<typeof indexQuestions>>();

export function questionIndex(questions: readonly ThreadQuestion[]) {
  let index = questionIndexes.get(questions);
  if (index === undefined) {
    index = indexQuestions(questions);
    questionIndexes.set(questions, index);
  }
  return index;
}
