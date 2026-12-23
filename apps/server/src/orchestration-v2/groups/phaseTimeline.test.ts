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
  latestBuildAt,
  recordedStages,
  openFindings,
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
  { id, thread }: Pick<PhaseRun, "id" | "thread">,
  minute: number,
  report: Partial<GoalEvidenceReport>,
): PhaseResult => ({
  sequence: ++sequence,
  at: at(minute),
  runId: id,
  thread,
  completion: false,
  report: { kind: "implementation", summary: "Built it", ...report },
});
const phases = (input: Partial<Parameters<typeof goalPhases>[0]>) =>
  goalPhases({ goal, runs: [], results: [], answers: [], ...input });
const shape = (input: Partial<Parameters<typeof goalPhases>[0]>) =>
  phases(input).map(({ kind, contributors }) => [
    kind,
    ...contributors.map(({ thread, turns }) => `${thread.threadId} ${turns}`),
  ]);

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
    assert.deepEqual(after.results, before.results);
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
      ["Old", { at: at(8), corrected: false }],
      ["Wide", undefined],
      ["Unnamed", undefined],
    ]);
    assert.deepEqual(shown(test!.results), [
      ["New", undefined],
      ["No typo", undefined],
    ]);
    assert.deepEqual(shown(test!.corrected), [
      ["Typo", { at: at(9), corrected: true, result: "passed" }],
    ]);
    assert.equal(latestBuildAt(results), at(4));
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
