import {
  EnvironmentAuthorizationError,
  ThreadWorkspaceError,
  type ArtifactAnswer,
  type ArtifactAnswerContextRecord,
  type ArtifactQuestion,
  type ThreadArtifactVersion,
  type ThreadWorkspace,
} from "@t3tools/contracts";
import { toComposerContextId } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";

export interface ArtifactAnswerDraft {
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly notes: string;
}

export type ArtifactAnswerStatus = "unsaved" | "sent" | "in-composer" | "saved" | "unanswered";

export const ARTIFACT_ANSWER_STATUS_LABELS: Record<ArtifactAnswerStatus, string> = {
  unsaved: "Unsaved answer",
  sent: "Sent to chat",
  "in-composer": "In composer",
  saved: "Answered · saved",
  unanswered: "Unanswered",
};

const hasContent = (answer: ArtifactAnswerDraft) =>
  answer.chosenOptionIds.length > 0 || answer.notes.trim() !== "";

/**
 * The composer record for a saved, unsent answer, built exactly as web and desktop build it so the
 * server recognizes the sent message and marks the answer submitted. Null for a submitted or empty
 * answer.
 */
export function artifactAnswerRecord(
  threadId: string,
  artifactId: string,
  version: Pick<ThreadArtifactVersion, "version" | "title">,
  question: ArtifactQuestion,
  answer: ArtifactAnswer | undefined,
): ArtifactAnswerContextRecord | null {
  if (!answer || answer.submittedAt || !hasContent(answer)) return null;
  const answerRevision = answer.draftRevision ?? 0;
  return {
    version: 1,
    kind: "artifact-answer",
    contextId: toComposerContextId(
      `answer_${threadId}:${artifactId}:${version.version}:${question.id}:${answerRevision}`,
    ),
    label: `${version.title}: ${question.prompt}`.slice(0, 200),
    artifactId,
    title: version.title.slice(0, 200),
    artifactVersion: version.version,
    questionId: question.id,
    answerRevision,
    question: question.prompt,
    choice: question.options
      .filter((option) => answer.chosenOptionIds.includes(option.id))
      .map((option) => option.label)
      .join(", "),
    note: answer.notes,
  };
}

/** The records for every saved, unsent answer of one artifact version, in question order. */
export function artifactAnswerRecords(
  threadId: string,
  artifactId: string,
  version: Pick<ThreadArtifactVersion, "version" | "title" | "questions" | "answers">,
): ReadonlyArray<ArtifactAnswerContextRecord> {
  return version.questions.flatMap((question) => {
    const record = artifactAnswerRecord(
      threadId,
      artifactId,
      version,
      question,
      version.answers[question.id],
    );
    return record === null ? [] : [record];
  });
}

const answerSlot = (record: ArtifactAnswerContextRecord) =>
  JSON.stringify([record.artifactId, record.artifactVersion, record.questionId]);

/** Compares the revision and fields used to match a staged answer to its saved answer. */
export function sameArtifactAnswer(
  saved: ArtifactAnswerContextRecord | null | undefined,
  staged: ArtifactAnswerContextRecord,
): boolean {
  return (
    saved?.answerRevision === staged.answerRevision &&
    saved.choice === staged.choice &&
    saved.note === staged.note &&
    saved.question === staged.question
  );
}

/**
 * `current` with `incoming` staged: a record for the same artifact, version and question is
 * replaced in place, so an edited answer never sits beside its older revision. Null when nothing
 * changes.
 */
export function withStagedArtifactAnswers(
  current: ReadonlyArray<ArtifactAnswerContextRecord>,
  incoming: ReadonlyArray<ArtifactAnswerContextRecord>,
): ReadonlyArray<ArtifactAnswerContextRecord> | null {
  const bySlot = new Map(incoming.map((record) => [answerSlot(record), record]));
  const placed = new Set<string>();
  let changed = false;
  const next = current.map((record) => {
    const slot = answerSlot(record);
    const fresh = bySlot.get(slot);
    if (fresh === undefined) return record;
    placed.add(slot);
    if (fresh.contextId === record.contextId && sameArtifactAnswer(fresh, record)) return record;
    changed = true;
    return fresh;
  });
  const added = incoming.filter((record) => !placed.has(answerSlot(record)));
  return changed || added.length > 0 ? [...next, ...added] : null;
}

/** What a question's status pill says, from its unsaved edit, saved answer and the composer. */
export function artifactAnswerStatus(
  edited: boolean,
  saved: ArtifactAnswer | undefined,
  inComposer: boolean,
): ArtifactAnswerStatus {
  if (edited) return "unsaved";
  if (saved?.submittedAt) return "sent";
  if (saved && hasContent(saved)) return inComposer ? "in-composer" : "saved";
  return "unanswered";
}

export type ArtifactAnswersSync =
  | { readonly kind: "ready"; readonly version: ThreadArtifactVersion }
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "newer"; readonly latest: number };

/**
 * Whether the workspace's answers belong to the version shown: its latest version of the artifact
 * must be the same one, or the answers and the revision a save sends would be another version's.
 */
export function artifactAnswersSync(
  workspace: Pick<ThreadWorkspace, "artifacts"> | null | undefined,
  artifactId: string,
  shown: number,
): ArtifactAnswersSync {
  if (workspace == null) return { kind: "loading" };
  const latest = workspace.artifacts.find((entry) => entry.id === artifactId)?.versions.at(-1);
  if (latest === undefined) return { kind: "missing" };
  if (latest.version > shown) return { kind: "newer", latest: latest.version };
  // A workspace read older than the artifact read has yet to catch up.
  if (latest.version < shown) return { kind: "loading" };
  return { kind: "ready", version: latest };
}

/** The save body: every edited answer, unsent, in the server's shape. */
export function artifactAnswersToSave(
  drafts: Readonly<Record<string, ArtifactAnswerDraft>>,
): Record<string, ArtifactAnswer> {
  return Object.fromEntries(
    Object.entries(drafts).map(([id, draft]) => [
      id,
      { chosenOptionIds: [...draft.chosenOptionIds], notes: draft.notes, submittedAt: null },
    ]),
  );
}

type ArtifactAnswerSaveFailure =
  | { readonly kind: "conflict"; readonly currentRevision: number | null }
  | { readonly kind: "denied" }
  | { readonly kind: "failed"; readonly message: string };

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isWorkspaceError = Schema.is(ThreadWorkspaceError);

/** Why a save was refused, so the editor can keep the edits and say what to do next. */
export function artifactAnswerSaveFailure(failure: unknown): ArtifactAnswerSaveFailure {
  if (isAuthorizationError(failure)) return { kind: "denied" };
  if (isWorkspaceError(failure) && failure.code === "conflict")
    return { kind: "conflict", currentRevision: failure.currentRevision ?? null };
  const message =
    isWorkspaceError(failure) || failure instanceof Error ? failure.message : String(failure);
  return { kind: "failed", message };
}
