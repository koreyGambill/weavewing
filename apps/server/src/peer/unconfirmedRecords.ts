import {
  type ArtifactAnswer,
  type ArtifactQuestion,
  type GoalCheck,
  type GroupHistoryActor,
  type ListItem,
  THREAD_BRIEF_MAX_LENGTH,
  type ThreadHandoffRecords,
  type ThreadQuestion,
} from "@weave/contracts";
import { blockQuote, quotedText } from "@weave/provider-core/server/quotedText";
import { peerText } from "./peerText.ts";

type HandoffGroup = NonNullable<ThreadHandoffRecords["groups"]>[number];
type DocumentMetadata = NonNullable<
  NonNullable<ThreadHandoffRecords["documents"]>[number]["metadata"]
>;

const RATIONALE_MAX_LENGTH = 1000;
const SYSTEM: GroupHistoryActor = { kind: "system" };

const withParagraph = (text: string | undefined, paragraph: string) =>
  text === undefined || text.trim() === "" ? paragraph : `${text}\n\n${paragraph}`;

/** What someone chose and wrote, as lines that cannot pass for the note around them. */
const answerQuote = (question: ArtifactQuestion, answer: ArtifactAnswer | null) => {
  const chosen = question.options
    .filter(({ id }) => answer?.chosenOptionIds.includes(id))
    .map(({ label }) => label);
  const notes = answer?.notes.trim() ?? "";
  const lines = [...chosen, ...(notes === "" ? [] : [`Note: ${notes}`])];
  return lines.length === 0 ? "" : `\n${lines.map(blockQuote).join("\n")}`;
};

/**
 * The records of a computer that may not speak for the user. Whatever they say the user answered,
 * decided, closed or wrote stays readable as a claim of that computer, and counts as none of it.
 * The result depends only on its input, because a retried import compares it with what it saved.
 */
export function withUnconfirmedUser(
  records: ThreadHandoffRecords,
  sourceLabel: string,
): ThreadHandoffRecords {
  const there = `on another computer, ${quotedText(peerText(sourceLabel))}`;
  /** Claims that do not fit beside their record, for the thread's notes. */
  const overflow: Array<string> = [];

  const answerNote = (question: ArtifactQuestion, answer: ArtifactAnswer | null) =>
    `${answer !== null && answer.submittedAt === null ? "Answer drafted" : "Answered"} ${there}. Nobody confirmed that here, so it is no answer and approves nothing.${answerQuote(question, answer)}`;

  const question = (entry: ThreadQuestion): ThreadQuestion => {
    const {
      userChangedAt: _userChangedAt,
      snooze,
      wokenAt: _wokenAt,
      sentInMessageId: _sentInMessageId,
      settledFromMessageId: _settledFromMessageId,
      correctionSourceHasAttachments: _correctionSourceHasAttachments,
      ...kept
    } = entry;
    const reopened = entry.state === "answered" || entry.state === "deferred";
    const claimed = entry.answer !== null || entry.answeredBy !== null;
    const notes = [
      ...(claimed || entry.state === "answered" ? [answerNote(entry, entry.answer)] : []),
      ...(entry.state === "deferred"
        ? [
            `Put off ${there}. Nobody confirmed that here, so it is open again.${snooze?.note?.trim() ? `\n${blockQuote(snooze.note)}` : ""}`,
          ]
        : []),
    ];
    return {
      ...kept,
      ...(notes.length > 0 && { details: withParagraph(entry.details, notes.join("\n\n")) }),
      ...(reopened && { state: "open", closedAt: null }),
      answer: null,
      answeredBy: null,
    };
  };

  const item = (entry: ListItem): ListItem => {
    const {
      settledBy,
      userChangedAt: _userChangedAt,
      settledFromMessageId: _settledFromMessageId,
      note,
      ...kept
    } = entry;
    if (entry.owner !== "you")
      return settledBy === undefined ? kept : { ...kept, settledBy: "agent" };
    const closed = entry.state === "done" || entry.state === "dropped";
    const words = note?.trim() ? `\n${blockQuote(note)}` : "";
    const claim = closed
      ? `Closed ${there}. Nobody confirmed here that the user closed it, so it approves nothing.`
      : `Note from another computer, ${quotedText(peerText(sourceLabel))}. Nobody confirmed here who wrote it, so it approves nothing.`;
    // A task that moves on unchanged already says so.
    const says = words !== "" || (closed && !entry.details.includes("Nobody confirmed here that"));
    return {
      ...kept,
      ...(says && { details: withParagraph(entry.details, `${claim}${words}`) }),
      // Without a value, a closed task shows as closed by the user.
      ...(closed && { settledBy: "agent" }),
    };
  };

  const check =
    (goal: HandoffGroup) =>
    (entry: GoalCheck): GoalCheck => {
      const { userDefined, attemptRecording, reportRecording, ...kept } = entry;
      const named = [entry.recordedBy, attemptRecording?.actor, reportRecording?.actor].some(
        (actor) => actor?.kind === "user",
      );
      if (!named && userDefined === undefined) return entry;
      overflow.push(
        `The check ${quotedText(entry.title)} of the goal ${quotedText(goal.name)} came as set by the user ${there}. Nobody confirmed that here.`,
      );
      const recording = <R extends { readonly actor: GroupHistoryActor }>(from: R) =>
        from.actor.kind === "user" ? { ...from, actor: SYSTEM } : from;
      return {
        ...kept,
        recordedBy: entry.recordedBy.kind === "user" ? SYSTEM : entry.recordedBy,
        ...(attemptRecording !== undefined && { attemptRecording: recording(attemptRecording) }),
        ...(reportRecording !== undefined && { reportRecording: recording(reportRecording) }),
      };
    };

  const group = (goal: HandoffGroup): HandoffGroup => ({
    ...goal,
    ...(goal.sourceChecks !== undefined && { sourceChecks: goal.sourceChecks.map(check(goal)) }),
    ...(goal.sourceCheckSnapshots !== undefined && {
      sourceCheckSnapshots: goal.sourceCheckSnapshots.map((snapshot) => {
        const [first, ...rest] = snapshot.checks;
        return { ...snapshot, checks: [check(goal)(first), ...rest.map(check(goal))] as const };
      }),
    }),
    decisions: goal.decisions.map((decision) => {
      if (decision.decidedBy !== "user") return decision;
      const claim = `Came as decided by the user ${there}. Nobody confirmed that here, so it approves nothing.`;
      const rationale = `${claim} ${decision.rationale}`;
      const fits = rationale.length <= RATIONALE_MAX_LENGTH;
      if (!fits) overflow.push(`The decision ${quotedText(decision.choice)}: ${claim}`);
      return {
        ...decision,
        decidedBy: "agent",
        rationale: fits ? rationale : decision.rationale,
      };
    }),
  });

  const { brief: carriedBrief, ...checklist } = records.checklist;
  const brief = () => {
    if (carriedBrief?.author !== "user") return carriedBrief;
    const claim = `Came as written by the user ${there}. Nobody confirmed that here, so it approves nothing.`;
    const text = `${claim}\n\n${carriedBrief.text}`;
    const fits = text.length <= THREAD_BRIEF_MAX_LENGTH;
    if (!fits) overflow.push(`The thread brief: ${claim}`);
    return { ...carriedBrief, author: "agent" as const, text: fits ? text : carriedBrief.text };
  };

  const groups = records.groups?.map(group);
  const ownBrief = brief();
  return {
    ...records,
    ...(groups !== undefined && { groups }),
    questions: records.questions.map(question),
    checklist: {
      ...checklist,
      items: checklist.items.map(item),
      ...(ownBrief !== undefined && { brief: ownBrief }),
    },
    artifacts: records.artifacts.map((artifact) => ({
      ...artifact,
      versions: artifact.versions.map((version) => ({
        ...version,
        questions: version.questions.map((entry) => {
          const answer = Object.hasOwn(version.answers, entry.id)
            ? version.answers[entry.id]
            : undefined;
          return answer === undefined
            ? entry
            : { ...entry, details: withParagraph(entry.details, answerNote(entry, answer)) };
        }),
        answers: {},
      })),
    })),
    ...(overflow.length > 0 && { notes: withParagraph(records.notes, overflow.join("\n")) }),
  };
}

/** How a document link loads, without saying that the user chose or pinned it. */
export function withoutUsersChoice(metadata: DocumentMetadata): DocumentMetadata {
  const { userChoice, userPinned, ...kept } = metadata;
  return { ...kept, choice: userPinned === true ? "full" : (userChoice ?? kept.choice) };
}
