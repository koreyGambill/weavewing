import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  type ArtifactAnswerContextRecord,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../../../lib/scopedEntities";
import { updateComposerDraftContent, useComposerDraft } from "../../../state/use-composer-drafts";
import {
  composerArtifactAnswerRecords,
  withComposerArtifactAnswerRecords,
} from "../questions/questionComposerDraft";
import { withStagedArtifactAnswers } from "./artifactAnswers.logic";

const draftKeyOf = (threadRef: ScopedThreadRef) =>
  scopedThreadKey(threadRef.environmentId, threadRef.threadId);

/** The context ids of the artifact answers the thread's composer draft holds. */
export function useArtifactAnswerIdsInComposer(threadRef: ScopedThreadRef): ReadonlySet<string> {
  const draft = useComposerDraft(draftKeyOf(threadRef));
  return new Set(composerArtifactAnswerRecords(draft.context).map((record) => record.contextId));
}

/**
 * Adds saved answers to the thread's own composer draft, each replacing the draft's answer to the
 * same artifact version's question. Text, attachments and other context stay. `full` when the
 * draft has no room for them, `unchanged` when it already holds them.
 */
export function stageArtifactAnswers(
  threadRef: ScopedThreadRef,
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
): "added" | "unchanged" | "full" {
  let outcome: "added" | "unchanged" | "full" = "unchanged";
  updateComposerDraftContent(draftKeyOf(threadRef), (draft) => {
    const staged = withStagedArtifactAnswers(composerArtifactAnswerRecords(draft.context), records);
    const next = staged === null ? null : withComposerArtifactAnswerRecords(draft, staged);
    if (next === null) return null;
    if ((next.context?.records.length ?? 0) > COMPOSER_CONTEXT_MAX_RECORDS) {
      outcome = "full";
      return null;
    }
    outcome = "added";
    return next;
  });
  return outcome;
}
