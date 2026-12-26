import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  GoalCheckId,
  GoalDecisionId,
  GroupId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type GoalEvidenceReport,
  type GoalPhase,
  type Group,
  type ThreadQuestion,
} from "@weave/contracts";

import {
  goalPhases,
  recordedStages,
  openFindings,
  stillPlanned,
  withFindingNumbers,
  withRechecks,
  type PhaseResult,
  type PhaseRun,
} from "./phaseTimeline.ts";

const environmentId = EnvironmentId.make("environment:test");
const ref = (thread: string) => ({ environmentId, threadId: ThreadId.make(thread) });
const at = (minute: number) => `2026-01-01T08:${String(minute).padStart(2, "0")}:00.000Z`;
const goal: Group = {
  id: GroupId.make("00000000-0000-4000-8000-000000000001"),
  name: "Goal",
  parentId: GroupId.make("00000000-0000-4000-8000-000000000002"),
  homeProject: { environmentId, projectId: ProjectId.make("project") },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at(0),
  updatedAt: at(0),
};
const run = (
  thread: string,
  role: PhaseRun["role"],
  from: number,
  to: number | null,
  finalText: string | null = null,
): PhaseRun => ({
  id: RunId.make(`${thread}:${from}`),
  thread: ref(thread),
  title: thread,
  subagent: true,
  glyphSeed: null,
  model: "model",
  role,
  startedAt: at(from),
  endedAt: to === null ? null : at(to),
  state: to === null ? "running" : "finished",
  finalText,
});
let sequence = 0;
const result = (
  { id, thread, startedAt }: Pick<PhaseRun, "id" | "thread" | "startedAt">,
  minute: number,
  report: Partial<GoalEvidenceReport>,
): PhaseResult => ({
  sequence: ++sequence,
  at: at(minute),
  runId: id,
  thread,
  startedAt,
  completion: false,
  outdated: false,
  report: { kind: "implementation", summary: "Built it", ...report },
});
const phases = (input: Partial<Parameters<typeof goalPhases>[0]>) =>
  goalPhases({ goal, runs: [], results: [], answers: [], ...input });
const shape = (input: Partial<Parameters<typeof goalPhases>[0]>) =>
  phases(input).map(({ kind, contributors }) => [
    kind,
    ...contributors.map(({ thread, turns }) => `${thread.threadId} ${turns}`),
  ]);

describe("stillPlanned", () => {
  const worker = run("a", "implementation", 1, 30);
  const other = run("b", "review", 12, 30);
  const plan = {
    at: at(10),
    phases: [
      { name: "Build", kind: "implementation" },
      { name: "Skeptical review", kind: "review", by: "other_model" },
      { name: "Land", kind: "landing" },
    ],
  } as const;
  const ahead = (...results: PhaseResult[]) => stillPlanned(plan, results).map(({ name }) => name);
  const all = ["Build", "Skeptical review", "Land"];
  const skeptical = { kind: "review", name: "Skeptical review" } as const;

  it.each<[string, () => PhaseResult[], string[]]>([
    ["nothing was recorded", () => [], all],
    [
      "an unnamed result has the usual name of its kind",
      () => [result(worker, 11, {})],
      all.slice(1),
    ],
    [
      "a name matches however it is written",
      () => [result(other, 13, { ...skeptical, name: "skeptical  Review", result: "passed" })],
      ["Build", "Land"],
    ],
    [
      "another review is not the planned one",
      () => [result(other, 13, { kind: "review", result: "passed" })],
      all,
    ],
    [
      "work under the review's name is no review",
      () => [result(worker, 11, { name: "Skeptical review" })],
      all,
    ],
    [
      "a review that found problems took place",
      () => [result(other, 13, { ...skeptical, result: "failed" })],
      ["Build", "Land"],
    ],
    ["a build that failed is still ahead", () => [result(worker, 11, { result: "failed" })], all],
    [
      "a build that is partly done is still ahead",
      () => [result(worker, 11, { result: "partial" })],
      all,
    ],
    [
      "a landing that does not say it worked is still ahead",
      () => [result(worker, 11, { kind: "landing" })],
      all,
    ],
    [
      "a skipped phase is in the timeline instead",
      () => [result(other, 13, { ...skeptical, result: "skipped" })],
      ["Build", "Land"],
    ],
    ["a result from before the plan settles nothing", () => [result(worker, 9, {})], all],
    [
      "a late word on a finished version settles nothing",
      () => [{ ...result(worker, 11, {}), outdated: true }],
      all,
    ],
  ])("%s", (_, results, expected) => {
    assert.deepEqual(ahead(...results()), expected);
  });

  it("keeps both of two reviews that one turn reports without a subject", () => {
    const calm = result(other, 14, { kind: "review", name: "Calm review", result: "passed" });
    const wanted = {
      at: at(10),
      phases: [
        { name: "Skeptical review", kind: "review" },
        { name: "Calm review", kind: "review" },
      ],
    } as const;
    const first = result(other, 13, { ...skeptical, result: "failed" });
    assert.deepEqual(stillPlanned(wanted, [first, calm]), []);
    // A subject in the words of the other review's name is about something else.
    const aside = { kind: "review", subject: "Skeptical review", result: "passed" } as const;
    assert.deepEqual(
      stillPlanned(wanted, [first, calm, result(other, 14, { ...aside, name: "Aside" })]),
      [],
    );
    // The same review again replaces what the turn said before, and the usual name is no name.
    const again = result(other, 15, { ...skeptical, name: "skeptical review", result: "partial" });
    assert.deepEqual(stillPlanned(wanted, [first, calm, again]), [wanted.phases[0]]);
    const plain = result(other, 16, { kind: "review", summary: "First" });
    const usual = result(other, 17, { kind: "review", name: "Review", summary: "Second" });
    const [phase] = phases({ runs: [other], results: [plain, usual] });
    assert.deepEqual(
      phase?.results.map(({ report }) => report.summary),
      ["Second"],
    );
  });

  it("follows corrections, and takes one of earlier work for no new work", () => {
    const built = result(worker, 11, {});
    const failed = result(other, 13, { result: "failed", correctsSequence: built.sequence });
    assert.deepEqual(ahead(built), ["Skeptical review", "Land"]);
    assert.deepEqual(ahead(built, failed), all);
    const early = result(worker, 9, {});
    assert.deepEqual(ahead(early, result(other, 13, { correctsSequence: early.sequence })), all);
  });
});

const unfixedFindings = (results: PhaseResult[]) => openFindings(results).unfixed;

describe("goalPhases", () => {
  it("joins one agent's turns of a kind until something else happens", () => {
    assert.deepEqual(
      shape({
        runs: [
          run("a", "implementation", 1, 5),
          run("a", "implementation", 6, 9),
          run("b", "review", 10, 12),
          run("a", "implementation", 13, 20),
        ],
      }),
      [
        ["implementation", "a 1"],
        ["review", "b 1"],
        ["implementation", "a 2"],
      ],
    );
  });

  it("joins a review and a test at the same time, but not one after the other", () => {
    const review = run("a", "review", 1, 5);
    assert.deepEqual(shape({ runs: [review, run("b", "test", 3, 9)] }), [["review", "a 1", "b 1"]]);
    assert.deepEqual(shape({ runs: [review, run("b", "test", 6, 9)] }), [
      ["test", "b 1"],
      ["review", "a 1"],
    ]);
  });

  it("keeps two agents building at once apart, each across its own turns", () => {
    assert.deepEqual(
      shape({
        runs: [
          run("a", "implementation", 1, 5),
          run("b", "implementation", 2, 6),
          run("a", "implementation", 7, 8),
          run("b", "implementation", 9, null),
        ],
      }),
      [
        ["implementation", "b 2"],
        ["implementation", "a 2"],
      ],
    );
    assert.isNull(phases({ runs: [run("a", null, 1, null)] })[0]!.endedAt);
  });

  it("names a phase by what its agent reported, and claims nothing when it reported nothing", () => {
    const first = run("a", "design", 1, 5, "I built **it**.");
    const second = run("a", "design", 6, 9, "And a second one.");
    const [built, designed] = phases({
      runs: [first, second],
      results: [result(second, 8, { kind: "implementation" })],
    });
    assert.equal(built!.kind, "implementation");
    assert.equal(built!.results[0]!.report.summary, "Built it");
    assert.equal(designed!.kind, "design");
    assert.deepEqual(designed!.results, []);
    assert.deepEqual(designed!.contributors[0]!.report, {
      text: "I built **it**.",
      partial: false,
    });
  });

  it("keeps a review as it was and moves only its findings' marks, by a later phase", () => {
    const review = run("r", "review", 1, 5);
    const build = run("b", "implementation", 6, 9);
    const again = run("s", "review", 10, 12);
    const raised = result(review, 4, {
      kind: "review",
      result: "failed",
      summary: "Not yet",
      findings: [
        { number: 1, text: "Empty exports fail", state: "not_fixed" },
        { number: 2, text: "Dates are wrong", state: "not_fixed" },
        { number: 3, text: "No dark icon", state: "left_out", reason: "Wanted by nobody" },
      ],
    });
    const fixed = result(build, 8, {
      fixes: [
        { finding: 1, state: "fixed" },
        { finding: 2, state: "fixed" },
      ],
    });
    const recheck = result(again, 11, {
      kind: "review",
      fixes: [{ finding: 2, state: "not_fixed", reason: "Only in one time zone" }],
      findings: [{ number: 4, text: "A new one", state: "not_fixed" }],
    });
    const read = (runs: PhaseRun[], results: PhaseResult[]) =>
      phases({ runs, results }).find(({ id }) => id === review.id)!;
    const before = read([review], [raised]);
    const after = read([review, build, again], [raised, fixed, recheck]);
    assert.deepEqual(
      after.results.map(({ report }) => report),
      before.results.map(({ report }) => report),
    );
    assert.deepEqual(
      after.findings.map(({ number, state, settledBy, reason }) => [
        number,
        state,
        settledBy,
        reason,
      ]),
      [
        [1, "fixed", build.id, undefined],
        [2, "not_fixed", again.id, "Only in one time zone"],
        [3, "left_out", null, "Wanted by nobody"],
      ],
    );
    assert.deepEqual(unfixedFindings([raised, fixed, recheck]), [
      { number: 2, text: "Dates are wrong" },
      { number: 4, text: "A new one" },
    ]);
  });

  it("shows a turn's last result, and keeps what its first one found", () => {
    const review = run("r", "review", 1, 5);
    const first = result(review, 3, {
      kind: "review",
      result: "failed",
      summary: "Not yet",
      findings: [{ number: 1, text: "Slow", state: "not_fixed" }],
    });
    const second = result(review, 4, { kind: "review", result: "passed", summary: "Fine" });
    const [phase] = phases({ runs: [review], results: [first, second] });
    assert.deepEqual(
      phase!.results.map(({ report }) => report.summary),
      ["Fine"],
    );
    assert.deepEqual(
      phase!.findings.map(({ number, state }) => [number, state]),
      [[1, "not_fixed"]],
    );
  });

  it("takes a corrected report's marks back, and keeps the numbers of its findings", () => {
    const review = run("r", "review", 1, 5);
    const raised = result(review, 4, {
      kind: "review",
      findings: [
        { number: 1, text: "Slow", state: "not_fixed" },
        { number: 2, text: "Ugly", state: "fixed" },
      ],
    });
    const claimed = {
      ...result(run("b", null, 6, 9), 8, { fixes: [{ finding: 1, state: "fixed" }] }),
      completion: true,
    };
    const corrected = (of: PhaseResult, report: Partial<GoalEvidenceReport>) => ({
      ...result(run("b", null, 10, 12), 11, { correctsSequence: of.sequence, ...report }),
      completion: true,
    });
    assert.deepEqual(unfixedFindings([raised, claimed]), []);
    const back = corrected(claimed, { summary: "The fix did not ship" });
    assert.deepEqual(unfixedFindings([raised, claimed, back]), [{ number: 1, text: "Slow" }]);
    const [, phase] = phases({ runs: [review], results: [raised, claimed, back] });
    assert.deepEqual(
      phase!.findings.map(({ number, settledBy }) => [number, settledBy]),
      [
        [1, null],
        [2, null],
      ],
    );
    assert.deepEqual(unfixedFindings([raised, corrected(raised, { kind: "review" })]), [
      { number: 1, text: "Slow" },
      { number: 2, text: "Ugly" },
    ]);
  });

  it("keeps what a turn built beside what it landed, with the findings the build fixed", () => {
    const review = run("r", "review", 1, 5);
    const build = run("b", null, 6, 9);
    const results = [
      result(review, 4, {
        kind: "review",
        findings: [{ number: 1, text: "Slow", state: "not_fixed" }],
      }),
      result(build, 7, { fixes: [{ finding: 1, state: "fixed" }] }),
      result(build, 8, { kind: "landing", summary: "Landed", result: "passed" }),
    ];
    assert.deepEqual(unfixedFindings(results), []);
    assert.deepEqual(
      phases({ runs: [review, build], results }).map(({ kind }) => kind),
      ["landing", "implementation", "review"],
    );
  });

  it("tells a fix that a reviewer checked again from one that only its agent claims", () => {
    const review = run("r", "review", 1, 5);
    const build = run("b", "implementation", 6, 9);
    // The test began first and reported last.
    const phone = run("t", "test", 10, 14);
    const again = run("s", "review", 11, 13);
    const third = run("u", "review", 20, 22);
    const raised = result(review, 4, {
      kind: "review",
      findings: [1, 2, 3].map((number) => ({ number, text: `F${number}`, state: "not_fixed" })),
    });
    const fixed = result(build, 8, {
      fixes: [1, 2].map((finding) => ({ finding, state: "fixed" as const })),
    });
    const checked = result(again, 12, {
      kind: "review",
      findings: [{ number: 4, text: "F4", state: "not_fixed" }],
      fixes: [
        { finding: 1, state: "fixed" },
        { finding: 3, state: "not_fixed" },
      ],
      rechecked: [1, 3],
    });
    const tried = result(phone, 13, { kind: "test", result: "passed", rechecked: [] });
    const reopened = result(third, 21, {
      kind: "review",
      fixes: [{ finding: 2, state: "not_fixed" }],
      rechecked: [2],
    });
    const read = (runs: PhaseRun[], results: PhaseResult[]) => {
      const all = phases({ runs, results });
      return (id: string) => all.find((phase) => phase.id === id)!;
    };
    const runs = [review, build, phone, again];
    const results = [raised, fixed, checked, tried];
    const now = read(runs, results);
    assert.deepEqual(
      now(review.id).findings.map(({ number, state, settledBy, checkedBy }) => [
        number,
        state,
        settledBy,
        checkedBy,
      ]),
      [
        [1, "fixed", build.id, phone.id],
        [2, "fixed", build.id, undefined],
        [3, "not_fixed", null, undefined],
      ],
    );
    // Nobody asked the first reviewer about anything earlier, so nothing is said of it.
    assert.notProperty(now(review.id), "fromEarlier");
    const met = now(phone.id).fromEarlier!;
    assert.deepEqual([met.fixed, met.notFixed], [2, 1]);
    assert.deepEqual(
      met.findings.map(({ number, state, checkedBy, later }) => [number, state, checkedBy, later]),
      [
        [1, "fixed", phone.id, false],
        [3, "not_fixed", undefined, false],
        [2, "fixed", undefined, false],
      ],
    );
    assert.deepEqual(openFindings(results), {
      unfixed: [
        { number: 3, text: "F3" },
        { number: 4, text: "F4" },
      ],
      unchecked: [{ number: 2, text: "F2" }],
      subjects: [],
    });
    // The third review does not meet what the second had settled, and the second shows what came of it.
    const later = read([...runs, third], [...results, reopened]);
    assert.deepEqual(
      later(third.id).fromEarlier!.findings.map(({ number, state }) => [number, state]),
      [
        [2, "not_fixed"],
        [3, "not_fixed"],
        [4, "not_fixed"],
      ],
    );
    assert.deepInclude(later(phone.id).fromEarlier!.findings, {
      number: 2,
      text: "F2",
      state: "not_fixed",
      settledBy: third.id,
      later: true,
    });
  });

  it("does not let a reviewer vouch for a fix that came after its turn began", () => {
    const review = run("r", "review", 1, 5);
    const slow = run("s", "review", 10, 30);
    const build = run("b", "implementation", 12, 16);
    const raised = result(review, 4, {
      kind: "review",
      findings: [{ number: 1, text: "Slow", state: "not_fixed" }],
    });
    const fix = (minute: number) =>
      result(build, minute, { subject: `Fix ${minute}`, fixes: [{ finding: 1, state: "fixed" }] });
    const vouches = result(slow, 29, {
      kind: "review",
      fixes: [{ finding: 1, state: "fixed" }],
      rechecked: [1],
    });
    // Reported in the order given.
    const read = (...given: PhaseResult[]) => {
      const results = given.map((one, index) => ({ ...one, sequence: 9_000 + index }));
      return phases({ runs: [review, slow, build], results: [raised, ...results] }).find(
        ({ id }) => id === slow.id,
      )!.fromEarlier!.findings[0]!;
    };
    assert.deepInclude(read(fix(8), vouches), {
      state: "fixed",
      checkedBy: slow.id,
      said: "fixed",
    });
    const unseen = read(fix(8), fix(15), vouches);
    assert.equal(unseen.state, "fixed");
    assert.notProperty(unseen, "checkedBy");
    assert.notProperty(unseen, "said");
    // Nor does it settle one that was reopened after a fix which it cannot have seen.
    const reopened = result(run("t", "review", 17, 19), 18, {
      kind: "review",
      fixes: [{ finding: 1, state: "not_fixed" }],
      rechecked: [1],
    });
    assert.equal(read(fix(15), reopened, vouches).state, "not_fixed");
    // A fix reported again is another fix, which the earlier check says nothing of.
    const again = fix(40);
    const since = read(fix(8), vouches, again);
    assert.deepInclude(since, { state: "fixed", later: true });
    assert.notProperty(since, "checkedBy");
  });

  it("keeps a late report on a finished version from moving a reopened goal's findings", () => {
    const review = run("r", "review", 1, 5);
    const raised = result(review, 4, {
      kind: "review",
      subject: "Screens",
      findings: [{ number: 1, text: "Slow", state: "not_fixed" }],
    });
    const late = {
      ...result(run("b", null, 6, 9), 8, {
        subject: "Screens",
        fixes: [{ finding: 1, state: "fixed" }],
      }),
      completion: true,
    };
    assert.deepEqual(unfixedFindings([raised, late]), []);
    const outdated = { ...late, outdated: true };
    assert.deepEqual(unfixedFindings([raised, outdated]), [{ number: 1, text: "Slow" }]);
    const shown = phases({ runs: [review], results: [raised, outdated] });
    assert.deepEqual(
      shown.flatMap(({ results }) => results.map(({ replaced }) => replaced)),
      [undefined, undefined],
    );
  });

  it("takes the verdict reported last, whichever turn began last", () => {
    const early = run("a", "review", 1, 20);
    const late = run("b", "review", 5, 10);
    const raised = result(run("r", "review", 0, 0), 0, {
      kind: "review",
      findings: [{ number: 1, text: "Slow", state: "not_fixed" }],
    });
    const says = (turn: PhaseRun, minute: number, state: "fixed" | "not_fixed") =>
      result(turn, minute, {
        kind: "review",
        summary: state,
        fixes: [{ finding: 1, state }],
        rechecked: [1],
      });
    const [phase] = phases({
      runs: [early, late],
      results: [raised, says(late, 9, "not_fixed"), says(early, 19, "fixed")],
    });
    assert.deepEqual(
      phase!.results.map(({ report }) => report.summary),
      ["not_fixed", "fixed"],
    );
    assert.deepInclude(phase!.fromEarlier!.findings[0], {
      state: "fixed",
      settledBy: early.id,
      said: "fixed",
    });
  });

  it("tells what a review saw from what was fixed since", () => {
    const first = run("r", "review", 1, 3);
    const second = run("s", "review", 10, 12);
    const build = run("b", "implementation", 20, 22);
    const finding = (number: number) => ({
      number,
      text: `F${number}`,
      state: "not_fixed" as const,
    });
    const [, seen] = phases({
      runs: [first, second, build],
      results: [
        result(first, 2, { kind: "review", findings: [1, 2, 3].map(finding) }),
        result(run("c", null, 5, 6), 6, { fixes: [{ finding: 1, state: "fixed" }] }),
        result(second, 11, { kind: "review", rechecked: [] }),
        result(build, 21, { fixes: [{ finding: 2, state: "fixed" }] }),
      ],
    }).filter(({ kind, fromEarlier }) => kind === "implementation" || fromEarlier);
    const { fixed, fixedSince, notFixed } = seen!.fromEarlier!;
    assert.deepEqual([fixed, fixedSince, notFixed], [1, 1, 1]);
  });

  it("calls evidence old only for a build that may have changed something, and never its own", () => {
    const test = run("t", "test", 1, 3);
    const build = run("b", "implementation", 5, 9);
    const read = (outcome: GoalEvidenceReport["result"] & {}, outdated = false) =>
      Object.fromEntries(
        phases({
          runs: [test, build],
          results: [
            result(test, 2, { kind: "test", summary: "Unnamed" }),
            result(test, 3, { kind: "test", summary: "Named", subject: "Phone screens" }),
            result(build, 6, { kind: "design", summary: "Same turn" }),
            { ...result(build, 8, { summary: "Build", result: outcome }), outdated },
          ],
        }).flatMap(({ results }) =>
          results.map(({ report, beforeBuild }) => [report.summary, beforeBuild === true]),
        ),
      );
    const none = { Unnamed: false, Named: false, "Same turn": false, Build: false };
    assert.deepEqual(read("passed"), { ...none, Unnamed: true });
    for (const outcome of ["failed", "skipped"] as const) assert.deepEqual(read(outcome), none);
    assert.deepEqual(read("passed", true), none);
  });

  it("ages the pictures of a message by the turns that showed them", () => {
    const picture = "![After](/tmp/after.png)";
    const runs = [
      run("a", "test", 1, 3, picture),
      run("b", "implementation", 5, 9, picture),
      run("c", "test", 10, 12, picture),
    ];
    const [after, build, before] = phases({ runs, results: [result(runs[1]!, 8, {})] });
    assert.deepEqual(
      [after, build, before].map((phase) => phase!.contributors[0]!.beforeBuild === true),
      [false, false, true],
    );
  });

  it("says whether a report's own thread corrected it", () => {
    const report = result(run("a", null, 1, 3), 2, {});
    const correct = (thread: string) => ({
      ...result(run(thread, null, 5, 7), 6, { correctsSequence: report.sequence }),
      completion: true,
    });
    const read = (by: PhaseResult) =>
      phases({ results: [{ ...report, completion: true }, by] })[0]!.corrected![0]!.replaced!
        .corrected;
    assert.equal(read(correct("a")), "by_itself");
    assert.equal(read(correct("b")), "by_another");
    assert.equal(read({ ...correct("b"), thread: null }), "by_another");
  });

  it("notes what a review or test checked, and takes nobody's word for it", () => {
    const fixes = [
      { finding: 1, state: "fixed" as const },
      { finding: 2, state: "left_out" as const },
    ];
    const report = { summary: "Done", fixes, rechecked: [9] };
    assert.deepEqual(withRechecks({ ...report, kind: "test" }).rechecked, [1]);
    assert.notProperty(withRechecks({ ...report, kind: "implementation" }), "rechecked");
  });

  it("replaces evidence only by newer evidence with its name, and keeps what was corrected", () => {
    const first = run("a", "implementation", 1, 5);
    const second = run("b", "test", 6, 9);
    const results = [
      result(first, 2, { summary: "Old", subject: "Phone screens" }),
      result(first, 3, { summary: "Wide", subject: "Wide screens" }),
      result(first, 4, { summary: "Unnamed" }),
      result(second, 7, { kind: "test", summary: "Typo", result: "failed" }),
      result(second, 8, { kind: "test", summary: "New", subject: "phone  Screens" }),
      result(second, 9, { kind: "test", summary: "No typo", result: "passed" }),
    ];
    const [test, build] = phases({ runs: [first, second], results });
    const shown = (all: GoalPhase["results"] = []) =>
      all.map(({ report, replaced }) => [report.summary, replaced]);
    assert.deepEqual(shown(build!.results), [
      ["Old", { at: at(8) }],
      ["Wide", undefined],
      ["Unnamed", undefined],
    ]);
    assert.deepEqual(shown(test!.results), [
      ["New", undefined],
      ["No typo", undefined],
    ]);
    assert.deepEqual(shown(test!.corrected), [
      ["Typo", { at: at(9), corrected: "by_itself", result: "passed" }],
    ]);
    assert.deepEqual(openFindings(results).subjects, ["phone  Screens", "Wide screens"]);
  });

  it("reads past a finding without a number", () => {
    const review = run("r", "review", 1, 5);
    const [phase] = phases({
      runs: [review],
      results: [
        result(review, 4, { kind: "review", findings: [{ text: "Slow", state: "not_fixed" }] }),
      ],
    });
    assert.lengthOf(phase!.results, 1);
    assert.deepEqual(phase!.findings, []);
  });

  it("numbers findings past every one the goal had, but a repeated report keeps its own", () => {
    const review = run("r", "review", 1, 5);
    const before = result(review, 3, {
      findings: [{ number: 2, text: "Slow", state: "not_fixed" }],
    });
    const again = withFindingNumbers(
      {
        kind: "review",
        summary: "Again",
        findings: [
          { text: "New one", state: "not_fixed" },
          { text: "slow ", state: "not_fixed" },
        ],
      },
      [before],
      7,
    );
    assert.deepEqual(
      again.findings?.map(({ number }) => number),
      [8, 2],
    );
  });

  it("says when an agent wrote down what the user decided or answered", () => {
    const byAgent = { kind: "thread" as const, ...ref("a") };
    const decision = (id: number, recordedBy: typeof byAgent | { kind: "user" }) => ({
      id: GoalDecisionId.make(`00000000-0000-4000-8000-00000000030${id}`),
      version: 1,
      kind: "design" as const,
      choice: `Choice ${id}`,
      rationale: "Because",
      decidedBy: "user" as const,
      recordedBy,
      recordedAt: at(id),
      withdrawn: false,
    });
    const settled = {
      id: "Q1",
      prompt: "Ship it?",
      options: [],
      recommendedOptionIds: [],
      multiSelect: false,
      state: "answered",
      createdAt: at(1),
      closedAt: at(3),
      answer: { chosenOptionIds: [], notes: "Yes", submittedAt: at(3) },
      answeredBy: "agent",
      replacedBy: null,
    } satisfies ThreadQuestion;
    assert.deepEqual(
      phases({
        goal: { ...goal, decisions: [decision(1, byAgent), decision(2, { kind: "user" })] },
        answers: [{ thread: ref("a"), question: settled }],
      }).map(({ answer }) => [answer?.text, answer?.reportedByAgent]),
      [
        ["Yes", true],
        ["Choice 2", false],
        ["Choice 1", true],
      ],
    );
  });

  it("says what is recorded as built, landed, released and installed", () => {
    const [build, land, release, install] = [1, 2, 3, 4].map((from) => run("a", null, from, 9));
    assert.equal(
      recordedStages({}, []),
      "Recorded so far: nothing. Not recorded: built, landed, released, installed.",
    );
    assert.equal(
      recordedStages({}, [
        result(build!, 7, {}),
        result(land!, 8, { kind: "landing", revision: "abc123", result: "passed" }),
        result(release!, 8, { kind: "release", summary: "Ready to release" }),
        result(install!, 9, { kind: "install", result: "failed" }),
      ]),
      "Recorded so far: built, landed (abc123). Not recorded: released, installed.",
    );
  });

  it("keeps work under two names apart, and an unnamed turn with the phase it continues", () => {
    const turns = [1, 6, 11].map((from) => run("a", "review", from, from + 3));
    const name = (index: number, name: string) =>
      result(turns[index]!, turns[index]!.startedAt === at(1) ? 3 : 12, { kind: "review", name });
    assert.deepEqual(
      shape({ runs: turns, results: [name(0, "Skeptical review"), name(2, "Final review")] }),
      [
        ["review", "a 1"],
        ["review", "a 2"],
      ],
    );
  });

  it("shows a landing on its own beside the build that did it, once per version", () => {
    const build = run("a", "implementation", 1, 9);
    const check = (id: number, revision: string) => ({
      id: GoalCheckId.make(`00000000-0000-4000-8000-00000000010${id}`),
      version: 1,
      title: "On main",
      kind: "landing" as const,
      status: "passed" as const,
      revision,
      recordedBy: { kind: "user" as const },
      recordedAt: at(20 + id),
      withdrawn: false,
    });
    assert.deepEqual(
      shape({
        goal: { ...goal, checks: [check(1, "abc"), check(2, "def")] },
        runs: [build],
        results: [
          result(build, 7, {}),
          result(build, 8, { kind: "landing", summary: "Landed", revision: "abc" }),
        ],
      }),
      [["landing"], ["landing", "a 1"], ["implementation", "a 1"]],
    );
  });

  it("shows an answer once when a decision repeats it", () => {
    const question = {
      id: "Q1",
      prompt: "Which colour?",
      options: [{ id: "g", label: "Green", description: "" }],
      recommendedOptionIds: [],
      multiSelect: false,
      state: "answered",
      createdAt: at(1),
      closedAt: at(3),
      answer: { chosenOptionIds: ["g"], notes: "A dark one", submittedAt: at(3) },
      answeredBy: "user",
      replacedBy: null,
      sentInMessageId: MessageId.make("message"),
    } satisfies ThreadQuestion;
    const decision = (id: number, questionRef?: string) => ({
      id: GoalDecisionId.make(`00000000-0000-4000-8000-00000000020${id}`),
      version: 1,
      kind: "design" as const,
      choice: `Choice ${id}`,
      rationale: "Because",
      decidedBy: "user" as const,
      recordedBy: { kind: "user" as const },
      recordedAt: at(5),
      withdrawn: false,
      ...(questionRef ? { source: { ...ref("a"), questionRef } } : {}),
    });
    assert.deepEqual(
      phases({
        goal: { ...goal, decisions: [decision(1, "Q1"), decision(2)] },
        answers: [{ thread: ref("a"), question }],
      }).map(({ answer }) => answer?.text),
      ["Choice 2", "Green\nA dark one"],
    );
    // An unanswered question says nothing, so the decision that names it still shows.
    assert.deepEqual(
      phases({
        goal: { ...goal, decisions: [decision(1, "Q1")] },
        answers: [{ thread: ref("a"), question: { ...question, state: "open" } }],
      }).map(({ answer }) => answer?.text),
      ["Choice 1"],
    );
  });

  it("finds the pictures an agent showed in its last message and leaves them out of its words", () => {
    const [phase] = phases({
      runs: [
        run(
          "a",
          null,
          1,
          5,
          "Done.\n\n![After](/tmp/after.png)\n![Web](https://example.com/a.png)",
        ),
      ],
    });
    assert.deepEqual(phase!.contributors[0]!.files, [{ name: "After", path: "/tmp/after.png" }]);
    assert.equal(
      phase!.contributors[0]!.report?.text,
      "Done.\n\n\n![Web](https://example.com/a.png)",
    );
  });
});
