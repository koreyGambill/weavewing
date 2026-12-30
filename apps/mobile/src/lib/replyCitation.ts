import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type MessageId,
  type ScopedThreadRef,
} from "@weave/contracts";
import {
  collectAssistantCitations,
  getComposerPromptLengthValidationMessage,
  serializeAssistantCitation,
} from "@weave/shared/assistantCitations";

/** Text selected in a reply, with its place in the piece of the reply it was selected in. */
export interface SelectedPassage {
  readonly text: string;
  readonly start: number;
}

/**
 * The draft with the passage quoted at its end, or why it cannot be. The native text view knows
 * only its own piece of the reply, so the quote carries no surrounding text: a reader finds it
 * again by its words, when they occur once.
 */
export function draftWithReplyQuote(
  draft: string,
  source: ScopedThreadRef & { readonly messageId: MessageId },
  passage: SelectedPassage,
): { readonly draft: string } | { readonly refusal: string } {
  // The native view puts an object character where an image or a chip's icon is.
  const text = passage.text.replaceAll("\ufffc", "");
  if (text.trim() === "") return { refusal: "The selection has no text to quote." };
  if (text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH)
    return { refusal: "The selection is too long. Select a shorter passage." };
  const quote = serializeAssistantCitation({
    version: 1,
    ...source,
    text,
    start: passage.start,
    end: passage.start + text.replace(/\s+/g, " ").length,
    prefix: "",
    suffix: "",
  });
  // The agent never gets a quote that cannot be read back, so none is added.
  if (collectAssistantCitations(quote).length !== 1)
    return { refusal: "This passage cannot be quoted." };
  const gap = draft === "" || /\s$/.test(draft) ? "" : " ";
  const next = `${draft}${gap}${quote} `;
  if (getComposerPromptLengthValidationMessage(next) !== null)
    return { refusal: "Your message would be too long with this quote. Select a shorter passage." };
  return { draft: next };
}
