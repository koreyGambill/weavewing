import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  threadQuestionHasDraft,
  threadQuestionsInComposer,
} from "@weave/client-runtime/state/thread-questions";
import type {
  ArtifactAnswerContextRecord,
  MessageId,
  ScopedThreadRef,
  ThreadQuestion,
  ThreadWorkspace,
  WaitingItemContextRecord,
} from "@weave/contracts";
import { create } from "zustand";

interface ThreadSentAnswers {
  /** Each drafted answer the workspace holds, by question, as `draftedAnswerVersion` reads it. */
  readonly drafts: ReadonlyMap<string, string>;
  /** Answers a message took along that the workspace still calls drafts. */
  readonly onTheWay: ReadonlyMap<string, { readonly version: string; readonly in: MessageId }>;
  /** Drafts the last message left without. */
  readonly leftOut: ReadonlyMap<string, string>;
}

const NOTHING_SENT: ThreadSentAnswers = {
  drafts: new Map(),
  onTheWay: new Map(),
  leftOut: new Map(),
};

const useSentAnswersStore = create<Record<string, ThreadSentAnswers>>(() => ({}));

const update = (
  threadRef: ScopedThreadRef,
  change: (current: ThreadSentAnswers) => ThreadSentAnswers,
) =>
  useSentAnswersStore.setState((state) => {
    const key = scopedThreadKey(threadRef);
    return { [key]: change(state[key] ?? NOTHING_SENT) };
  });

/** Tells a changed answer to a question from the one that was sent. */
const draftedAnswerVersion = ({ answer }: Pick<ThreadQuestion, "answer">) =>
  JSON.stringify([answer?.chosenOptionIds, answer?.notes]);

const keepWhere = <V>(map: ReadonlyMap<string, V>, keep: (id: string, value: V) => boolean) =>
  new Map([...map].filter(([id, value]) => keep(id, value)));

/** Follows the workspace: an answer it no longer calls a draft has arrived or is gone. */
export function settleSentAnswers(
  threadRef: ScopedThreadRef,
  { questions }: Pick<ThreadWorkspace, "questions">,
) {
  const drafts = new Map(
    questions
      .filter(threadQuestionHasDraft)
      .map((question) => [question.id, draftedAnswerVersion(question)]),
  );
  update(threadRef, ({ onTheWay, leftOut }) => ({
    drafts,
    onTheWay: keepWhere(onTheWay, (id) => drafts.has(id)),
    leftOut: keepWhere(leftOut, (id, version) => drafts.get(id) === version),
  }));
}

type AnswersSentListener = (threadRef: ScopedThreadRef, questionIds: ReadonlySet<string>) => void;
const answersSentListeners = new Set<AnswersSentListener>();

/** Calls `listener` as a message leaves with answers to a thread's questions. */
export function onAnswersSent(listener: AnswersSentListener): () => void {
  answersSentListeners.add(listener);
  return () => {
    answersSentListeners.delete(listener);
  };
}

/** The questions a composer's message answers or discusses. */
export const questionsInMessage = (
  threadRef: ScopedThreadRef,
  composer: {
    readonly artifactAnswers: ReadonlyArray<ArtifactAnswerContextRecord>;
    readonly waitingItems: ReadonlyArray<WaitingItemContextRecord>;
  },
): ReadonlySet<string> =>
  new Set([
    ...threadQuestionsInComposer(composer.artifactAnswers, threadRef.threadId).keys(),
    ...composer.waitingItems.flatMap((item) => (item.itemKind === "question" ? [item.key] : [])),
  ]);

/** Records which drafts a message takes along from its composer; it leaves the others behind. */
export function markAnswersSent(
  threadRef: ScopedThreadRef,
  messageId: MessageId,
  composer: Parameters<typeof questionsInMessage>[1],
) {
  const sent = questionsInMessage(threadRef, composer);
  update(threadRef, ({ drafts, onTheWay }) => {
    const taken = [...drafts].filter(([id]) => sent.has(id));
    const next = new Map([
      ...onTheWay,
      ...taken.map(([id, version]) => [id, { version, in: messageId }] as const),
    ]);
    return {
      drafts,
      onTheWay: next,
      leftOut: keepWhere(drafts, (id, version) => next.get(id)?.version !== version),
    };
  });
  if (sent.size > 0) for (const listener of answersSentListeners) listener(threadRef, sent);
}

/** Forgets a message that failed or was taken back, so its answers wait again. */
export function markAnswersUnsent(threadRef: ScopedThreadRef, messageId: MessageId) {
  update(threadRef, ({ drafts, onTheWay }) => ({
    drafts,
    onTheWay: keepWhere(onTheWay, (_, answer) => answer.in !== messageId),
    leftOut: new Map(),
  }));
}

/** Whether a message has the question's answer as it stands, or the last one left without it. */
export function useSentAnswers(threadRef: ScopedThreadRef) {
  const { onTheWay, leftOut } = useSentAnswersStore(
    (state) => state[scopedThreadKey(threadRef)] ?? NOTHING_SENT,
  );
  return {
    isOnTheWay: (question: ThreadQuestion) =>
      onTheWay.get(question.id)?.version === draftedAnswerVersion(question),
    wasLeftOut: (question: ThreadQuestion) =>
      leftOut.get(question.id) === draftedAnswerVersion(question),
  };
}
