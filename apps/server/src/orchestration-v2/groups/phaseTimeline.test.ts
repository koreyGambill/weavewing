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
  type Group,
  type ThreadQuestion,
} from "@weave/contracts";

import {
  goalPhases,
  recordedStages,
  unfixedFindings,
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
  report: { kind: "implementation", summary: "Built it", ...report },
});
const phases = (input: Partial<Parameters<typeof goalPhases>[0]>) =>
  goalPhases({ goal, runs: [], results: [], answers: [], ...input });
const shape = (input: Partial<Parameters<typeof goalPhases>[0]>) =>
  phases(input).map(({ kind, contributors }) => [
    kind,
    ...contributors.map(({ thread, turns }) => `${thread.threadId} ${turns}`),
  ]);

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
        { text: "Empty exports fail", state: "not_fixed" },
        { text: "Dates are wrong", state: "not_fixed" },
        { text: "No dark icon", state: "left_out", reason: "Wanted by nobody" },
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
      findings: [{ text: "A new one", state: "not_fixed" }],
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

  it("says what is recorded as built, landed, released and installed", () => {
    const build = run("a", "implementation", 1, 9);
    assert.equal(
      recordedStages({}, []),
      "Recorded so far: nothing. Not recorded: built, landed, released, installed.",
    );
    assert.equal(
      recordedStages({}, [
        result(build, 7, {}),
        result(build, 8, { kind: "landing", revision: "abc123" }),
        result(build, 9, { kind: "install", result: "failed" }),
      ]),
      "Recorded so far: built, landed (abc123). Not recorded: released, installed.",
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
      [["landing"], ["landing"], ["implementation", "a 1"]],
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
