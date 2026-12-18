import { questionCorrectionChains, type QuestionCorrectionChain } from "./state/threadQuestions.ts";

import {
  threadDesignGroup,
  threadQuestionAnswerable,
  type ThreadDesignGroup,
  type ThreadQuestion,
  type ThreadWorkspace,
  type WaitingItemSummary,
} from "@weave/contracts";

/** What a timeline row shows for its question ids, in order. */
export type QuestionRowUnit =
  | {
      readonly kind: "question";
      readonly id: string;
      readonly question: ThreadQuestion;
      readonly correction?: QuestionCorrectionChain;
    }
  | {
      readonly kind: "design";
      readonly id: string;
      readonly group: ThreadDesignGroup;
      readonly questions: ReadonlyArray<ThreadQuestion>;
    }
  | { readonly kind: "missing"; readonly id: string };

/**
 * The cards a row of question ids shows: one design card per group, where its first id sits,
 * holding every current choice of the group, and a plain card for any other question. A question
 * whose group is unknown, as after a handoff, or that is no longer one of its group's choices,
 * shows as a plain card.
 */
export function questionRowUnits(
  questionIds: ReadonlyArray<string>,
  workspace: Pick<ThreadWorkspace, "designGroups" | "questions"> | null,
): ReadonlyArray<QuestionRowUnit> {
  const corrections = questionCorrectionChains(workspace?.questions ?? []);
  const shownGroups = new Set<string>();
  return questionIds.flatMap((id): ReadonlyArray<QuestionRowUnit> => {
    const question = workspace?.questions.find((entry) => entry.id === id);
    if (workspace == null || question === undefined) return [{ kind: "missing", id }];
    const correction = corrections.get(id);
    if (correction !== undefined) {
      return correction.prior[0]?.id === id
        ? [{ kind: "question", id, question: correction.latest, correction }]
        : [];
    }
    const groupId = question.design?.groupId;
    const design = groupId === undefined ? undefined : threadDesignGroup(workspace, groupId);
    if (design === undefined || !design.questions.some((entry) => entry.id === id))
      return [{ kind: "question", id, question }];
    if (shownGroups.has(design.group.id)) return [];
    shownGroups.add(design.group.id);
    return [
      {
        kind: "design",
        id: design.group.id,
        group: design.group,
        questions: design.questions.filter((entry) => !corrections.has(entry.id)),
      },
    ];
  });
}

/** Whether the user has picked an option for this choice, saved or sent. */
export const designChoicePicked = (question: Pick<ThreadQuestion, "answer">): boolean =>
  (question.answer?.chosenOptionIds.length ?? 0) > 0;

/** The choice a design card opens on: the first still waiting without a pick, else the first. */
export function designStartIndex(questions: ReadonlyArray<ThreadQuestion>): number {
  const index = questions.findIndex(
    (question) =>
      threadQuestionAnswerable(question) &&
      question.sentInMessageId === undefined &&
      !designChoicePicked(question),
  );
  return Math.max(0, index);
}

/** The stepper over a group's choices, with `index` kept inside the list. */
export function designStep(count: number, index: number) {
  const current = Math.min(Math.max(0, index), Math.max(0, count - 1));
  return {
    index: current,
    label: `${current + 1} of ${count}`,
    previous: current > 0 ? current - 1 : null,
    next: current < count - 1 ? current + 1 : null,
  };
}

/** One option of a design choice or visual question, from the question's option and its mock. */
export interface DesignOptionView {
  readonly id: string;
  readonly title: string;
  readonly what: string;
  readonly cost: string | null;
  readonly why: string | null;
  readonly marks: ReadonlyArray<string>;
  readonly recommended: boolean;
  readonly mockAttachmentId: string | null;
  /** A grid option's SVG drawing, before its question's template. */
  readonly drawing: string | null;
}

export function designOptions(
  question: Pick<ThreadQuestion, "options" | "recommendedOptionIds" | "design" | "visual">,
): ReadonlyArray<DesignOptionView> {
  const fields = (question.visual ?? question.design)?.options;
  return question.options.map((option) => {
    const design = fields?.find((entry) => entry.optionId === option.id);
    return {
      id: option.id,
      title: option.label,
      what: option.description ?? "",
      cost: design?.cost || null,
      why: design?.why || null,
      marks: design?.marks ?? [],
      recommended: question.recommendedOptionIds.includes(option.id),
      mockAttachmentId: design?.mockAttachmentId ?? null,
      drawing: design?.drawing ?? null,
    };
  });
}

/** The option a choice shows first: its pick, else the agent's recommendation, else the first. */
export function designDefaultOptionId(
  question: Pick<ThreadQuestion, "options" | "recommendedOptionIds" | "answer">,
): string | null {
  return (
    question.answer?.chosenOptionIds[0] ??
    question.recommendedOptionIds.find((id) => question.options.some((o) => o.id === id)) ??
    question.options[0]?.id ??
    null
  );
}

/** What choosing `optionId` makes of the pick: a toggle for many, a single pick or none for one. */
export function designToggledPick(
  chosen: ReadonlyArray<string>,
  optionId: string,
  multiSelect: boolean,
): ReadonlyArray<string> {
  if (chosen.includes(optionId)) return chosen.filter((id) => id !== optionId);
  return multiSelect ? [...chosen, optionId] : [optionId];
}

/**
 * A waiting item as lists show it. A design group's choices show as one item, named and titled by
 * the group, that keeps its choices in `members` and stands where the first of them stood.
 */
export interface WaitingDisplayItem extends WaitingItemSummary {
  readonly members?: ReadonlyArray<WaitingItemSummary>;
}

/**
 * `items` with each design group's choices folded into one item. Its key is the choice to open
 * first, the first waiting on the user, and its state is that choice's.
 */
export function collapseWaitingGroups(
  items: ReadonlyArray<WaitingItemSummary>,
): ReadonlyArray<WaitingDisplayItem> {
  const members = new Map<string, WaitingItemSummary[]>();
  for (const item of items)
    if (item.group !== undefined)
      members.set(item.group, [...(members.get(item.group) ?? []), item]);
  const shown = new Set<string>();
  return items.flatMap((item): ReadonlyArray<WaitingDisplayItem> => {
    if (item.group === undefined) return [item];
    if (shown.has(item.group)) return [];
    shown.add(item.group);
    const choices = members.get(item.group) ?? [item];
    const lead =
      choices.find((choice) => choice.state === "open" && choice.sent !== true) ?? choices[0]!;
    return [{ ...lead, ref: item.group, title: item.groupTitle ?? lead.title, members: choices }];
  });
}

/**
 * The Waiting row key for a thread's item, or for its whole design group when it has one, so a
 * caller elsewhere can open exactly that row. `threadKey` is the thread's `scopedThreadKey`.
 */
export function waitingRowKey(
  threadKey: string,
  tab: "questions" | "answers" | "tasks" | "flags",
  item: { readonly key: string; readonly group?: string | undefined },
  setAside = false,
) {
  // A group can have open and set-aside choices at once, and each list shows it as a row.
  return `${threadKey}:${tab}:${item.group === undefined ? item.key : `group:${item.group}${setAside ? ":deferred" : ""}`}`;
}
