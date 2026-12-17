import type {
  RunId,
  ThreadBrief,
  ThreadId,
  ThreadQuestion,
  ThreadRecordEntry,
} from "@weave/contracts";
import { HANDOFF_SUMMARY_INPUT_LIMIT } from "@weave/provider-core/server/textGenerationPrompts";

/** One saved message from the person or the agent, oldest first. */
export interface SavedContextMessage {
  readonly label: "User" | "Assistant";
  readonly text: string;
}

export interface SavedContextInput {
  readonly thread: { readonly id: ThreadId; readonly title: string };
  readonly throughRunId: RunId | null;
  /** When the chosen reply completed; records changed after it are left out. Null for the whole thread. */
  readonly cutoffMs: number | null;
  readonly latestCompletedRunMs: number | null;
  readonly messages: ReadonlyArray<SavedContextMessage>;
  /** The saved messages reached past the page read, so older ones were never considered. */
  readonly earlierMessages: boolean;
  readonly attachments: number;
  readonly brief: ThreadBrief | null;
  readonly questions: ReadonlyArray<ThreadQuestion>;
  readonly olderQuestions: number;
  readonly record: ReadonlyArray<ThreadRecordEntry>;
  /** Saved records that could not be read, such as "brief". */
  readonly unreadable: ReadonlyArray<string>;
}

const MESSAGE_LIMIT = 2_400;
const ITEM_LIMIT = 600;
const QUESTION_COUNT = 10;
const RECORD_COUNT = 10;

const shorten = (text: string, limit: number) => {
  if (text.length <= limit) return text;
  const half = Math.floor((limit - 40) / 2);
  return `${text.slice(0, half)}\n[… ${text.length - half * 2} characters left out …]\n${text.slice(-half)}`;
};

const atOrBefore = (iso: string | null | undefined, cutoffMs: number) =>
  iso !== null && iso !== undefined && Date.parse(iso) <= cutoffMs;

const after = (iso: string | null | undefined, cutoffMs: number) =>
  iso !== null && iso !== undefined && Date.parse(iso) > cutoffMs;

function questionLine(question: ThreadQuestion, cutoffMs: number | null): string | null {
  const prompt = shorten(question.prompt, ITEM_LIMIT);
  const settled =
    question.state === "answered" &&
    question.answer !== null &&
    (cutoffMs === null || atOrBefore(question.closedAt, cutoffMs));
  if (settled && question.answer !== null) {
    const chosen = question.answer.chosenOptionIds.map(
      (id) => question.options.find((option) => option.id === id)?.label ?? id,
    );
    const notes = question.answer.notes.trim();
    const answer = [chosen.join(", "), notes === "" ? "" : `note: ${shorten(notes, ITEM_LIMIT)}`]
      .filter((part) => part !== "")
      .join("; ");
    const by = question.answeredBy === "agent" ? " (recorded by the agent)" : "";
    return `- ${question.id} ${prompt}\n  Answered${by}: ${answer === "" ? "(no text)" : answer}`;
  }
  if (cutoffMs !== null) return `- ${question.id} ${prompt}\n  Not answered by this point.`;
  if (question.state === "open" || question.state === "deferred") {
    return `- ${question.id} ${prompt}\n  ${question.state === "open" ? "Open" : "Deferred"}.`;
  }
  return null;
}

/**
 * The handoff text built from saved records alone: the brief, standing instructions, questions
 * and the latest messages from the person and the agent, with what it leaves out. Nothing here
 * calls a model.
 */
export function renderSavedContextHandoff(input: SavedContextInput): {
  readonly text: string;
  readonly truncated: boolean;
} {
  const { cutoffMs } = input;
  const limits: string[] = input.unreadable.map(
    (what) => `The ${what} could not be read, so this handoff has none.`,
  );
  let truncated = input.earlierMessages;

  const briefChangedLater =
    input.brief !== null && cutoffMs !== null && after(input.brief.updatedAt, cutoffMs);
  const brief = briefChangedLater ? null : input.brief;
  if (briefChangedLater) {
    limits.push("The saved brief changed after this reply, so it is left out.");
  } else if (input.brief === null && !input.unreadable.includes("brief")) {
    limits.push("The source thread has no saved brief.");
  } else if (
    cutoffMs === null &&
    input.brief !== null &&
    input.latestCompletedRunMs !== null &&
    Date.parse(input.brief.updatedAt) < input.latestCompletedRunMs
  ) {
    limits.push("The brief was saved before the latest reply, so it may be out of date.");
  }

  const records = input.record.filter(
    (entry) => cutoffMs === null || atOrBefore(entry.writtenAt, cutoffMs),
  );
  if (records.length < input.record.length) {
    limits.push(
      `${input.record.length - records.length} standing instruction(s) written after this reply are left out.`,
    );
  }
  if (cutoffMs !== null && input.record.length > 0) {
    limits.push(
      "Standing instructions are shown as they stand now; any that ended after this reply are missing.",
    );
  }
  const shownRecords = records.slice(-RECORD_COUNT);
  if (shownRecords.length < records.length) {
    limits.push(
      `${records.length - shownRecords.length} older standing instruction(s) are left out.`,
    );
  }

  const asked = input.questions.filter(
    (question) =>
      question.state !== "withdrawn" &&
      question.state !== "replaced" &&
      (cutoffMs === null ||
        (atOrBefore(question.createdAt, cutoffMs) && !after(question.userChangedAt, cutoffMs))),
  );
  const questionLines = asked
    .slice(-QUESTION_COUNT)
    .flatMap((question) => questionLine(question, cutoffMs) ?? []);
  const olderQuestions = input.olderQuestions + Math.max(0, asked.length - QUESTION_COUNT);
  if (olderQuestions > 0) limits.push(`${olderQuestions} older question(s) are left out.`);
  if (cutoffMs !== null && questionLines.length > 0) {
    limits.push("Questions show their state at this reply; later answers are left out.");
  }

  const conversation: string[] = [];
  let remaining = HANDOFF_SUMMARY_INPUT_LIMIT;
  let dropped = 0;
  for (const { label, text } of input.messages.toReversed()) {
    const entry = `${label}: ${shorten(text, MESSAGE_LIMIT)}`;
    if (entry.length + 2 > remaining) {
      dropped = input.messages.length - conversation.length;
      break;
    }
    conversation.push(entry);
    remaining -= entry.length + 2;
  }
  conversation.reverse();
  if (dropped > 0 || input.earlierMessages) {
    truncated = true;
    limits.push(
      `Only the latest ${conversation.length} message(s) fit; earlier ones are left out. Read the source thread for them.`,
    );
  }
  if (input.messages.some(({ text }) => text.length > MESSAGE_LIMIT)) {
    limits.push("Long messages are shortened in the middle.");
  }
  limits.push(
    "Tool calls, command output, reasoning, progress notes and messages from other agents, schedules or the system are not included, and nothing was summarized.",
  );
  if (input.attachments > 0)
    limits.push(`${input.attachments} attachment(s) stay in the source thread.`);

  const header = [
    `Handoff from the thread “${input.thread.title}” (${input.thread.id})${
      input.throughRunId === null ? "" : `, through the reply of run ${input.throughRunId}`
    }.`,
    "Weavewing built this from saved records without a model. Read the limits before relying on it.",
  ].join(" ");
  const sections = [
    header,
    `## Limits\n${limits.map((line) => `- ${line}`).join("\n")}`,
    brief === null
      ? ""
      : `## Brief\nSaved ${brief.updatedAt} by the ${brief.author}.\n\n${brief.text.trim()}`,
    shownRecords.length === 0
      ? ""
      : `## Standing instructions\n${shownRecords
          .map(
            (entry) =>
              `- ${entry.label} (${entry.kind === "instruction" ? "instruction" : "decision"}${
                entry.until === undefined ? "" : `, until ${entry.until}`
              }): ${shorten(entry.text, ITEM_LIMIT)}`,
          )
          .join("\n")}`,
    questionLines.length === 0 ? "" : `## Questions\n${questionLines.join("\n")}`,
    conversation.length === 0
      ? "## Recent conversation\nNo saved messages from the person or the agent."
      : `## Recent conversation, oldest first\n${conversation.join("\n\n")}`,
    `## Sources\n- Source thread: ${input.thread.id}${
      input.throughRunId === null ? "" : `\n- Through run: ${input.throughRunId}`
    }`,
  ];
  return { text: sections.filter((section) => section !== "").join("\n\n"), truncated };
}
