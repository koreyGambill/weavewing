import type {
  OrchestrationV2Run,
  ThreadQuestion,
  ThreadQuestionSnooze,
  ThreadQuestionUpdateInput,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

/** The stored snooze for a user's deferral, timed from `now`; a blank note is dropped. */
export const snoozeOf = (
  input: NonNullable<ThreadQuestionUpdateInput["snooze"]>,
  now: string,
): ThreadQuestionSnooze => {
  const note = input.note?.trim() ?? "";
  return { wake: input.wake, ...(note === "" ? {} : { note }), since: now };
};

export const withoutSnooze = <Q extends ThreadQuestion>(question: Q): Q => {
  if (question.snooze === undefined) return question;
  const { snooze: _snooze, ...rest } = question;
  return rest as Q;
};

const snoozeOfDeferred = (question: ThreadQuestion) =>
  question.state === "deferred" ? question.snooze : undefined;

/** When the earliest timed snooze among these questions is due, in epoch ms. */
export const nextTimedWakeMs = (questions: ReadonlyArray<ThreadQuestion>): number | null => {
  let next: number | null = null;
  for (const question of questions) {
    const wake = snoozeOfDeferred(question)?.wake;
    if (wake?.until !== "time") continue;
    const at = Date.parse(wake.at);
    if (!Number.isNaN(at) && (next === null || at < next)) next = at;
  }
  return next;
};

export const hasTurnSnooze = (questions: ReadonlyArray<ThreadQuestion>): boolean =>
  questions.some((question) => snoozeOfDeferred(question)?.wake.until === "turns");

/**
 * The snoozed questions whose wake has come: a time at or before `nowMs`, or as many of the
 * thread's turns completed after the snooze as it asked for.
 */
export const dueSnoozedQuestionIds = (
  questions: ReadonlyArray<ThreadQuestion>,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "status" | "completedAt">>,
  nowMs: number,
): ReadonlySet<string> => {
  const due = new Set<string>();
  for (const question of questions) {
    const snooze = snoozeOfDeferred(question);
    if (snooze === undefined) continue;
    const { wake } = snooze;
    if (wake.until === "time") {
      if (Date.parse(wake.at) <= nowMs) due.add(question.id);
    } else if (wake.until === "turns") {
      const since = Date.parse(snooze.since);
      const completed = runs.filter(
        (run) =>
          run.status === "completed" &&
          run.completedAt !== null &&
          DateTime.toEpochMillis(run.completedAt) > since,
      ).length;
      if (completed >= wake.turns) due.add(question.id);
    }
  }
  return due;
};

/** A woken question waits on the user again; it was the snooze, not the user, that reopened it. */
export const wokenQuestion = (question: ThreadQuestion): ThreadQuestion => {
  const {
    snooze: _snooze,
    userChangedAt: _changed,
    discussedInMessageId: _discussed,
    ...rest
  } = question;
  return { ...rest, state: "open" };
};
