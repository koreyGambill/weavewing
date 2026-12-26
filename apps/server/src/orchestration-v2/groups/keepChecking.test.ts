import { assert, it } from "@effect/vitest";
import {
  brokenFinding,
  EnvironmentId,
  GroupError,
  GroupId,
  ProjectId,
  seenCheck,
  ThreadId,
  type GoalKeepChecking,
  type GoalLookVerdict,
  type Group,
  type GroupMembershipActor,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import {
  checkingAfterStatus,
  decideChecking,
  planLook,
  recordLookAnswer,
  type CheckingClock,
} from "./keepChecking.ts";

const INPUT = {
  promise: "No test opens the real database.",
  look: "The nightly results",
  until: "2027-03-01",
};
const isGroupError = Schema.is(GroupError);
let count = 0;
const freshId = () => `id-${++count}`;
/** Day 1 is 2 December. */
const clock = (day: number, time = "06:00"): CheckingClock => {
  const date = `2026-12-${String(day + 1).padStart(2, "0")}`;
  return { now: `${date}T${time}:00.000Z`, day: date, dailyTime: time >= "06:00" };
};
const day = (n: number) => clock(n).day;
const environmentId = EnvironmentId.make("environment:test");
const goal: Group = {
  id: GroupId.make("00000000-0000-4000-8000-000000000001"),
  name: "Goal",
  parentId: GroupId.make("00000000-0000-4000-8000-000000000002"),
  homeProject: { environmentId, projectId: ProjectId.make("project") },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: "done",
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: clock(0).now,
  updatedAt: clock(0).now,
};
const watched: GoalKeepChecking = {
  ...INPUT,
  id: "watch",
  revision: 0,
  state: "quiet",
  since: day(0),
  answers: [],
  days: [{ day: day(0), verdict: "fine" }],
  falseAlarms: [],
};
type Full = Parameters<typeof decideChecking>[0]["command"];
type Unseen<C> = C extends unknown ? Omit<C, "seen" | "finding"> : never;
/** Without `seen`, the user is looking at the check as it is. */
type Command = Full | Unseen<Full>;
const starts = (input: Partial<typeof INPUT> = {}) =>
  ({ type: "group.keep-checking", groupId: goal.id, ...INPUT, ...input }) as const;
const checksNow = { type: "group.check-now", groupId: goal.id } as const;
const stops = { type: "group.stop-checking", groupId: goal.id } as const;
const falseAlarm = (reason: string) =>
  ({ type: "group.false-alarm", groupId: goal.id, reason }) as const;

/** One goal's stored state with the steps a server takes on it. */
class Watch {
  state: GoalKeepChecking | undefined;
  readonly told: ("wrong" | "unsure")[] = [];
  readonly looks: string[] = [];
  constructor(state: GoalKeepChecking = watched) {
    this.state = state;
  }
  tick(at: CheckingClock) {
    const plan = planLook(this.state!, at, freshId);
    if (plan.kind === "ended") this.state = undefined;
    if (plan.kind !== "changed") return plan.kind;
    this.state = plan.next;
    if (plan.start) this.looks.push(plan.start.look);
    if (plan.news) this.told.push(plan.news);
    return plan.kind;
  }
  say(verdict: GoalLookVerdict, at: CheckingClock, lookId = this.state?.pending?.id ?? "none") {
    const said = { lookId, at: at.now, verdict, sentence: verdict, evidence: [] };
    const result = recordLookAnswer(this.state, said, freshId);
    if (result.kind === "recorded") {
      this.state = result.next;
      if (result.news) this.told.push(result.news);
    }
    return result.kind;
  }
  /** Gives the reason of a refusal. */
  send(
    command: Command,
    at: CheckingClock,
    given: Partial<Group> = {},
    actor: GroupMembershipActor = { kind: "user" },
  ) {
    const { state } = this;
    const starting = command.type === "group.keep-checking";
    const decided = decideChecking({
      command: {
        seen: state ? seenCheck(state) : starting ? null : { id: "none", revision: 0 },
        finding: (state && brokenFinding(state)?.lookId) ?? "none",
        ...command,
      } as Full,
      actor,
      goal: { ...goal, ...(state === undefined ? {} : { keepChecking: state }), ...given },
      clock: at,
      freshId,
    });
    if (isGroupError(decided)) return decided.reason;
    this.state = decided.after ?? undefined;
  }
  /** A day's first look, and the second one when it is given. */
  day(n: number, first: GoalLookVerdict, second?: GoalLookVerdict) {
    this.tick(clock(n));
    this.say(first, clock(n, "06:02"));
    if (second === undefined) return;
    this.tick(clock(n, "07:02"));
    this.say(second, clock(n, "07:04"));
  }
}

const rows: ReadonlyArray<
  [string, (s: Watch) => void, GoalKeepChecking["state"], ("wrong" | "unsure")[]]
> = [
  ["a clear day", (s) => s.day(1, "fine"), "quiet", []],
  ["a first look alone", (s) => s.day(1, "wrong"), "second-look", []],
  ["a second look that agrees", (s) => s.day(1, "wrong", "wrong"), "wrong", ["wrong"]],
  ["a second look that disagrees", (s) => s.day(1, "wrong", "fine"), "quiet", []],
  ["a second look that cannot tell", (s) => s.day(1, "wrong", "unsure"), "quiet", []],
  ["two days not sure", (s) => [1, 2].forEach((n) => s.day(n, "unsure")), "quiet", []],
  [
    "a week not sure",
    (s) => [1, 2, 3, 4, 5, 6, 7].forEach((n) => s.day(n, "unsure")),
    "unsure",
    ["unsure"],
  ],
  [
    "a red goal still wrong, then not sure for days",
    (s) => (
      s.day(1, "wrong", "wrong"),
      s.day(2, "wrong"),
      [3, 4, 5, 6].forEach((n) => s.day(n, "unsure"))
    ),
    "wrong",
    ["wrong"],
  ],
  [
    "a red goal found well",
    (s) => (s.day(1, "wrong", "wrong"), s.day(2, "fine")),
    "quiet",
    ["wrong"],
  ],
];
it.each(rows)("%s", (_name, play, state, told) => {
  const watch = new Watch();
  play(watch);
  assert.equal(watch.state?.state, state);
  assert.deepEqual(watch.told, told);
});

it("a look still running when the next is due blocks it, and counts as missed once over time", () => {
  const watch = new Watch();
  watch.tick(clock(1));
  const first = watch.state!.pending!.id;
  assert.equal(watch.tick(clock(1, "06:44")), "wait");
  assert.deepEqual(watch.looks, ["first"]);
  watch.tick(clock(1, "06:45"));
  assert.equal(watch.state!.pending, undefined);
  assert.deepEqual(watch.state!.days.at(-1), {
    day: day(1),
    verdict: "unsure",
  });
  // The goal page shows this instead of the last answer from a day before.
  assert.deepInclude(watch.state!.answers.at(-1), {
    lookId: first,
    verdict: "unsure",
    sentence: "The agent gave no answer in time.",
  });
  assert.equal(watch.say("wrong", clock(1, "06:46"), first), "repeat");
  // Not tried again the same day.
  assert.equal(watch.tick(clock(1, "20:00")), "wait");
});

it("a look left running overnight is counted for its own day before the next one starts", () => {
  const watch = new Watch();
  watch.tick(clock(1));
  watch.tick(clock(2));
  assert.deepEqual(watch.looks, ["first", "first"]);
  assert.deepEqual(watch.state!.days.at(-1), {
    day: day(1),
    verdict: "unsure",
  });
  assert.equal(watch.state!.pending!.day, day(2));
});

it("a PC that was off at the daily time looks once when it is back", () => {
  const watch = new Watch();
  assert.equal(watch.tick(clock(1, "05:59")), "wait");
  watch.tick(clock(1, "14:30"));
  watch.say("fine", clock(1, "14:32"));
  assert.equal(watch.tick(clock(1, "14:33")), "wait");
  assert.deepEqual(watch.looks, ["first"]);
});

it("days off count as not sure, but only together with the next look", () => {
  const well = new Watch();
  well.day(1, "fine");
  well.day(6, "fine");
  assert.equal(well.state!.state, "quiet");
  assert.deepEqual(well.told, []);
  assert.deepEqual(
    well.state!.days.slice(-5).map(({ verdict }) => verdict),
    ["unsure", "unsure", "unsure", "unsure", "fine"],
  );
  const unsure = new Watch();
  unsure.day(1, "fine");
  unsure.tick(clock(4));
  assert.deepEqual(unsure.told, []);
  unsure.say("unsure", clock(4, "06:02"));
  assert.equal(unsure.state!.state, "unsure");
  assert.equal(unsure.state!.since, day(2));
});

it("a second look the PC slept through is dropped, and the next day starts over", () => {
  const watch = new Watch();
  watch.day(1, "wrong");
  watch.tick(clock(2, "05:00"));
  // Before the daily time it can still run, and counts for the day of the first look.
  assert.deepEqual(watch.looks, ["first", "second"]);
  const late = new Watch();
  late.day(1, "wrong");
  late.tick(clock(2));
  assert.deepEqual(late.looks, ["first", "first"]);
  assert.deepEqual(late.state!.days.at(-1), { day: day(1), verdict: "unsure" });
  late.say("wrong", clock(2, "06:02"));
  assert.equal(late.state!.state, "second-look");
  assert.deepEqual(late.told, []);
});

it("two watchs on one database start one look", () => {
  const watch = new Watch();
  assert.equal(watch.tick(clock(1)), "changed");
  assert.equal(watch.tick(clock(1)), "wait");
  assert.deepEqual(watch.looks, ["first"]);
});

it("a clock set back repeats no day, but one that jumped far ahead stops no look", () => {
  const watch = new Watch();
  watch.day(4, "fine");
  assert.equal(watch.tick(clock(3)), "wait");
  // Once with a second look left waiting there, once with a verdict.
  for (const [n, verdict] of [
    [5, "wrong"],
    [6, "fine"],
  ] as const) {
    watch.day(20, verdict);
    watch.tick(clock(n));
    assert.equal(watch.state!.state, "quiet");
    watch.day(n, "fine");
    assert.deepEqual(watch.state!.days.at(-1), { day: day(n), verdict: "fine" });
    assert.equal(watch.state!.state, "quiet");
  }
});

it("an answer after the time limit counts for nothing, also before the next tick", () => {
  const watch = new Watch();
  watch.day(1, "wrong");
  watch.tick(clock(1, "07:02"));
  assert.equal(watch.say("wrong", clock(1, "07:47")), "late");
  assert.equal(watch.state!.state, "second-look");
  assert.deepEqual(watch.told, []);
  watch.tick(clock(1, "07:48"));
  assert.deepEqual(watch.state!.days.at(-1), { day: day(1), verdict: "unsure" });
});

it("the same answer twice counts once, and a different second one changes nothing", () => {
  const watch = new Watch();
  watch.tick(clock(1));
  const look = watch.state!.pending!.id;
  assert.equal(watch.say("fine", clock(1, "06:02"), look), "recorded");
  const after = watch.state;
  assert.equal(watch.say("fine", clock(1, "06:02"), look), "repeat");
  assert.equal(watch.say("wrong", clock(1, "06:03"), look), "repeat");
  assert.equal(watch.state, after);
});

it("a first look's agent cannot also give the second answer", () => {
  const watch = new Watch();
  watch.tick(clock(1));
  const look = watch.state!.pending!.id;
  watch.say("wrong", clock(1, "06:02"), look);
  assert.equal(watch.say("wrong", clock(1, "06:03"), look), "repeat");
  // Nor is the second look answered before it starts.
  assert.equal(watch.say("wrong", clock(1, "06:04")), "late");
  assert.equal(watch.state!.state, "second-look");
});

const endingOn = (n: number) => new Watch({ ...watched, until: day(n) });

it("the end date stops new daily looks, but a doubt still gets its second look", () => {
  const quiet = endingOn(1);
  quiet.day(1, "fine");
  assert.equal(quiet.tick(clock(2, "00:01")), "ended");

  const doubt = endingOn(1);
  doubt.tick(clock(1, "23:30"));
  doubt.say("wrong", clock(1, "23:40"));
  assert.equal(doubt.tick(clock(2, "00:10")), "wait");
  doubt.tick(clock(2, "00:41"));
  assert.deepEqual(doubt.looks, ["first", "second"]);
  doubt.say("fine", clock(2, "00:43"));
  assert.equal(doubt.tick(clock(2, "00:44")), "ended");
});

it("a goal that is red at its end date is looked at until it is well", () => {
  const watch = endingOn(1);
  watch.day(1, "wrong", "wrong");
  watch.day(2, "wrong");
  assert.equal(watch.state!.state, "wrong");
  watch.day(3, "fine");
  assert.equal(watch.tick(clock(3, "06:05")), "ended");
});

it("a doubt that comes to nothing does not post a second time that the agent is not sure", () => {
  const watch = new Watch();
  for (const n of [1, 2, 3]) watch.day(n, "unsure");
  watch.day(4, "wrong", "unsure");
  assert.equal(watch.state!.state, "unsure");
  assert.equal(watch.state!.since, day(1));
  assert.deepEqual(watch.told, ["unsure"]);
});

it("a second look that is not overdue is not dropped for the next daily look", () => {
  const watch = new Watch();
  watch.tick(clock(1, "23:30"));
  watch.say("wrong", clock(1, "23:50"));
  // The daily time is just after midnight here.
  watch.tick({ ...clock(2, "00:30"), dailyTime: true });
  assert.equal(watch.state!.pending!.look, "second");
  watch.tick({ ...clock(2, "00:51"), dailyTime: true });
  assert.deepEqual(watch.looks, ["first", "second"]);
});

it("nothing the user or a restored database left behind can answer", () => {
  const watch = new Watch();
  watch.day(1, "wrong");
  watch.tick(clock(1, "07:02"));
  const second = watch.state!.pending!.id;
  assert.equal(watch.send(stops, clock(1, "07:03")), undefined);
  assert.equal(watch.state, undefined);
  assert.equal(watch.say("wrong", clock(1, "07:04"), second), "late");
  // Checked again, and the new watch has a look running.
  watch.send(starts(), clock(1, "08:00"));
  watch.tick(clock(1, "08:00"));
  assert.equal(watch.say("wrong", clock(1, "08:01"), second), "late");
  assert.deepEqual(watch.told, []);
  // A look that a backup caught running is given up, whichever way the clock moved.
  for (const at of [clock(5), clock(1, "03:00")]) {
    const { now, day } = clock(2);
    const pending = { id: "old", look: "first", day, dueAt: now, startedAt: now } as const;
    const restored = new Watch({ ...watched, pending });
    restored.tick(at);
    assert.notEqual(restored.state!.pending?.id, "old");
  }
});

it("a false alarm is refused until the goal is red, and then drops a look that is running", () => {
  const watch = new Watch();
  watch.day(1, "wrong");
  watch.tick(clock(1, "07:02"));
  assert.equal(watch.send(falseAlarm("Not true"), clock(1, "07:03")), "checking-not-wrong");
  watch.say("wrong", clock(1, "07:04"));
  watch.tick(clock(2));
  const look = watch.state!.pending!.id;
  watch.send(falseAlarm("The test's own file"), clock(2, "06:01"));
  assert.equal(watch.state!.state, "quiet");
  assert.equal(watch.say("wrong", clock(2, "06:02"), look), "late");
  // The day's look starts over once, and can know the reason.
  assert.equal(watch.tick(clock(2, "06:03")), "changed");
  watch.say("fine", clock(2, "06:05"));
  assert.equal(watch.tick(clock(2, "20:00")), "wait");
  assert.deepEqual(watch.state!.days.at(-1), { day: day(2), verdict: "fine" });
});

it("the second false alarm stops the watch until the user starts it again", () => {
  const watch = new Watch();
  for (const n of [1, 2]) {
    watch.day(n, "wrong", "wrong");
    watch.send(falseAlarm(`Reason ${n}`), clock(n, "09:00"));
  }
  assert.equal(watch.state!.state, "paused");
  assert.equal(watch.tick(clock(3)), "wait");
  watch.send(starts(), clock(3));
  assert.equal(watch.state!.state, "quiet");
  assert.deepEqual(watch.state!.falseAlarms, []);
});

it("starting looks at once, a new end date keeps the history and a new sentence starts over", () => {
  const watch = new Watch();
  watch.state = undefined;
  watch.send(starts(), clock(1, "03:00"));
  watch.tick(clock(1, "03:00"));
  watch.say("fine", clock(1, "03:02"));
  // That was today's look.
  assert.equal(watch.tick(clock(1)), "wait");
  const { id } = watch.state!;
  watch.send(starts({ until: "2027-06-01" }), clock(1, "08:00"));
  assert.equal(watch.state!.until, "2027-06-01");
  assert.equal(watch.send(starts({ until: "2027-06-01" }), clock(1, "08:01")), "checking-already");
  assert.equal(watch.state!.answers.length, 1);
  watch.send(starts({ promise: "Another sentence." }), clock(1, "08:00"));
  assert.notEqual(watch.state!.id, id);
  assert.deepEqual(watch.state!.answers, []);
});

it("refuses what was decided about another check, or an earlier version of it, and says which", () => {
  const watch = new Watch();
  const old = seenCheck(watch.state!);
  const decisions = (seen: typeof old) =>
    [
      { ...starts({ until: "2027-06-01" }), seen },
      { ...stops, seen },
      { ...checksNow, seen },
      { ...falseAlarm("Not true"), seen, finding: "none" },
    ] as const;
  const refusesAll = (seen: typeof old, reason: string) => {
    const before = watch.state;
    for (const command of decisions(seen))
      if (reason !== "checking-changed" || command.type !== "group.stop-checking")
        assert.equal(watch.send(command, clock(1, "09:00")), reason, command.type);
    assert.equal(watch.state, before);
  };
  // Two windows move the end date. The second one did not see the first.
  watch.send({ ...starts({ until: "2027-04-01" }), seen: old }, clock(1, "08:00"));
  refusesAll(old, "checking-changed");
  watch.send(stops, clock(1, "08:01"));
  refusesAll(old, "checking-stopped");
  watch.send({ ...starts(), seen: null }, clock(1, "08:02"));
  refusesAll(old, "checking-restarted");
  assert.equal(
    watch.send({ ...starts({ promise: "Another." }), seen: null }, clock(1, "08:03")),
    "checking-started",
  );
  // A look's answer is no change of the user's, so it stands in the way of nothing.
  const { id, revision } = watch.state!;
  watch.tick(clock(1, "08:04"));
  watch.say("fine", clock(1, "08:05"));
  assert.equal(watch.send({ ...stops, seen: { id, revision } }, clock(1, "08:06")), undefined);
});

it("stops the check the user saw whatever changed in it, and edits it while its settings are the same", () => {
  const watch = new Watch();
  watch.day(1, "wrong", "wrong");
  const seen = seenCheck(watch.state!);
  const edit = (until: string) => ({ ...starts({ until }), seen });
  // Another device calls a false alarm and asks for a look. Neither touches the settings.
  watch.send(falseAlarm("The test's own file"), clock(1, "08:00"));
  watch.send(checksNow, clock(1, "08:01"));
  assert.equal(watch.send(edit("2027-04-01"), clock(1, "08:02")), undefined);
  // That edit did, so the next one from the old window is refused, but its Stop is not.
  assert.equal(watch.send(edit("2027-05-01"), clock(1, "08:03")), "checking-changed");
  assert.equal(watch.send({ ...stops, seen }, clock(1, "08:04")), undefined);
  assert.equal(watch.state, undefined);
});

it("an old edit does not start a check again that a second false alarm paused", () => {
  const watch = new Watch();
  watch.day(1, "wrong", "wrong");
  watch.send(falseAlarm("Reason 1"), clock(1, "09:00"));
  watch.day(2, "wrong", "wrong");
  const seen = seenCheck(watch.state!);
  watch.send(falseAlarm("Reason 2"), clock(2, "09:00"));
  const edit = { ...starts({ until: "2027-04-01" }), seen };
  assert.equal(watch.send(edit, clock(2, "09:01")), "checking-changed");
  assert.equal(watch.state!.state, "paused");
});

it("a false alarm is about the finding the user read, not a newer one", () => {
  const watch = new Watch();
  watch.day(1, "wrong", "wrong");
  const finding = brokenFinding(watch.state!)!.lookId;
  watch.day(2, "wrong");
  const late = { ...falseAlarm("The test's own file"), finding };
  assert.equal(watch.send(late, clock(2, "09:00")), "checking-new-finding");
  assert.equal(watch.state!.state, "wrong");
  assert.equal(watch.send(falseAlarm("The test's own file"), clock(2, "09:01")), undefined);
  assert.equal(watch.state!.state, "quiet");
});

it("only the user starts, stops or corrects, and only on a finished goal", () => {
  const red = { ...watched, state: "wrong" } as const;
  const thread = { kind: "thread", environmentId, threadId: ThreadId.make("a") } as const;
  for (const command of [starts(), stops, checksNow, falseAlarm("Not true")])
    for (const actor of [thread, { kind: "system", program: "Release bot" } as const]) {
      const watch = new Watch(red);
      assert.equal(watch.send(command, clock(1), {}, actor), "checking-user-only");
      assert.equal(watch.state, red);
    }
  const none = new Watch();
  none.state = undefined;
  for (const status of ["active", "dropped", null] as const)
    assert.equal(none.send(starts(), clock(1), { status }), "checking-goal-not-done");
  assert.equal(none.send(starts({ until: day(0) }), clock(1)), "checking-until-past");
  assert.equal(none.send(stops, clock(1)), "checking-stopped");
  assert.equal(none.send(checksNow, clock(1)), "checking-stopped");
  assert.equal(none.send(falseAlarm("Not true"), clock(1)), "checking-stopped");
});

it("a look the user asks for starts at once, but gives an agent no way around the hour", () => {
  const watch = new Watch();
  watch.day(1, "fine");
  assert.equal(
    watch.send(checksNow, clock(1, "08:00"), { status: "active" }),
    "checking-goal-not-done",
  );
  assert.equal(watch.send(checksNow, clock(1, "08:00")), undefined);
  assert.equal(watch.send(checksNow, clock(1, "08:00")), "checking-under-way");
  watch.tick(clock(1, "08:00"));
  assert.isTrue(watch.state!.pending!.asked);
  for (const isDone of [false, true])
    watch.state = checkingAfterStatus(
      watch.state!,
      isDone,
      clock(1, "08:01").now,
      freshId(),
      false,
    );
  assert.equal(watch.tick(clock(1, "08:59")), "wait");
  // Nobody sees it as under way while it waits.
  assert.isUndefined(watch.state!.pending!.asked);
  watch.tick(clock(1, "09:00"));
  assert.deepEqual(watch.looks, ["first", "first", "first"]);
  watch.say("fine", clock(1, "09:02"));
  watch.state = { ...watch.state!, state: "paused" };
  assert.equal(watch.send(checksNow, clock(1, "10:00")), "checking-not-found");
});

it("a clock set back starts the check over, whatever the wrong days had made of it", () => {
  const red = (n: number) => (watch: Watch) => watch.day(n, "wrong", "wrong");
  const says = (n: number, reason: string) => (watch: Watch) =>
    watch.send(falseAlarm(reason), clock(n, "14:00"));
  for (const before of [
    [red(20)],
    // A real red from before the jump, once pushed out of the shown days and once called false there.
    [red(2), (watch: Watch) => watch.day(25, "fine")],
    [red(2), (watch: Watch) => watch.day(12, "fine"), red(13), says(13, "Later")],
    [(watch: Watch) => watch.day(5, "fine"), (watch: Watch) => watch.day(20, "wrong")],
  ]) {
    const watch = new Watch();
    for (const step of before) step(watch);
    const { looks } = watch;
    looks.length = 0;
    watch.tick(clock(5, "14:00"));
    const { state, since, days, answers, falseAlarms } = watch.state!;
    assert.deepEqual(
      { state, since, days, answers, falseAlarms },
      { state: "quiet", since: day(5), days: [], answers: [], falseAlarms: [] },
    );
    // It looks at once, and what is really wrong is red again after two looks.
    assert.deepEqual(looks, ["first"]);
    watch.say("wrong", clock(5, "14:02"));
    assert.equal(watch.state!.state, "second-look");
    watch.tick(clock(5, "15:02"));
    watch.say("wrong", clock(5, "15:04"));
    assert.equal(watch.state!.state, "wrong");
  }
});

it("a clock set back keeps a false alarm the user gave before it jumped", () => {
  const watch = new Watch();
  watch.day(2, "wrong", "wrong");
  watch.send(falseAlarm("The test's own file"), clock(2, "14:00"));
  watch.day(20, "fine");
  watch.tick(clock(5));
  assert.deepEqual(
    watch.state!.falseAlarms.map(({ reason }) => reason),
    ["The test's own file"],
  );
});

it("finishing a goal again and again starts no more than one look an hour", () => {
  const watch = new Watch();
  watch.tick(clock(1));
  for (const minute of ["01", "02", "03"]) {
    const at = clock(1, `06:${minute}`);
    for (const isDone of [false, true])
      watch.state = checkingAfterStatus(watch.state!, isDone, at.now, freshId(), false);
    assert.equal(watch.tick(at), "wait");
  }
  watch.tick(clock(1, "07:00"));
  assert.deepEqual(watch.looks, ["first", "first"]);
});

it("keeps the goal's name and the results folder as they were when the user started it", () => {
  const watch = new Watch();
  watch.state = undefined;
  const command = { ...starts(), results: "/results/latest" };
  const start = (resultsTarget: string, name: string, projectPath = "/project") => {
    const seen = watch.state ? seenCheck(watch.state) : null;
    const decided = decideChecking({
      command: { ...command, seen },
      actor: { kind: "user" },
      goal: { ...goal, name, ...(watch.state === undefined ? {} : { keepChecking: watch.state }) },
      clock: clock(1),
      freshId,
      resultsTarget,
      projectPath,
    });
    if (isGroupError(decided)) return decided.reason;
    watch.state = decided.after ?? undefined;
  };
  start("/results/1", "It\u202e is\u200b fast\n");
  assert.equal(watch.state!.goalName, "It is fast");
  assert.equal(watch.state!.resultsTarget, "/results/1");
  const { id } = watch.state!;
  assert.equal(start("/results/1", "Renamed"), "checking-already");
  // Starting it again is how the user accepts another folder.
  start("/results/2", "Renamed");
  assert.notEqual(watch.state!.id, id);
  assert.equal(watch.state!.resultsTarget, "/results/2");
  start("/results/2", "Renamed", "/elsewhere");
  assert.equal(watch.state!.projectPath, "/elsewhere");
});
