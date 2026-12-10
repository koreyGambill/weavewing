import { threadQuestionAnswerable, type ThreadQuestion } from "@weave/contracts";

export type QuestionPanelKeyAction =
  | { readonly type: "select"; readonly id: string }
  | { readonly type: "choose"; readonly id: string; readonly chosenOptionIds: string[] }
  | { readonly type: "defer"; readonly id: string }
  | { readonly type: "close" };

/**
 * The keys the panel handles, as `aria-keyshortcuts`, so type-to-focus leaves them out of the
 * composer.
 */
export const QUESTION_PANEL_KEY_SHORTCUTS = "J K N 1 2 3 4 5 6 7 8 9 Escape";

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
