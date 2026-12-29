import { threadQuestionAnswerable, type ThreadQuestion } from "@weave/contracts";

export type QuestionPanelKeyAction =
  | { readonly type: "select"; readonly id: string }
  | { readonly type: "choose"; readonly id: string; readonly chosenOptionIds: string[] }
  | { readonly type: "defer"; readonly id: string }
  | { readonly type: "close" };

/**
 * The keys the panel handles, as `aria-keyshortcuts`, so type-to-focus leaves them out of the
 * composer. N and the numbers mean something only where a question is open or listed.
 */
export const questionPanelKeyShortcuts = (answersQuestions: boolean) =>
  answersQuestions ? "J K N 1 2 3 4 5 6 7 8 9 Escape" : "J K Escape";

/** A row's place in the list as it stood when the row was last open. */
export interface PanelPlace {
  readonly key: string;
  readonly order: ReadonlyArray<string>;
}

/**
 * The row J (`step` 1) or K (-1) goes to from `place`, or null at the end of the list. Once the row
 * itself has left the list, J goes to the one that followed it.
 */
export function placeInOrder(
  order: ReadonlyArray<string>,
  place: PanelPlace | null,
  step: 1 | -1,
): string | null {
  if (place === null) return order[0] ?? null;
  const at = order.indexOf(place.key);
  if (at !== -1) return order[at + step] ?? null;
  const after = place.order.slice(place.order.indexOf(place.key) + 1);
  // Another tab or thread is listed now, so the place means nothing.
  if (!place.order.some((key) => order.includes(key))) return order[0] ?? null;
  const following = after.map((key) => order.indexOf(key)).find((index) => index !== -1);
  const gap = following ?? order.length;
  return order[step === 1 ? gap : gap - 1] ?? null;
}

/** J/K move, 1–9 choose or clear an option, N defers, Escape closes the panel. */
export function questionPanelKeyAction(input: {
  readonly key: string;
  readonly order: ReadonlyArray<
    Pick<
      ThreadQuestion,
      "id" | "state" | "options" | "multiSelect" | "answer" | "sentInMessageId" | "userChangedAt"
    >
  >;
  readonly selectedId: string | null;
}): QuestionPanelKeyAction | null {
  const { key, order } = input;
  if (key === "Escape") return { type: "close" };
  const index = order.findIndex((question) => question.id === input.selectedId);
  const selected = order[index];
  const lower = key.toLowerCase();
  if (lower === "j" || lower === "k") {
    const next = order[index === -1 ? 0 : index + (lower === "j" ? 1 : -1)];
    return next === undefined ? null : { type: "select", id: next.id };
  }
  if (selected === undefined) return null;
  // A sent answer stays as sent until its message is edited or cancelled.
  const answerable = threadQuestionAnswerable(selected) && selected.sentInMessageId === undefined;
  if (lower === "n")
    return selected.state === "open" && answerable ? { type: "defer", id: selected.id } : null;
  if (!answerable || !/^[1-9]$/.test(key)) return null;
  const option = selected.options[Number(key) - 1];
  if (option === undefined) return null;
  const chosen = selected.answer?.chosenOptionIds ?? [];
  return {
    type: "choose",
    id: selected.id,
    chosenOptionIds: selected.multiSelect
      ? chosen.includes(option.id)
        ? chosen.filter((id) => id !== option.id)
        : [...chosen, option.id]
      : chosen.includes(option.id)
        ? []
        : [option.id],
  };
}
