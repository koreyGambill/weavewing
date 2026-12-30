import {
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  THREAD_QUESTIONS_REFRESH_REQUEST,
  questionCorrectionChains,
  threadQuestionAgentWithdrew,
  threadQuestionAnswerable,
  threadQuestionTitle,
  type ArtifactAnswerContextRecord,
  type QuestionCorrectionChain,
  type ThreadQuestion,
} from "@weave/contracts";
import {
  questionRecordDisplayRef,
  sanitizeComposerContextLabel,
  toComposerContextId,
} from "@weave/shared/composerContextReferences";

export { questionCorrectionChains, type QuestionCorrectionChain } from "@weave/contracts";

/** One record per question for lists whose ordering and actions follow the latest state. */
export function currentThreadQuestions(questions: readonly ThreadQuestion[]) {
  const chains = questionCorrectionChains(questions);
  return questions.filter((question) => (chains.get(question.id)?.latest ?? question) === question);
}

export type ThreadQuestionSection = "waiting" | "deferred" | "closed";

export const THREAD_QUESTION_SECTIONS: ReadonlyArray<ThreadQuestionSection> = [
  "waiting",
  "deferred",
  "closed",
];

function threadQuestionSection(question: Pick<ThreadQuestion, "state">) {
  return question.state === "open"
    ? "waiting"
    : question.state === "deferred"
      ? "deferred"
      : "closed";
}

type DraftFields = Pick<ThreadQuestion, "state" | "answer" | "sentInMessageId" | "userChangedAt">;

/** A user message carries the answer and its turn has not started. */
function threadQuestionIsSent(question: DraftFields): boolean {
  return threadQuestionAnswerable(question) && question.sentInMessageId !== undefined;
}

/** A saved answer nothing has carried yet: a choice or a note. */
export function threadQuestionHasDraft(question: DraftFields) {
  const answer = question.answer;
  return (
    threadQuestionAnswerable(question) &&
    question.sentInMessageId === undefined &&
    answer !== null &&
    answer.submittedAt === null &&
    (answer.chosenOptionIds.length > 0 || answer.notes.trim() !== "")
  );
}

/** Waiting and deferred oldest first, as asked; closed newest first, so recent outcomes lead. */
export function sectionThreadQuestions<Q extends Pick<ThreadQuestion, "state" | "closedAt">>(
  questions: ReadonlyArray<Q>,
): Record<ThreadQuestionSection, Q[]> {
  const sections: Record<ThreadQuestionSection, Q[]> = { waiting: [], deferred: [], closed: [] };
  for (const question of questions) sections[threadQuestionSection(question)].push(question);
  sections.closed.reverse();
  sections.closed.sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""));
  return sections;
}

/** Sent answers no longer wait on the user, so they leave `waiting` and `deferred`. */
export function threadQuestionCounts(questions: ReadonlyArray<DraftFields>) {
  let waiting = 0;
  let deferred = 0;
  let drafted = 0;
  for (const question of questions) {
    if (threadQuestionIsSent(question)) continue;
    if (question.state === "open") waiting++;
    else if (question.state === "deferred") deferred++;
    // A question the agent withdrew stays answerable on its card but no longer waits on the user.
    if (question.state !== "withdrawn" && threadQuestionHasDraft(question)) drafted++;
  }
  return { waiting, deferred, drafted };
}

export type ThreadQuestionStatus =
  | "open"
  | "deferred"
  | "drafted"
  | "in-composer"
  | "comment-in-composer"
  | "sent"
  | "discussing"
  | "received"
  | "recorded"
  | "dismissed"
  | "withdrawn"
  | "replaced";

/**
 * Where a question's answer or discussion is; `inComposer` is what this device's composer holds
 * for it: its answer, or a Discuss reference (an older draft may hold a comment instead). A sent
 * discussion outranks the draft, so a chosen option still reads as discussing.
 */
export function threadQuestionStatus(
  question: Pick<
    ThreadQuestion,
    "state" | "answer" | "answeredBy" | "sentInMessageId" | "discussedInMessageId" | "userChangedAt"
  >,
  inComposer: "answer" | "discuss" | undefined,
): ThreadQuestionStatus {
  switch (question.state) {
    case "answered":
      return question.answeredBy === "agent" ? "recorded" : "received";
    case "withdrawn":
      if (!threadQuestionAgentWithdrew(question)) return "dismissed";
      if (threadQuestionIsSent(question)) return "sent";
      if (inComposer === "answer" && threadQuestionHasDraft(question)) return "in-composer";
      return "withdrawn";
    case "replaced":
      return "replaced";
    case "open":
    case "deferred":
      if (threadQuestionIsSent(question)) return "sent";
      if (inComposer === "discuss") return "comment-in-composer";
      if (inComposer === "answer" && threadQuestionHasDraft(question)) return "in-composer";
      if (question.discussedInMessageId !== undefined) return "discussing";
      // A snoozed question reads as snoozed; its draft waits with it.
      if (question.state === "deferred") return "deferred";
      return threadQuestionHasDraft(question) ? "drafted" : "open";
  }
}

/** A composer prompt with the questions refresh request after its text, unless it already has it. */
export function withQuestionsRefreshRequest(prompt: string): string {
  if (prompt.includes(THREAD_QUESTIONS_REFRESH_REQUEST)) return prompt;
  return prompt.trim()
    ? `${prompt.trimEnd()}\n\n${THREAD_QUESTIONS_REFRESH_REQUEST}`
    : THREAD_QUESTIONS_REFRESH_REQUEST;
}

/** The question `id` replaced, or null when it replaced none. */
export function threadQuestionReplaced<Q extends Pick<ThreadQuestion, "id" | "replacedBy">>(
  questions: ReadonlyArray<Q>,
  id: string,
): Q | null {
  return questions.find((question) => question.replacedBy === id) ?? null;
}

const isQuestionAnswer = (record: ArtifactAnswerContextRecord) =>
  record.artifactId === THREAD_QUESTIONS_ARTIFACT_ID;
const isQuestionComment = (record: ArtifactAnswerContextRecord) =>
  record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID;
/** A composer record that answers or discusses an agent question, not another artifact's answer. */
export const isThreadQuestionRecord = (record: ArtifactAnswerContextRecord) =>
  isQuestionAnswer(record) || isQuestionComment(record);
const isQuestionRecord = isThreadQuestionRecord;

/** What a composer holds for each question: its answer, or a comment to discuss it. */
export function threadQuestionsInComposer(
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
  threadId?: string,
): ReadonlyMap<string, "answer" | "discuss"> {
  return new Map(
    records
      .filter((record) =>
        threadId === undefined
          ? isQuestionRecord(record)
          : isQuestionRecordForThread(threadId, record),
      )
      .map((record) => [record.questionId, isQuestionAnswer(record) ? "answer" : "discuss"]),
  );
}

/** Joins the chosen option labels in an answer record's `choice`. */
const CHOICE_SEPARATOR = ", ";

const answerContextId = (threadId: string, questionId: string) =>
  toComposerContextId(`answer_${threadId}:${questionId}`);

const commentContextId = (threadId: string, questionId: string) =>
  toComposerContextId(`comment_${threadId}:${questionId}`);

const isQuestionRecordForThread = (threadId: string, record: ArtifactAnswerContextRecord) =>
  isQuestionRecord(record) &&
  record.contextId ===
    (isQuestionAnswer(record) ? answerContextId : commentContextId)(threadId, record.questionId);

export function threadQuestionAnswerLabel(prompt: string, displayRef: string): string {
  return sanitizeComposerContextLabel(
    `${displayRef}: ${threadQuestionTitle(prompt)}`,
    "artifact-answer",
  );
}

/**
 * The composer record that carries a question's draft, or null without a draft. Its context id
 * is fixed per question, so a changed draft replaces the chip instead of adding another.
 */
export function threadQuestionAnswerRecord(
  threadId: string,
  question: Pick<
    ThreadQuestion,
    "id" | "prompt" | "options" | "state" | "answer" | "sentInMessageId"
  >,
  displayRef = question.id,
): ArtifactAnswerContextRecord | null {
  const answer = question.answer;
  if (answer === null || !threadQuestionHasDraft(question)) return null;
  const title = `${question.id}: ${threadQuestionTitle(question.prompt)}`;
  return {
    version: 1,
    kind: "artifact-answer",
    contextId: answerContextId(threadId, question.id),
    label: threadQuestionAnswerLabel(question.prompt, displayRef),
    artifactId: THREAD_QUESTIONS_ARTIFACT_ID,
    questionId: question.id,
    answerRevision: answer.draftRevision ?? 0,
    title: title.slice(0, 200),
    artifactVersion: 1,
    question: question.prompt,
    choice: question.options
      .filter((option) => answer.chosenOptionIds.includes(option.id))
      .map((option) => option.label)
      .join(CHOICE_SEPARATOR),
    note: answer.notes,
  };
}

/**
 * The options a sent answer chose: the stored answer when it is the one this message sent,
 * otherwise the options whose labels the record's choice lists. None when a label contains the
 * separator itself, since the choice then cannot be split back into labels.
 */
export function sentAnswerChosenOptionIds(
  question: Pick<ThreadQuestion, "options" | "answer" | "sentInMessageId">,
  sent: {
    readonly messageId?: string;
    readonly answerRevision: number;
    readonly choice: string;
  },
): ReadonlyArray<string> {
  const stored = question.answer;
  if (
    stored !== null &&
    ((sent.messageId !== undefined && question.sentInMessageId === sent.messageId) ||
      (stored.draftRevision !== undefined && stored.draftRevision === sent.answerRevision))
  )
    return stored.chosenOptionIds;
  const { options } = question;
  if (sent.choice === "" || options.some((option) => option.label.includes(CHOICE_SEPARATOR)))
    return [];
  const labels = new Set(sent.choice.split(CHOICE_SEPARATOR));
  return options.filter((option) => labels.has(option.label)).map((option) => option.id);
}

/**
 * The composer record that discusses a question without answering it: the note alone, so a
 * chosen option stays a draft. Null without a note, or once the question no longer waits.
 */
export function threadQuestionDiscussRecord(
  threadId: string,
  question: Pick<ThreadQuestion, "id" | "prompt" | "state" | "answer" | "sentInMessageId">,
  displayRef = question.id,
): ArtifactAnswerContextRecord | null {
  const note = question.answer?.notes.trim() ?? "";
  if (
    note === "" ||
    (question.state !== "open" && question.state !== "deferred") ||
    question.sentInMessageId !== undefined
  )
    return null;
  const title = `${question.id} · discuss: ${threadQuestionTitle(question.prompt)}`;
  return {
    version: 1,
    kind: "artifact-answer",
    contextId: commentContextId(threadId, question.id),
    label: sanitizeComposerContextLabel(
      `${displayRef} · discuss: ${threadQuestionTitle(question.prompt)}`,
      "artifact-answer",
    ),
    artifactId: THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
    questionId: question.id,
    answerRevision: question.answer?.draftRevision ?? 0,
    title: title.slice(0, 200),
    artifactVersion: 1,
    question: question.prompt,
    choice: "",
    note,
  };
}

const agentHasAnswer = (question: ThreadQuestion) =>
  question.state === "answered" &&
  question.answeredBy === "user" &&
  question.sentInMessageId !== undefined;

/**
 * A composer's question records brought up to date with a snapshot at least as new as each chip's
 * draft, or null when unchanged. One whose question closed, was sent or emptied leaves, unless
 * `keepAnswers` keeps answers whose chips show that. An answer the agent received always leaves:
 * a browser that ended abruptly can bring back a draft that was sent.
 */
export function syncComposerQuestionAnswers(
  threadId: string,
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
  workspace: { readonly revision: number; readonly questions: ReadonlyArray<ThreadQuestion> },
  options: { readonly keepAnswers?: boolean } = {},
): ArtifactAnswerContextRecord[] | null {
  let changed = false;
  const next = records.flatMap((record) => {
    if (!isQuestionRecordForThread(threadId, record)) return [record];
    const question = workspace.questions.find((entry) => entry.id === record.questionId);
    // Another tile can hold an older snapshot: one older than the chip's draft changes nothing.
    if (question === undefined || workspace.revision < record.answerRevision) return [record];
    // Null once the question is closed or sent, or its draft no longer carries anything.
    const displayRef = questionComposerDisplayRef(
      question.id,
      workspace.questions,
      questionRecordDisplayRef(record),
    );
    const fresh = isQuestionAnswer(record)
      ? threadQuestionAnswerRecord(threadId, question, displayRef)
      : threadQuestionDiscussRecord(threadId, question, displayRef);
    if (fresh === null) {
      if (options.keepAnswers === true && isQuestionAnswer(record) && !agentHasAnswer(question))
        return [record];
      changed = true;
      return [];
    }
    if (fresh.answerRevision < record.answerRevision) return [record];
    if (fresh.answerRevision === record.answerRevision) {
      if (questionRecordDisplayRef(record) === displayRef) return [record];
      changed = true;
      return [{ ...record, label: fresh.label }];
    }
    changed = true;
    return [fresh];
  });
  return changed ? next : null;
}

/**
 * `records` with `record` added, replacing whatever the composer held for the same question, so
 * a question has an answer or a discussion there, never both.
 */
export function withComposerQuestionAnswer(
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
  record: ArtifactAnswerContextRecord,
): ArtifactAnswerContextRecord[] {
  return withScopedComposerQuestionAnswer(records, record);
}

export function withScopedComposerQuestionAnswer(
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
  record: ArtifactAnswerContextRecord,
  threadId?: string,
): ArtifactAnswerContextRecord[] {
  const local = threadId !== undefined && isQuestionRecordForThread(threadId, record);
  const index = records.findIndex(
    (entry) =>
      isQuestionRecord(entry) &&
      entry.questionId === record.questionId &&
      (threadId === undefined ||
        entry.contextId === record.contextId ||
        (local && isQuestionRecordForThread(threadId, entry))),
  );
  if (index < 0) return [...records, record];
  return records.map((entry, position) => (position === index ? record : entry));
}

export function withoutComposerQuestionAnswer(
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
  questionId: string,
  threadId?: string,
): ArtifactAnswerContextRecord[] {
  return records.filter(
    (entry) =>
      entry.questionId !== questionId ||
      !(threadId === undefined
        ? isQuestionRecord(entry)
        : isQuestionRecordForThread(threadId, entry)),
  );
}

/**
 * Where an answer chip's question stands, which the chip shows and Send carries instead of the
 * record's copy: `draft` waits with a saved draft, `sent` already went in a message, `empty` holds
 * nothing, `closed` no longer waits, and `unknown` means only the copy is known (questions not
 * loaded, or a chip from another thread). Null for a record answering no thread question.
 */
export type ComposerQuestionAnswer =
  | { readonly status: "draft" | "sent" | "empty"; readonly question: ThreadQuestion }
  | { readonly status: "closed"; readonly question: ThreadQuestion | null }
  | { readonly status: "unknown" };

export function composerQuestionAnswer(
  threadId: string,
  record: ArtifactAnswerContextRecord,
  questions: ReadonlyArray<ThreadQuestion> | null,
): ComposerQuestionAnswer | null {
  if (!isQuestionAnswer(record)) return null;
  if (questions === null || record.contextId !== answerContextId(threadId, record.questionId))
    return { status: "unknown" };
  const question = questions.find((entry) => entry.id === record.questionId) ?? null;
  if (question === null || !threadQuestionAnswerable(question))
    return { status: "closed", question };
  if (question.sentInMessageId !== undefined) return { status: "sent", question };
  return { status: threadQuestionHasDraft(question) ? "draft" : "empty", question };
}

export function questionComposerDisplayRef(
  questionId: string,
  questions: readonly ThreadQuestion[],
  fallback = questionId,
): string {
  return questionCorrectionChains(questions).get(questionId)?.prior[0]?.id ?? fallback;
}

export function submittedCorrectionRef(
  record: ArtifactAnswerContextRecord,
  messageId: string,
  corrections: ReadonlyMap<string, QuestionCorrectionChain>,
): string | undefined {
  const chain = corrections.get(record.questionId);
  if (
    chain &&
    [chain.latest, ...chain.prior].some(
      (question) =>
        question.id === record.questionId &&
        question.prompt === record.question &&
        question.sentInMessageId === messageId,
    )
  )
    return chain.prior[0]?.id;
}

/** How many characters of the question and of the answer a chip shows. */
export interface QuestionChipRoom {
  readonly question: number;
  readonly answer: number;
}
const CHIP_ROOM: QuestionChipRoom = { question: 28, answer: 28 };

/** A question's title or chosen options cut to fit a chip, at a word where one is near. */
function chipText(text: string, max: number): string {
  const title = text.replace(/\s+/g, " ").trim();
  if (title.length <= max) return title;
  const cut = title.slice(0, max);
  const space = cut.lastIndexOf(" ");
  const kept = space > max / 2 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\s,;:·]+$/u, "")}…`;
}

/**
 * A question chip's label: id, short title and the chosen options' text, such as `Q1 · Merge
 * checks · Lint, Unit tests`, the same in the composer and in a sent message. `note` says to show
 * the note glyph beside it, where the note is not itself the answer the text shows. Without
 * the question, such as in a sent message, the options are named by the text the record carries.
 */
export function threadQuestionChipLabel(
  record: ArtifactAnswerContextRecord,
  answer: ComposerQuestionAnswer | null,
  ref = questionRecordDisplayRef(record),
  room = CHIP_ROOM,
): { readonly text: string; readonly note: boolean } | null {
  const parts = threadQuestionChipParts(record, answer, ref, room);
  if (parts === null) return null;
  const { question, answer: said, note } = parts;
  return { text: said === null ? question : `${question} · ${said}`, note };
}

/** The label's two halves, for a place that has room to show the answer beside the chip. */
export function threadQuestionChipParts(
  record: ArtifactAnswerContextRecord,
  answer: ComposerQuestionAnswer | null,
  ref = questionRecordDisplayRef(record),
  room = CHIP_ROOM,
): {
  readonly question: string;
  readonly answer: string | null;
  readonly note: boolean;
} | null {
  if (!isQuestionRecord(record)) return null;
  const question = `${ref} · ${chipText(record.question, room.question)}`;
  const parts = (said: string | null, notes = "") => ({
    question,
    answer: said,
    note: notes.trim() !== "",
  });
  const noteAlone = (notes: string) => {
    const words = threadQuestionNoteWithoutImageMarkers(record.questionId, notes);
    return parts(words.trim() === "" ? "note only" : chipText(words, room.answer));
  };
  if (isQuestionComment(record)) return parts("discuss", record.note);
  if (answer === null || answer.status === "unknown") {
    if (record.choice.trim() !== "")
      return parts(chipText(record.choice, room.answer), record.note);
    return record.note.trim() === "" ? parts(null) : noteAlone(record.note);
  }
  if (answer.status === "closed") return parts("no longer waiting");
  const asked = answer.question;
  const [chosen, notes] =
    answer.status === "sent"
      ? [sentAnswerChosenOptionIds(asked, record), record.note]
      : [asked.answer?.chosenOptionIds ?? [], asked.answer?.notes ?? ""];
  const picks = asked.options.filter((option) => chosen.includes(option.id));
  if (picks.length > 0)
    return parts(chipText(picks.map((option) => option.label).join(", "), room.answer), notes);
  return notes.trim() === "" ? parts("no answer yet") : noteAlone(notes);
}

/** The questions of `threadId` the composer answers, whose drafts Send saves first. */
export function composerAnsweredQuestionIds(
  threadId: string,
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
): string[] {
  return records.flatMap((record) =>
    isQuestionAnswer(record) && record.contextId === answerContextId(threadId, record.questionId)
      ? [record.questionId]
      : [],
  );
}

/**
 * A composer's question answers as Send carries them, each rebuilt from its saved draft in the
 * Answer button's shape. `closed` names the chips that must not go: their question no longer
 * waits, already went, or holds nothing. Other records, and chips `workspace` cannot speak for, pass.
 */
export function composerQuestionAnswersForSend(
  threadId: string,
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
  workspace: {
    readonly revision: number;
    readonly questions: ReadonlyArray<ThreadQuestion>;
  } | null,
): { readonly records: ArtifactAnswerContextRecord[]; readonly closed: string[] } {
  const closed: string[] = [];
  const next = records.flatMap((record) => {
    const answer = composerQuestionAnswer(threadId, record, workspace?.questions ?? null);
    if (answer === null || answer.status === "unknown") return [record];
    if (workspace !== null && workspace.revision < record.answerRevision) return [record];
    const displayRef = questionComposerDisplayRef(
      record.questionId,
      workspace?.questions ?? [],
      questionRecordDisplayRef(record),
    );
    const fresh =
      answer.status === "draft"
        ? threadQuestionAnswerRecord(threadId, answer.question, displayRef)
        : null;
    if (fresh === null) {
      closed.push(record.questionId);
      return [];
    }
    return [fresh];
  });
  return { records: next, closed };
}

/** `records` without question answers or discussions, or null when it holds none. */
export function withoutThreadQuestionRecords(
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
): ArtifactAnswerContextRecord[] | null {
  const next = records.filter((record) => !isQuestionRecord(record));
  return next.length === records.length ? null : next;
}

/** What a question's note says where its `number`th pasted image belongs, such as `[Q1 image 1]`. */
export function threadQuestionImageMarker(questionId: string, number: number): string {
  return `[${questionId} image ${number}]`;
}

/**
 * The file name a question's pasted image travels under, such as `Q1-image-1.png`. Providers name
 * each attachment to the model, so the name pairs the image with the marker in the note.
 */
export function threadQuestionImageName(
  questionId: string,
  number: number,
  extension: string,
): string {
  return `${questionId}-image-${number}.${extension}`;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The number of `questionId`'s image called `name`, or null for any other file. */
export function threadQuestionImageNumber(questionId: string, name: string): number | null {
  const match = new RegExp(`^${escapeRegExp(questionId)}-image-(\\d+)\\.[^.]+$`).exec(name);
  return match ? Number(match[1]) : null;
}

// One rule for reading and deleting markers, so an edited spelling such as `[Q1 image 01]` that
// counts as image 1 is also what deleting image 1 removes.
const markerPattern = (questionId: string) =>
  new RegExp(`( ?)\\[${escapeRegExp(questionId)} image (\\d+)\\]`, "g");

/** The image numbers whose markers `note` still holds for `questionId`. */
export function threadQuestionImageMarkerNumbers(
  questionId: string,
  note: string,
): ReadonlySet<number> {
  return new Set([...note.matchAll(markerPattern(questionId))].map((match) => Number(match[2])));
}

/** `note` without any marker for `questionId`'s images in `numbers`, or the space beside it. */
export function withoutThreadQuestionImageMarkers(
  questionId: string,
  note: string,
  numbers: ReadonlySet<number>,
): string {
  let result = "";
  let cursor = 0;
  for (const match of note.matchAll(markerPattern(questionId))) {
    if (!numbers.has(Number(match[2]))) continue;
    // Take the space before the marker, or after it when the marker leads its line.
    let end = match.index + match[0].length;
    if (match[1] === "" && note[end] === " ") end += 1;
    result += note.slice(cursor, Math.max(cursor, match.index));
    cursor = Math.max(cursor, end);
  }
  return result + note.slice(cursor);
}

/**
 * `note` as read-only views show it: without any of `questionId`'s image markers, which the
 * views show as image glyphs or not at all. What a message sends keeps them.
 */
export function threadQuestionNoteWithoutImageMarkers(questionId: string, note: string): string {
  return withoutThreadQuestionImageMarkers(
    questionId,
    note,
    threadQuestionImageMarkerNumbers(questionId, note),
  );
}

/**
 * The number for `questionId`'s next image: one past the highest held image or marker, so a
 * pasted image never takes the number of one the note still mentions.
 */
export function nextThreadQuestionImageNumber(
  questionId: string,
  heldNames: ReadonlyArray<string>,
  note: string,
): number {
  const used = [
    ...heldNames.flatMap((name) => threadQuestionImageNumber(questionId, name) ?? []),
    ...threadQuestionImageMarkerNumbers(questionId, note),
  ];
  return Math.max(0, ...used) + 1;
}

/** The ids of `questionId`'s held images whose markers `note` no longer holds. */
export function threadQuestionImagesWithoutMarkers(
  questionId: string,
  images: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  note: string,
): string[] {
  const marked = threadQuestionImageMarkerNumbers(questionId, note);
  return images
    .filter((image) => {
      const number = threadQuestionImageNumber(questionId, image.name);
      return number === null || !marked.has(number);
    })
    .map((image) => image.id);
}

/**
 * The markers to take out of a staged question's note: those its chip in the composer no longer
 * carries and whose image this device no longer holds, as after the image was removed from the
 * message. A marker the chip never carried, or whose image is still held, stays.
 */
export function threadQuestionMarkersDroppedByChip(
  questionId: string,
  note: string,
  chipNote: string,
  heldNames: ReadonlyArray<string>,
): ReadonlySet<number> {
  const onChip = threadQuestionImageMarkerNumbers(questionId, chipNote);
  const held = new Set(heldNames.map((name) => threadQuestionImageNumber(questionId, name)));
  return new Set(
    [...threadQuestionImageMarkerNumbers(questionId, note)].filter(
      (number) => !onChip.has(number) && !held.has(number),
    ),
  );
}
