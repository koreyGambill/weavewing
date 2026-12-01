import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  type ArtifactAnswerContextRecord,
  type ScopedThreadRef,
  type ThreadWorkspace,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../../../lib/scopedEntities";
import { updateComposerDraftContent, useComposerDraft } from "../../../state/use-composer-drafts";
import {
  composerArtifactAnswerRecords,
  withComposerArtifactAnswerRecords,
} from "../questions/questionComposerDraft";
import {
  artifactAnswerRecord,
  sameArtifactAnswer,
  withStagedArtifactAnswers,
} from "./artifactAnswers.logic";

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

/** Drops superseded, cleared or sent answers from the draft. Fresh answers are staged explicitly. */
export function removeStaleArtifactAnswers(
  threadRef: ScopedThreadRef,
  workspace: Pick<ThreadWorkspace, "artifacts" | "revision">,
) {
  updateComposerDraftContent(draftKeyOf(threadRef), (draft) => {
    const staged = composerArtifactAnswerRecords(draft.context);
    if (staged.length === 0) return null;
    const retained = staged.filter((record) => {
      if (record.answerRevision > workspace.revision) return true;
      const version = workspace.artifacts
        .find((artifact) => artifact.id === record.artifactId)
        ?.versions.find((entry) => entry.version === record.artifactVersion);
      const question = version?.questions.find((entry) => entry.id === record.questionId);
      if (!version || !question) return false;
      const saved = artifactAnswerRecord(
        threadRef.threadId,
        record.artifactId,
        version,
        question,
        version.answers[question.id],
      );
      return sameArtifactAnswer(saved, record);
    });
    return withComposerArtifactAnswerRecords(draft, retained);
  });
}
