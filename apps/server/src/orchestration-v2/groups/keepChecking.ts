import {
  brokenFinding,
  GoalKeepChecking,
  GroupError,
  GroupId,
  MAX_GOAL_LOOK_ANSWERS,
  MAX_GOAL_LOOK_DAYS,
  ProjectId,
  ThreadId,
  type GoalCheckSeen,
  type GoalLookAnswer,
  type GoalLookVerdict,
  type GoalPendingLook,
  type Group,
  type GroupCommand,
  type GroupMembershipActor,
} from "@weave/contracts";
import * as NodeUtil from "node:util";

import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const DAILY_HOUR = 6;
const UNSURE_DAYS = 3;
const FALSE_ALARMS = 2;
const LOOK_LIMIT_MS = 45 * 60_000;

/** One Feed post. It names everything itself, because the goal may be gone by then. */
export const CheckingNews = Schema.Struct({
  kind: Schema.Literals(["wrong", "unsure", "dropped", "deleted", "reopened"]),
  goal: Schema.String,
  /** Whether a removed goal was red. */
  wasRed: Schema.optionalKey(Schema.Boolean),
  arcId: Schema.NullOr(GroupId),
  /** Everything the goal was in, the arc included. */
  above: Schema.Array(GroupId),
  projectId: ProjectId,
  /** The look that confirmed it, or the agent that removed or reopened the goal. */
  threadId: Schema.NullOr(ThreadId),
});
export type CheckingNews = typeof CheckingNews.Type;

/**
 * Apart from every other group event, because a daily look is no edit of the goal. These events are
 * only a record: the goal itself holds the state, and nothing may build it from them.
 */
export const GOAL_CHECKING_EVENT = "goal.checking";
export const GoalCheckingEntry = Schema.Struct({
  goalId: GroupId,
  step: Schema.Literals([
    "started",
    "stopped",
    "false-alarm",
    "asked",
    "look-started",
    "look-missed",
    "answered",
    "ended",
    /** The goal went away or was dropped, not by the user, while the user had it checked. */
    "removed",
    /** An agent reopened the goal while a second look was due or running. */
    "reopened",
    /** The news of an earlier step is in the Feed. */
    "told",
  ]),
  /** What the step changed, as `checkingChange` gives it. Null once nothing checks the goal. */
  change: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  /** What the Feed owes the user, stored with the step so that a crash cannot lose it. */
  news: Schema.optionalKey(CheckingNews),
});
type CheckingChange = typeof GoalCheckingEntry.Type.change;
export interface CheckingStep {
  readonly step: typeof GoalCheckingEntry.Type.step;
  readonly after: GoalKeepChecking | null;
  readonly news?: Pick<CheckingNews, "kind" | "threadId" | "wasRed">;
}

/**
 * The fields a step changed, with only the new entries of a list and null for a field that went.
 * A watch that starts over is given whole. This keeps years of daily looks small.
 */
export function checkingChange(
  before: GoalKeepChecking | undefined,
  after: GoalKeepChecking | null,
): CheckingChange {
  if (after === null) return null;
  if (before?.id !== after.id) return { ...after };
  const past = new Map(Object.entries(before));
  const next = new Map(Object.entries(after));
  const change: Record<string, unknown> = {};
  for (const key of new Set([...past.keys(), ...next.keys()]))
    if (!NodeUtil.isDeepStrictEqual(past.get(key), next.get(key)))
      change[key] = next.get(key) ?? null;
  for (const list of ["answers", "days", "falseAlarms"] as const)
    if (list in change)
      change[list] = after[list].filter(
        (entry) => !before[list].some((old) => NodeUtil.isDeepStrictEqual(old, entry)),
      );
  return change;
}

/** Whether a client shows anything of the change. */
export const isShownChange = (change: CheckingChange) =>
  change === null || Object.keys(change).some((key) => key !== "pending");

type CheckingCommand = Extract<
  GroupCommand,
  {
    type: "group.keep-checking" | "group.stop-checking" | "group.check-now" | "group.false-alarm";
  }
>;
export const isCheckingCommand = (command: GroupCommand): command is CheckingCommand =>
  command.type === "group.keep-checking" ||
  command.type === "group.stop-checking" ||
  command.type === "group.check-now" ||
  command.type === "group.false-alarm";

export interface CheckingClock {
  readonly now: string;
  readonly day: string;
  /** Whether today's daily time has passed. */
  readonly dailyTime: boolean;
}

/** Reads days and the daily time in the server's own time zone. */
export function checkingClock(now: DateTime.Utc): CheckingClock {
  const local = DateTime.setZone(now, DateTime.zoneMakeLocal());
  return {
    now: DateTime.formatIso(now),
    day: DateTime.formatIsoDate(local),
    dailyTime: DateTime.toParts(local).hour >= DAILY_HOUR,
  };
}

interface Change {
  readonly next: GoalKeepChecking;
  /** What the user has to hear of, once each. */
  readonly news?: "wrong" | "unsure";
}

type Days = GoalKeepChecking["days"];

/** Control and formatting characters could disguise the text where the user reads it. */
export const plainLine = (text: string) =>
  text
    .replaceAll(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu, "")
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();

const addDays = (day: string, days: number) =>
  DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(`${day}T00:00:00Z`), { days }));
const hourAfter = (at: string) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(at), { hours: 1 }));
/** Either way, because the clock can be set back while a look runs. */
const isOverLimit = (startedAt: string, now: string) =>
  Math.abs(Date.parse(now) - Date.parse(startedAt)) >= LOOK_LIMIT_MS;

const unsureStreak = (days: Days) =>
  days.slice(days.findLastIndex(({ verdict }) => verdict !== "unsure") + 1);

/**
 * Adds the day's verdict. Days since the last one on which a look was due but none ran count as
 * not sure.
 */
function withDay(
  { days: current, resumed = "" }: GoalKeepChecking,
  day: string,
  verdict: GoalLookVerdict,
): Days {
  const days = current.filter((entry) => entry.day !== day);
  const last = days.at(-1)?.day ?? day;
  const added: Array<Days[number]> = [{ day, verdict }];
  for (
    let gap = addDays(day, -1);
    gap > last && gap >= resumed && added.length < MAX_GOAL_LOOK_DAYS;
    gap = addDays(gap, -1)
  )
    added.unshift({ day: gap, verdict: "unsure" });
  return [...days, ...added].slice(-MAX_GOAL_LOOK_DAYS);
}

/**
 * Starts the check over when a clock that ran more than a day ahead left a verdict, because nobody
 * can tell what it did to the earlier ones. What is really wrong turns red again after two looks.
 * One day ahead is kept, because a small correction must not repeat a day.
 */
function withoutFuture(
  stored: GoalKeepChecking,
  { now, day }: CheckingClock,
  freshId: () => string,
): GoalKeepChecking {
  const { pending, resumed: _resumed, ...rest } = stored;
  const isAhead = (other = "") => other > addDays(day, 1);
  const isLookAhead = isAhead(pending?.day);
  if (isAhead(stored.days.at(-1)?.day) || (isLookAhead && pending?.look === "second"))
    return {
      ...rest,
      state: "quiet",
      since: day,
      answers: [],
      days: [],
      falseAlarms: stored.falseAlarms.filter(({ at }) => Date.parse(at) <= Date.parse(now)),
      pending: { id: freshId(), look: "first", day, dueAt: now },
    };
  if (!isLookAhead) return stored;
  const { pending: _unanswered, ...kept } = stored;
  return kept;
}

/**
 * What a change of the goal's status leaves of its watch. A look that was under way when the goal
 * was reopened gets a new id and waits, so that nothing found before counts afterwards. It waits an
 * hour from its start, so that finishing a goal again and again does not start a look each time. It
 * is then no longer the look the user asked for and watches.
 */
export function checkingAfterStatus(
  current: GoalKeepChecking,
  isDone: boolean,
  now: string,
  freshId: string,
  byUser: boolean,
): GoalKeepChecking {
  if (isDone) return { ...current, resumed: checkingClock(DateTime.makeUnsafe(now)).day };
  const { pending, ...rest } = current;
  if (pending === undefined) return current;
  const { startedAt, asked: _asked, ...waiting } = pending;
  return {
    ...rest,
    pending: {
      ...waiting,
      id: freshId,
      ...(pending.look === "second" && !byUser ? { reopened: true } : {}),
      ...(startedAt === undefined ? {} : { dueAt: hourAfter(startedAt) }),
    },
  };
}

/** Settles the pending look. Only a second look that agrees turns a goal red. */
function settle(
  current: GoalKeepChecking,
  look: GoalPendingLook,
  verdict: GoalLookVerdict,
  now: string,
  freshId: () => string,
): Change {
  const { pending: _settled, ...rest } = current;
  const to = (state: GoalKeepChecking["state"], since = look.day) => ({
    ...rest,
    state,
    since: state === current.state ? current.since : since,
  });
  // The day stays open until the second look has said what it was.
  if (verdict === "wrong" && look.look === "first" && current.state !== "wrong")
    return {
      next: {
        ...to("second-look"),
        pending: {
          id: freshId(),
          look: "second",
          day: look.day,
          dueAt: hourAfter(now),
        },
      },
    };
  const days = withDay(current, look.day, verdict);
  if (verdict === "fine") return { next: { ...to("quiet"), days } };
  // What is known to be wrong stays so until a look finds it well.
  if (current.state === "wrong") return { next: { ...rest, days } };
  if (verdict === "wrong") return { next: { ...to("wrong"), days }, news: "wrong" };
  const streak = unsureStreak(days);
  if (streak.length < UNSURE_DAYS) return { next: { ...to("quiet"), days } };
  // A doubt in between changes the state for an hour, but the user already knows.
  const known = unsureStreak(current.days).length >= UNSURE_DAYS;
  return {
    next: { ...to("unsure", streak[0]!.day), days },
    ...(known ? {} : { news: "unsure" }),
  };
}

const withAnswer = (
  { answers }: GoalKeepChecking,
  { look }: GoalPendingLook,
  said: Omit<GoalLookAnswer, "look">,
) => [...answers, { ...said, look }].slice(-MAX_GOAL_LOOK_ANSWERS);

const askedLook = (clock: CheckingClock, freshId: () => string): GoalPendingLook => ({
  id: freshId(),
  look: "first",
  day: clock.day,
  dueAt: clock.now,
  asked: true,
});

/** What became of the check the user was looking at, or null while it is the same. */
function sinceSeen(current: GoalKeepChecking | undefined, seen: GoalCheckSeen | null) {
  if (current === undefined) return seen === null ? null : "checking-stopped";
  if (seen === null) return "checking-started";
  if (seen.id !== current.id) return "checking-restarted";
  return seen.revision === current.revision ? null : "checking-changed";
}

/** Decides one of the steps that are the user's alone. */
export function decideChecking(input: {
  readonly command: CheckingCommand;
  readonly actor: GroupMembershipActor;
  readonly goal: Group;
  readonly clock: CheckingClock;
  readonly freshId: () => string;
  /** Where the command's results path leads. Absent when it leads nowhere. */
  readonly resultsTarget?: string | undefined;
  readonly projectPath?: string | undefined;
}): GroupError | CheckingStep {
  const { command, actor, goal, clock, freshId, resultsTarget, projectPath } = input;
  const current = goal.keepChecking;
  if (actor.kind !== "user") return new GroupError({ reason: "checking-user-only" });
  if (command.type === "group.keep-checking") {
    if (goal.status !== "done") return new GroupError({ reason: "checking-goal-not-done" });
    const { promise, look, results, until } = command;
    const reason = sinceSeen(current, command.seen);
    if (reason !== null) return new GroupError({ reason });
    if (until < clock.day) return new GroupError({ reason: "checking-until-past" });
    if (results !== undefined && resultsTarget === undefined)
      return new GroupError({ reason: "checking-results-missing" });
    // Earlier answers were about another sentence, so a new one starts over.
    const goesOn =
      current !== undefined &&
      current.state !== "paused" &&
      current.promise === promise &&
      current.look === look &&
      current.results === results &&
      current.resultsTarget === resultsTarget &&
      current.projectPath === projectPath;
    if (goesOn && current.until === until) return new GroupError({ reason: "checking-already" });
    if (goesOn)
      return { step: "started", after: { ...current, revision: current.revision + 1, until } };
    return {
      step: "started",
      after: {
        id: freshId(),
        revision: 0,
        promise,
        look,
        goalName: plainLine(goal.name),
        ...(results === undefined || resultsTarget === undefined ? {} : { results, resultsTarget }),
        ...(projectPath === undefined ? {} : { projectPath }),
        until,
        state: "quiet",
        since: clock.day,
        answers: [],
        days: [],
        falseAlarms: [],
        pending: askedLook(clock, freshId),
      },
    };
  }
  const reason = sinceSeen(current, command.seen);
  if (command.type === "group.stop-checking")
    // Whoever stops this check means it, whatever has changed in it since.
    return reason === null || reason === "checking-changed"
      ? { step: "stopped", after: null }
      : new GroupError({ reason });
  if (reason !== null || current === undefined)
    return new GroupError({ reason: reason ?? "checking-not-found" });
  if (command.type === "group.check-now") {
    if (goal.status !== "done") return new GroupError({ reason: "checking-goal-not-done" });
    if (current.state === "paused") return new GroupError({ reason: "checking-not-found" });
    if (current.pending !== undefined) return new GroupError({ reason: "checking-under-way" });
    return { step: "asked", after: { ...current, pending: askedLook(clock, freshId) } };
  }
  if (current.state !== "wrong") return new GroupError({ reason: "checking-not-wrong" });
  if (brokenFinding(current)?.lookId !== command.finding)
    return new GroupError({ reason: "checking-new-finding" });
  // A look under way judges without knowing the user's reason, so it no longer counts.
  const { pending: _dropped, ...rest } = current;
  const falseAlarms = [...current.falseAlarms, { at: clock.now, reason: command.reason }];
  const stops = falseAlarms.length >= FALSE_ALARMS;
  return {
    step: "false-alarm",
    after: {
      ...rest,
      revision: current.revision + (stops ? 1 : 0),
      falseAlarms,
      state: stops ? "paused" : "quiet",
      since: clock.day,
    },
  };
}

type CheckingPlan =
  | { readonly kind: "wait" }
  | { readonly kind: "ended" }
  | (Change & { readonly kind: "changed"; readonly start?: GoalPendingLook });

/** What is due now. Decide it in the transaction that stores `next`, so that a look starts once. */
export function planLook(
  stored: GoalKeepChecking,
  clock: CheckingClock,
  freshId: () => string,
): CheckingPlan {
  if (stored.state === "paused") return { kind: "wait" };
  const current = withoutFuture(stored, clock, freshId);
  const { pending } = current;
  let settled: Change = { next: current };
  if (pending !== undefined) {
    const overdueBy = Date.parse(clock.now) - Date.parse(pending.dueAt);
    const isMissed =
      pending.startedAt === undefined
        ? clock.day > pending.day && clock.dailyTime && overdueBy >= LOOK_LIMIT_MS
        : isOverLimit(pending.startedAt, clock.now);
    if (!isMissed) {
      if (pending.startedAt !== undefined || overdueBy < 0) return { kind: "wait" };
      const start = { ...pending, startedAt: clock.now };
      return { kind: "changed", next: { ...current, pending: start }, start };
    }
    const sentence =
      pending.startedAt === undefined
        ? "No agent looked in time."
        : "The agent gave no answer in time.";
    const answers = withAnswer(current, pending, {
      lookId: pending.id,
      at: clock.now,
      verdict: "unsure",
      sentence,
      evidence: [],
    });
    settled = settle({ ...current, answers }, pending, "unsure", clock.now, freshId);
  }
  const { next } = settled;
  // A red goal is looked at past the end, so a failure does not just disappear.
  if (clock.day > next.until && next.state !== "wrong") return { kind: "ended" };
  if (clock.dailyTime && clock.day > (next.days.at(-1)?.day ?? "")) {
    const { now, day } = clock;
    const start = { id: freshId(), look: "first", day, dueAt: now, startedAt: now } as const;
    return { kind: "changed", ...settled, next: { ...next, pending: start }, start };
  }
  return next === stored ? { kind: "wait" } : { kind: "changed", ...settled };
}

/** Records an answer, once, and only for the look that is running and within its time limit. */
export function recordLookAnswer(
  current: GoalKeepChecking | undefined,
  said: Omit<GoalLookAnswer, "look">,
  freshId: () => string,
): (Change & { readonly kind: "recorded" }) | { readonly kind: "repeat" | "late" } {
  if (current?.answers.some(({ lookId }) => lookId === said.lookId)) return { kind: "repeat" };
  const look = current?.pending;
  if (current === undefined || look?.id !== said.lookId || look.startedAt === undefined)
    return { kind: "late" };
  if (isOverLimit(look.startedAt, said.at)) return { kind: "late" };
  const answers = withAnswer(current, look, said);
  return {
    kind: "recorded",
    ...settle({ ...current, answers }, look, said.verdict, said.at, freshId),
  };
}
