import type { ChatAttachment } from "@weave/contracts";
import { assistantCitationsToPlainText } from "@weave/shared/assistantCitations";
import { agentFileName } from "@weave/shared/agentFileName";
import {
  replaceComposerContextReferences,
  withAgentFileNames,
} from "@weave/shared/composerContextReferences";
import { truncateAtWord } from "@weave/shared/String";

import { collectComposerModelMentions } from "../composerModelMentions.ts";

const SEED_LENGTH = 50;

export interface ThreadTitleSeedInput {
  readonly text: string;
  readonly attachments: ReadonlyArray<Pick<ChatAttachment, "type" | "name">>;
  readonly fallbackLabels?: ReadonlyArray<string | null | undefined>;
}

function normalizeTitleSeed(value: string): string {
  return assistantCitationsToPlainText(value).trim().replace(/\s+/gu, " ");
}

function modelMentionsAsSlugs(value: string): string {
  let result = "";
  let cursor = 0;
  for (const mention of collectComposerModelMentions(value)) {
    result += value.slice(cursor, mention.start) + mention.model;
    cursor = mention.end;
  }
  return result + value.slice(cursor);
}

export function threadTitleTextFromPrompt(value: string): string {
  const imageIds = new Set<string>();
  // Agents read titles too.
  const prose = replaceComposerContextReferences(
    withAgentFileNames({ text: value }),
    (reference) => {
      if (reference.kind === "image") {
        imageIds.add(reference.contextId);
        return "";
      }
      return reference.label;
    },
  );
  return (
    normalizeTitleSeed(modelMentionsAsSlugs(prose)) ||
    (imageIds.size > 0 ? (imageIds.size === 1 ? "Attached image" : "Attached images") : "")
  );
}

export function deriveThreadTitleSeed(input: ThreadTitleSeedInput): string {
  const text = threadTitleTextFromPrompt(input.text);
  if (text.length > 0) {
    return truncateAtWord(text, SEED_LENGTH);
  }

  const images = input.attachments.filter((attachment) => attachment.type === "image");
  if (images.length > 0) {
    return images.length === 1 ? "Attached image" : "Attached images";
  }

  const attachmentName = normalizeTitleSeed(agentFileName(input.attachments[0]?.name ?? "", 0));
  if (attachmentName.length > 0) {
    return truncateAtWord(`File: ${attachmentName}`, SEED_LENGTH);
  }

  for (const label of input.fallbackLabels ?? []) {
    const normalized = normalizeTitleSeed(label ?? "");
    if (normalized.length > 0) {
      return truncateAtWord(normalized, SEED_LENGTH);
    }
  }

  return "New thread";
}
