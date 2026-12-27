import { isThreadQuestionRecord } from "@weave/client-runtime/state/thread-questions";
import type {
  ArtifactAnswerContextRecord,
  ComposerContextRecord,
  OrchestrationMessageContext,
} from "@weave/contracts";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
  replaceComposerContextReferences,
} from "@weave/shared/composerContextReferences";

interface DraftContent {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}

const isArtifactAnswer = (record: ComposerContextRecord): record is ArtifactAnswerContextRecord =>
  record.kind === "artifact-answer" && !("payload" in record);

/** The question answers and discussions a draft's context carries, in order. */
export function composerQuestionRecords(
  context: OrchestrationMessageContext | undefined,
): ArtifactAnswerContextRecord[] {
  return (context?.records ?? []).filter(
    (record): record is ArtifactAnswerContextRecord =>
      isArtifactAnswer(record) && isThreadQuestionRecord(record),
  );
}

/**
 * The agent question a composer chip stands for, from its reference `source`: an answer chip's
 * question, or a Discuss reference's. Null for any other chip.
 */
export function composerQuestionChipId(
  source: string,
  context: OrchestrationMessageContext | undefined,
): string | null {
  const contextId = collectComposerContextReferences(source)[0]?.contextId;
  const record = context?.records.find((entry) => entry.contextId === contextId);
  if (record === undefined) return null;
  if (isArtifactAnswer(record) && isThreadQuestionRecord(record)) return record.questionId;
  if (record.kind === "waiting-item" && "itemKind" in record && record.itemKind === "question")
    return record.key;
  return null;
}

/** The answers to questions embedded in artifacts that a draft's context carries, in order. */
export function composerArtifactAnswerRecords(
  context: OrchestrationMessageContext | undefined,
): ArtifactAnswerContextRecord[] {
  return (context?.records ?? []).filter(
    (record): record is ArtifactAnswerContextRecord =>
      isArtifactAnswer(record) && !isThreadQuestionRecord(record),
  );
}

/** `text` without the references to `contextIds`, each with the space beside it. */
export function withoutContextReferences(text: string, contextIds: ReadonlySet<string>): string {
  let result = text;
  const occurrences = collectComposerContextReferences(text).filter((occurrence) =>
    contextIds.has(occurrence.contextId),
  );
  for (const occurrence of occurrences.reverse()) {
    let { start, end } = occurrence;
    if (result[end] === " ") end += 1;
    if ((end === occurrence.end || end === result.length) && result[start - 1] === " ") start -= 1;
    result = result.slice(0, start) + result.slice(end);
  }
  return result;
}

/**
 * A draft whose question records are exactly `next`: a record that left loses its reference, a
 * record whose context id stays is replaced in place, and a new one is referenced at the end of
 * the text. Other context is untouched. Null when nothing changed.
 */
export function withComposerQuestionRecords(
  draft: DraftContent,
  next: ReadonlyArray<ArtifactAnswerContextRecord>,
): { readonly text: string; readonly context: OrchestrationMessageContext | undefined } | null {
  return withComposerRecords(draft, composerQuestionRecords(draft.context), next);
}

/** As {@link withComposerQuestionRecords}, for the answers to questions embedded in artifacts. */
export function withComposerArtifactAnswerRecords(
  draft: DraftContent,
  next: ReadonlyArray<ArtifactAnswerContextRecord>,
): { readonly text: string; readonly context: OrchestrationMessageContext | undefined } | null {
  return withComposerRecords(draft, composerArtifactAnswerRecords(draft.context), next);
}

function withComposerRecords(
  draft: DraftContent,
  current: ReadonlyArray<ArtifactAnswerContextRecord>,
  next: ReadonlyArray<ArtifactAnswerContextRecord>,
): { readonly text: string; readonly context: OrchestrationMessageContext | undefined } | null {
  const nextById = new Map(next.map((record) => [record.contextId, record]));
  const currentById = new Map(current.map((record) => [record.contextId, record]));
  const removed = new Set(
    current.flatMap((record) => (nextById.has(record.contextId) ? [] : [record.contextId])),
  );
  const added = next.filter((record) => !currentById.has(record.contextId));
  const replaced = current.some((record) => {
    const fresh = nextById.get(record.contextId);
    return fresh !== undefined && fresh !== record;
  });
  if (removed.size === 0 && added.length === 0 && !replaced) return null;

  let text = withoutContextReferences(draft.text, removed);
  text = replaceComposerContextReferences(text, (reference) => {
    const prior = currentById.get(reference.contextId);
    const fresh = nextById.get(reference.contextId);
    return prior && fresh && isThreadQuestionRecord(fresh) && prior.label !== fresh.label
      ? formatComposerContextReference(fresh)
      : reference.source;
  });
  for (const record of added) {
    text += `${text.length > 0 && !/\s$/.test(text) ? " " : ""}${formatComposerContextReference(record)} `;
  }
  const records = [
    ...(draft.context?.records ?? []).flatMap((record) => {
      if (removed.has(record.contextId)) return [];
      return [nextById.get(record.contextId) ?? record];
    }),
    ...added,
  ];
  return { text, context: records.length > 0 ? { version: 1, records } : undefined };
}
