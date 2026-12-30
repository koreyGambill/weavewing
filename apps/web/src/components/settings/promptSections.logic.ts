import {
  PROMPT_SECTION_MAX_BYTES,
  promptSectionBytes,
  type DefaultContextPreview,
  type PromptSectionEdit,
  type PromptSectionId,
} from "@weave/contracts";

export type SuggestedSection = NonNullable<DefaultContextPreview["promptSections"]>[number];

export const PROMPT_SECTION_COPY: Readonly<
  Record<PromptSectionId, { readonly title: string; readonly lost: string }>
> = {
  questions: {
    title: "Questions",
    lost: "Agents may ask in the reply instead of on a card, leave a question open that you already answered in chat, or not come back to you when a condition in your answer isn't met.",
  },
  trackedAnswers: {
    title: "Tracked answers",
    lost: "Agents may record an answer before they know it.",
  },
};

export interface PromptSectionState {
  /** What agents are sent: the suggestion, the person's text, or nothing. */
  readonly sends: "suggestion" | "yours" | "nothing";
  /** The person's text is saved but over the limit, so the suggestion is sent instead. */
  readonly tooLong: boolean;
  /** The suggestion differs from the one the text was based on. */
  readonly moved: boolean;
  /** `moved`, and the person has not yet decided to keep theirs. */
  readonly notice: boolean;
}

export function promptSectionState(
  edit: PromptSectionEdit | undefined,
  { suggestion, revision }: SuggestedSection,
): PromptSectionState {
  if (edit === undefined)
    return { sends: "suggestion", tooLong: false, moved: false, notice: false };
  const text = edit.text.trim();
  const tooLong = promptSectionBytes(text) > PROMPT_SECTION_MAX_BYTES;
  const moved = edit.basedOn !== undefined && edit.basedOn !== suggestion;
  return {
    sends: tooLong ? "suggestion" : text === "" ? "nothing" : "yours",
    tooLong,
    moved,
    notice: moved && edit.keptOver !== revision,
  };
}

/** What saving `text` stores; null when it matches the suggestion, so new ones keep arriving. */
export function savedPromptSection(
  text: string,
  { suggestion }: SuggestedSection,
): PromptSectionEdit | null {
  const trimmed = text.trim();
  return trimmed === suggestion ? null : { text: trimmed, basedOn: suggestion };
}
