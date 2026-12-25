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
import * as NodeUtil from "node:util";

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
    /** The goal went away or was dropped, not by the user, while something was wrong with it. */
    "removed-while-wrong",
  ]),
  /** What the step changed, as `checkingChange` gives it. Null once nothing checks the goal. */
  change: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
});
type CheckingChange = typeof GoalCheckingEntry.Type.change;
export interface CheckingStep {
  readonly step: typeof GoalCheckingEntry.Type.step;
  readonly after: GoalKeepChecking | null;
}

/** The lists that only grow, each with what tells its entries apart. */
const LISTS = [
  ["answers", "lookId", MAX_GOAL_LOOK_ANSWERS],
  ["days", "day", MAX_GOAL_LOOK_DAYS],
  ["falseAlarms", "at", FALSE_ALARMS],
] as const;

/**
 * The fields a step changed, with only the new entries of a list and null for a field that went.
 * A watch that starts over is given whole. Years of daily looks stay small this way.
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
  for (const [list] of LISTS)
    if (list in change)
      change[list] = after[list].filter(
        (entry) => !before[list].some((old) => NodeUtil.isDeepStrictEqual(old, entry)),
      );
  return change;
}

/** Whether a client shows anything of the change. */
export const isShownChange = (change: CheckingChange) =>
  change === null || Object.keys(change).some((key) => key !== "pending");

const decodeWatch = Schema.decodeUnknownOption(GoalKeepChecking);
/** The watch that a goal's stored changes, oldest first, lead to. */
export function replayChecking(changes: ReadonlyArray<CheckingChange>) {
  let watch: Record<string, unknown> | null = null;
  for (const change of changes) {
    if (change === null || "id" in change) watch = change;
    if (change === null || watch === null || "id" in change) continue;
    const next: Record<string, unknown> = { ...watch, ...change };
    for (const [list, key, kept] of LISTS) {
      const entries = [watch[list], change[list] ?? []].flat() as Record<string, string>[];
      const unique = new Map(entries.map((entry) => [entry[key]!, entry]));
      next[list] = [...unique.values()]
        .toSorted((a, b) => (list === "days" ? a.day!.localeCompare(b.day!) : 0))
        .slice(-kept);
    }
    if (next.pending === null) delete next.pending;
    watch = next;
  }
  return decodeWatch(watch);
}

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

const addDays = (day: string, days: number) =>
  DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(`${day}T00:00:00Z`), { days }));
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
 * Leaves out what a clock that ran far ahead stored for later days. One day ahead is kept, because
 * a small correction must not repeat a day.
 */
function withoutFuture(current: GoalKeepChecking, today: string): GoalKeepChecking {
  const isAhead = (day = "") => day > addDays(today, 1);
  const { pending, ...rest } = current;
  const kept = isAhead(current.days.at(-1)?.day)
    ? { ...rest, days: current.days.filter(({ day }) => day <= today) }
    : rest;
  if (pending === undefined) return kept;
  if (!isAhead(pending.day)) return { ...kept, pending };
  return kept.state === "second-look" ? { ...kept, state: "quiet" } : kept;
}

/**
 * What a change of the goal's status leaves of its watch. A look that was under way when the goal
 * was reopened gets a new id and waits, so that nothing found before counts afterwards.
 */
export function checkingAfterStatus(
  current: GoalKeepChecking,
  isDone: boolean,
  now: string,
  freshId: string,
): GoalKeepChecking {
  if (isDone) return { ...current, resumed: checkingClock(DateTime.makeUnsafe(now)).day };
  const { pending, ...rest } = current;
  if (pending === undefined) return current;
  const { startedAt: _startedAt, ...waiting } = pending;
  return { ...rest, pending: { ...waiting, id: freshId } };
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

/** Decides one of the three steps that are the user's alone. */
export function decideChecking(input: {
  readonly command: CheckingCommand;
  readonly actor: GroupMembershipActor;
  readonly goal: Group;
  readonly clock: CheckingClock;
  readonly freshId: () => string;
}): GroupError | CheckingStep {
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
  stored: GoalKeepChecking,
  clock: CheckingClock,
  freshId: () => string,
): CheckingPlan {
  if (stored.state === "paused") return { kind: "wait" };
  const current = withoutFuture(stored, clock.day);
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
  const answers = [...current.answers, { ...said, look: look.look }].slice(-MAX_GOAL_LOOK_ANSWERS);
  return {
    kind: "recorded",
    ...settle({ ...current, answers }, look, said.verdict, said.at, freshId),
  };
}
