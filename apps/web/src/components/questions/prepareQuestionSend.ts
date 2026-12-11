import {
  composerAnsweredQuestionIds,
  composerQuestionAnswersForSend,
} from "@weave/client-runtime/state/thread-questions";
import { saveDiscussedNotes } from "@weave/client-runtime/state/waiting-item-references";
import type {
  ArtifactAnswerContextRecord,
  ComposerContextRecord,
  ThreadWorkspace,
} from "@weave/contracts";

import type { createQuestionDraftWriter, SaveQuestionDraft } from "./questionDraftWriter";

/** What Send's question step hands the send that follows it. */
export interface QuestionSendPrepared {
  /** The notes discussed cards held when Send saved them, which their references cite. */
  readonly discussNotes: ReadonlyMap<string, string>;
}

type Writer = Pick<
  ReturnType<typeof createQuestionDraftWriter<ThreadWorkspace>>,
  "flush" | "state"
>;

const newest = (workspaces: ReadonlyArray<ThreadWorkspace | null>) =>
  workspaces.reduce<ThreadWorkspace | null>(
    (best, next) => (next !== null && next.revision > (best?.revision ?? -1) ? next : best),
    null,
  );

const plural = (ids: ReadonlyArray<string>, one: string, many: string) =>
  `${ids.join(", ")} ${ids.length === 1 ? one : many}`;

/**
 * Saves the composer's question drafts and rewrites its answer chips to them through `apply`, so
 * every send path reads one source. Null, after `warn`, when a draft is unsaved or a chip no
 * longer sends; null silently when the user left the thread meanwhile.
 */
export async function prepareQuestionSend(input: {
  readonly threadId: string;
  readonly answers: ReadonlyArray<ArtifactAnswerContextRecord>;
  readonly waitingItems: ReadonlyArray<ComposerContextRecord>;
  readonly writer: Writer;
  readonly save: SaveQuestionDraft<ThreadWorkspace>;
  /** The newest workspace known for the thread, read once the saves settled. */
  readonly workspace: () => ThreadWorkspace | null;
  readonly isCurrent: () => boolean;
  readonly apply: (answers: ArtifactAnswerContextRecord[]) => void;
  readonly warn: (toast: { readonly title: string; readonly description: string }) => void;
}): Promise<QuestionSendPrepared | null> {
  const { writer, save } = input;
  const answered = composerAnsweredQuestionIds(input.threadId, input.answers);
  const [discussNotes, ...flushed] = await Promise.all([
    saveDiscussedNotes(input.waitingItems, {
      pendingNote: (questionId) => writer.state(questionId).unsaved?.notes,
      save: (questionId) => writer.flush(questionId, save),
    }),
    ...answered.map((questionId) => writer.flush(questionId, save)),
  ]);
  if (!input.isCurrent()) return null;
  const unsaved = answered.filter((questionId) => {
    const state = writer.state(questionId);
    return state.failed || state.unsaved !== null;
  });
  if (unsaved.length > 0) {
    input.warn({
      title: `${plural(unsaved, "is", "are")} not saved, so your message did not send`,
      description: "Retry the save on the card or the answer chip, then send again.",
    });
    return null;
  }
  const workspace = newest([input.workspace(), ...flushed.map((result) => result?.saved ?? null)]);
  const { records, closed } = composerQuestionAnswersForSend(
    input.threadId,
    input.answers,
    workspace,
  );
  if (closed.length > 0) {
    input.warn({
      title: "Your message did not send",
      description: `${plural(closed, "no longer takes its", "no longer take their")} answer: answered, closed, already sent or left empty. Change or remove the chip, then send again.`,
    });
    return null;
  }
  if (JSON.stringify(records) !== JSON.stringify(input.answers)) input.apply(records);
  return { discussNotes };
}
