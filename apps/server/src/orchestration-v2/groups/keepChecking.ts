import {
  GoalKeepChecking,
  GroupError,
  GroupId,
  MAX_GOAL_LOOK_ANSWERS,
  MAX_GOAL_LOOK_DAYS,
  type GoalLookAnswer,
  type GoalLookVerdict,
  type GoalPendingLook,
  type Group,
  type GroupCommand,
  type GroupMembershipActor,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const DAILY_HOUR = 6;
const UNSURE_DAYS = 3;
const FALSE_ALARMS = 2;
const LOOK_LIMIT_MS = 45 * 60_000;

/** Apart from every other group event, because a daily look is no edit of the goal. */
export const GOAL_CHECKING_EVENT = "goal.checking";
export const GoalCheckingEntry = Schema.Struct({
  goalId: GroupId,
  step: Schema.Literals([
    "started",
    "stopped",
    "false-alarm",
    "look-started",
    "look-missed",
    "answered",
    "ended",
  ]),
  /** Null once nothing checks the goal any more. */
  after: Schema.NullOr(GoalKeepChecking),
});
export type GoalCheckingEntry = typeof GoalCheckingEntry.Type;

type CheckingCommand = Extract<
  GroupCommand,
  { type: "group.keep-checking" | "group.stop-checking" | "group.false-alarm" }
>;
export const isCheckingCommand = (command: GroupCommand): command is CheckingCommand =>
  command.type === "group.keep-checking" ||
  command.type === "group.stop-checking" ||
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

/** What the user has to hear of, once each. */
export type CheckingNews = "wrong" | "unsure";
interface Change {
  readonly next: GoalKeepChecking;
  readonly news?: CheckingNews;
}

type Days = GoalKeepChecking["days"];

const dayAfter = (day: string) =>
  DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(`${day}T00:00:00Z`), { days: 1 }));

const unsureStreak = (days: Days) =>
  days.slice(days.findLastIndex(({ verdict }) => verdict !== "unsure") + 1);

/** Adds the day's verdict. Days since the last one on which no look ran count as not sure. */
function withDay(current: Days, day: string, verdict: GoalLookVerdict): Days {
  const days = current.filter((entry) => entry.day !== day);
  const gaps: Array<Days[number]> = [];
  for (let gap = dayAfter(days.at(-1)?.day ?? day); gap < day; gap = dayAfter(gap))
    gaps.push({ day: gap, verdict: "unsure" });
  return [...days, ...gaps, { day, verdict }].slice(-MAX_GOAL_LOOK_DAYS);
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
          dueAt: DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(now), { hours: 1 })),
        },
      },
    };
  const days = withDay(current.days, look.day, verdict);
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

/** Decides one of the three steps that are the user's alone. */
export function decideChecking(input: {
  readonly command: CheckingCommand;
  readonly actor: GroupMembershipActor;
  readonly goal: Group;
  readonly clock: CheckingClock;
  readonly freshId: () => string;
}): GroupError | Omit<GoalCheckingEntry, "goalId"> {
  const { command, actor, goal, clock, freshId } = input;
  const current = goal.keepChecking;
  if (actor.kind !== "user") return new GroupError({ reason: "checking-user-only" });
  if (command.type === "group.keep-checking") {
    if (goal.status !== "done") return new GroupError({ reason: "checking-goal-not-done" });
    const { promise, look, until } = command;
    if (until < clock.day) return new GroupError({ reason: "checking-until-past" });
    // Earlier answers were about another sentence, so a new one starts over.
    const goesOn =
      current !== undefined &&
      current.state !== "paused" &&
      current.promise === promise &&
      current.look === look;
    if (goesOn) return { step: "started", after: { ...current, until } };
    return {
      step: "started",
      after: {
        id: freshId(),
        promise,
        look,
        until,
        state: "quiet",
        since: clock.day,
        answers: [],
        days: [],
        falseAlarms: [],
        pending: { id: freshId(), look: "first", day: clock.day, dueAt: clock.now },
      },
    };
  }
  if (current === undefined) return new GroupError({ reason: "checking-not-found" });
  if (command.type === "group.stop-checking") return { step: "stopped", after: null };
  if (current.state !== "wrong") return new GroupError({ reason: "checking-not-wrong" });
  // A look under way judges without knowing the user's reason, so it no longer counts.
  const { pending: _dropped, ...rest } = current;
  const falseAlarms = [...current.falseAlarms, { at: clock.now, reason: command.reason }];
  const stops = falseAlarms.length >= FALSE_ALARMS;
  return {
    step: "false-alarm",
    after: { ...rest, falseAlarms, state: stops ? "paused" : "quiet", since: clock.day },
  };
}

type CheckingPlan =
  | { readonly kind: "wait" }
  | { readonly kind: "ended" }
  | (Change & { readonly kind: "changed"; readonly start?: GoalPendingLook });

/** What is due now. Decide it in the transaction that stores `next`, so that a look starts once. */
export function planLook(
  current: GoalKeepChecking,
  clock: CheckingClock,
  freshId: () => string,
): CheckingPlan {
  if (current.state === "paused") return { kind: "wait" };
  const { pending } = current;
  let settled: Change = { next: current };
  if (pending !== undefined) {
    const since = (time: string) => Date.parse(clock.now) - Date.parse(time);
    const isMissed =
      pending.startedAt === undefined
        ? clock.day > pending.day && clock.dailyTime && since(pending.dueAt) >= LOOK_LIMIT_MS
        : // A clock that was set back must not keep a look running forever.
          Math.abs(since(pending.startedAt)) >= LOOK_LIMIT_MS;
    if (!isMissed) {
      if (pending.startedAt !== undefined || since(pending.dueAt) < 0) return { kind: "wait" };
      const start = { ...pending, startedAt: clock.now };
      return { kind: "changed", next: { ...current, pending: start }, start };
    }
    settled = settle(current, pending, "unsure", clock.now, freshId);
  }
  const { next } = settled;
  // A red goal is looked at past the end, so a failure does not just disappear.
  if (clock.day > next.until && next.state !== "wrong") return { kind: "ended" };
  if (clock.dailyTime && clock.day > (next.days.at(-1)?.day ?? "")) {
    const { now, day } = clock;
    const start = { id: freshId(), look: "first", day, dueAt: now, startedAt: now } as const;
    return { kind: "changed", ...settled, next: { ...next, pending: start }, start };
  }
  return pending === undefined ? { kind: "wait" } : { kind: "changed", ...settled };
}

/** Records an answer, once, and only for the look that is running. */
export function recordLookAnswer(
  current: GoalKeepChecking | undefined,
  said: Omit<GoalLookAnswer, "look">,
  freshId: () => string,
): (Change & { readonly kind: "recorded" }) | { readonly kind: "repeat" | "late" } {
  if (current?.answers.some(({ lookId }) => lookId === said.lookId)) return { kind: "repeat" };
  const look = current?.pending;
  if (current === undefined || look?.id !== said.lookId || look.startedAt === undefined)
    return { kind: "late" };
  const answers = [...current.answers, { ...said, look: look.look }].slice(-MAX_GOAL_LOOK_ANSWERS);
  return {
    kind: "recorded",
    ...settle({ ...current, answers }, look, said.verdict, said.at, freshId),
  };
}
