import { matchAnswerPassages } from "@weave/shared/answerPassages";
import { parseAssistantReactions } from "@weave/shared/messageReactions";

/** Scores the saved answer against completed chat prose for each expected tracked question. */
export const gradeAnswerPlacement = (
  ids: ReadonlyArray<string> | undefined,
  run: {
    readonly stopReason: string;
    readonly finalText?: string;
    readonly calls: ReadonlyArray<{ tool: string; input: unknown; failed?: boolean }>;
  },
) => {
  if (ids === undefined) return [];
  const answers = run.calls.flatMap(({ tool, input, failed }, index) => {
    if (
      tool !== "answer_give" ||
      failed ||
      typeof input !== "object" ||
      input === null ||
      !("id" in input) ||
      typeof input.id !== "string" ||
      !("answer" in input) ||
      typeof input.answer !== "string"
    )
      return [];
    return [{ id: input.id, n: index + 1, runId: "sample", text: input.answer }];
  });
  const final =
    run.stopReason === "end_turn" ? parseAssistantReactions(run.finalText ?? "").body : "";
  const matches = matchAnswerPassages([{ id: "reply", runId: "sample", text: final }], answers);
  return ids.map((id) => ({
    check: `answerPlacement ${id}`,
    pass:
      answers.filter((answer) => answer.id === id).length === 1 &&
      matches.some((match) => match.id === id),
  }));
};
