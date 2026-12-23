import { EnvironmentId, ThreadId, type GoalEvidenceReport, type GoalPhase } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  contributorName,
  contributorOutcome,
  evidenceNote,
  evidenceTimeline,
  fileLink,
  findingMark,
  findingsLabel,
  goalSummary,
  largerRead,
  phaseDetails,
  phaseDocuments,
  phaseFiles,
  phaseHeadline,
  phaseLabel,
  phaseTone,
  phaseVerdict,
  pushedOutPhases,
  workedLabel,
} from "./goalPhases.logic";

const at = "2026-01-01T08:00:00.000Z";
const ref = (thread: string) => ({
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make(thread),
});
const contributor = (
  thread: string,
  input: Partial<GoalPhase["contributors"][number]> = {},
): GoalPhase["contributors"][number] => ({
  thread: ref(thread),
  title: `Work of ${thread}`,
  subagent: true,
  glyphSeed: null,
  model: null,
  kind: "review",
  state: "finished",
  turns: 1,
  workedMs: 60_000,
  report: null,
  files: [],
  ...input,
});
const result = (thread: string, report: Partial<GoalEvidenceReport>) => ({
  sequence: 1,
  at,
  thread: ref(thread),
  completion: false,
  report: { kind: "review" as const, summary: "Not yet\nTwo gaps", ...report },
});
const phase = (input: Partial<GoalPhase> = {}): GoalPhase => ({
  id: "phase",
  kind: "review",
  startedAt: at,
  endedAt: at,
  contributors: [contributor("a")],
  results: [],
  findings: [],
  answer: null,
  ...input,
});
const findings = (...states: ("not_fixed" | "fixed" | "left_out")[]) =>
  states.map((state, index) => ({
    number: index + 1,
    text: `Finding ${index}`,
    state,
    settledBy: null,
  }));
/** A failed review that reported findings one to three. */
const failed = [
  result("a", {
    result: "failed",
    findings: [1, 2, 3].map((number) => ({ number, text: "Gap", state: "not_fixed" as const })),
  }),
];

describe("phaseTone and phaseVerdict", () => {
  it.each([
    ["a review without a result", phase(), "quiet", null],
    ["a finished build without a result", phase({ kind: "implementation" }), "good", null],
    ["work still going on", phase({ endedAt: null }), "running", null],
    [
      "findings not fixed yet",
      phase({ results: failed, findings: findings("not_fixed", "fixed") }),
      "bad",
      "1 to fix",
    ],
    [
      "a failed review with nothing left to fix",
      phase({ results: failed, findings: findings("fixed", "left_out") }),
      "good",
      "1 fixed",
    ],
    ["a failed review", phase({ results: [result("a", { result: "failed" })] }), "bad", "Failed"],
    ["a passed review", phase({ results: [result("a", { result: "passed" })] }), "good", "Passed"],
  ] as const)("reads %s", (_, input, tone, verdict) => {
    expect([phaseTone(input), phaseVerdict(input, false)]).toEqual([tone, verdict]);
  });
});

it("shows both outcomes of a joint check, and is green only when both hold", () => {
  const joint = (test: Partial<GoalEvidenceReport> | null) =>
    phase({
      contributors: [contributor("a"), contributor("b", { kind: "test" })],
      results: [
        result("a", { result: "passed" }),
        ...(test ? [result("b", { kind: "test", ...test })] : []),
      ],
    });
  const read = (input: GoalPhase) => [phaseTone(input), phaseVerdict(input, false)];
  expect(read(joint({ result: "failed" }))).toEqual(["bad", "Review passed · Test failed"]);
  expect(read(joint({ result: "passed" }))).toEqual(["good", "Review passed · Test passed"]);
  expect(read(joint({}))).toEqual(["quiet", "Review passed · Test"]);
  expect(read(joint(null))).toEqual(["quiet", "Review passed · Test not reported"]);
});

it("keeps one contributor's failure when another's later check passes", () => {
  const read = (results: GoalPhase["results"], found: GoalPhase["findings"] = []) => {
    const joint = phase({
      contributors: [contributor("a"), contributor("b"), contributor("c", { kind: "test" })],
      results,
      findings: found,
    });
    return [phaseTone(joint), phaseVerdict(joint, false)];
  };
  const refused = result("a", { result: "failed", summary: "Unsafe" });
  const others = [
    result("b", { result: "passed", summary: "Fine" }),
    result("c", { kind: "test", result: "passed" }),
  ];
  expect(read([refused, ...others])).toEqual(["bad", "Review failed · Test passed"]);
  expect(phaseHeadline(phase({ results: [refused, ...others] })).text).toBe("Unsafe");
  // What someone else found and fixed settles nothing for the one who only said no.
  expect(read([refused, ...others], findings("fixed"))).toEqual([
    "bad",
    "Review failed · Test passed",
  ]);
  expect(read([refused, ...others, result("a", { result: "passed" })])).toEqual([
    "good",
    "Review passed · Test passed",
  ]);
});

it("is green for a failed test only once it passes, not once its findings are fixed", () => {
  const failedTest = result("a", {
    kind: "test",
    result: "failed",
    findings: [{ number: 1, text: "Gap", state: "not_fixed" }],
  });
  const read = (state: "not_fixed" | "fixed", ...later: GoalPhase["results"]) => {
    const test = phase({
      kind: "test",
      contributors: [contributor("a", { kind: "test" })],
      results: [failedTest, ...later],
      findings: findings(state),
    });
    return [phaseTone(test), phaseVerdict(test, false)];
  };
  expect(read("not_fixed")).toEqual(["bad", "1 to fix"]);
  expect(read("fixed")).toEqual(["quiet", "1 fixed"]);
  expect(read("fixed", result("a", { kind: "test", result: "passed" }))).toEqual([
    "good",
    "1 fixed",
  ]);
});

it("counts what is new apart from what earlier reviews found, without what is zero", () => {
  const read = (
    states: ("not_fixed" | "fixed" | "left_out")[],
    fixed: number,
    notFixed: number,
    report: Partial<GoalEvidenceReport> = { result: "passed" },
    fixedSince = 0,
  ) =>
    phaseVerdict(
      phase({
        results: [result("a", report)],
        findings: findings(...states),
        fromEarlier: { findings: [], fixed, fixedSince, notFixed },
      }),
      false,
    );
  expect(read(["fixed", "not_fixed", "fixed"], 4, 0)).toBe("3 new · 1 not fixed · 4 earlier fixed");
  expect(read(["fixed"], 4, 0)).toBe("1 new · 4 earlier fixed");
  expect(read([], 4, 0)).toBe("Nothing new · 4 earlier fixed");
  expect(read([], 0, 2)).toBe("Nothing new · 2 not fixed");
  expect(read(["not_fixed"], 3, 1)).toBe("1 new · 2 not fixed · 3 earlier fixed");
  expect(read([], 0, 0)).toBe("Passed");
  expect(read([], 2, 0, { result: "passed" }, 1)).toBe(
    "Nothing new · 2 earlier fixed · 1 fixed since",
  );
  // A plain no is not hidden behind the fixes.
  expect(read([], 4, 0, { result: "failed" })).toBe("Failed");
});

it("settles a review that only found an old fix wanting once that is fixed", () => {
  const read = (state: "fixed" | "not_fixed") =>
    phaseTone(
      phase({
        results: [
          result("a", {
            result: "failed",
            fixes: [{ finding: 1, state: "not_fixed" }],
            rechecked: [1],
          }),
        ],
        fromEarlier: {
          findings: [{ number: 1, text: "Gap", state, settledBy: "build", later: true }],
          fixed: 0,
          fixedSince: 0,
          notFixed: 1,
        },
      }),
    );
  expect([read("not_fixed"), read("fixed")]).toEqual(["bad", "good"]);
});

it("marks a fix as fixed only once somebody other than its agent said so", () => {
  const fixed = { state: "fixed" as const, settledBy: "build" };
  expect(findingMark(fixed)).toBe("claimed");
  expect(findingMark({ ...fixed, checkedBy: "review" })).toBe("fixed");
  // The reviewer itself listed it as fixed.
  expect(findingMark({ state: "fixed", settledBy: null })).toBe("fixed");
});

it("says how each contributor's own part ended", () => {
  const read = (report: Partial<GoalEvidenceReport> | null, state?: "stopped" | "waiting") =>
    contributorOutcome(
      phase({
        results: report ? [result("a", report)] : [],
        findings: findings("not_fixed"),
      }),
      contributor("a", state ? { state } : {}),
    );
  const found = [{ number: 1, text: "Gap", state: "not_fixed" as const }];
  expect(read({ result: "failed", findings: found })).toEqual({
    text: "Found something",
    tone: "bad",
  });
  expect(read({ result: "failed" })?.text).toBe("Failed");
  expect(read({ result: "passed" })).toEqual({ text: "Passed", tone: "good" });
  expect(read({ kind: "landing", result: "passed" })?.text).toBe("Landed");
  expect(read({ kind: "landing" })).toBeNull();
  expect(read({})?.text).toBe("No verdict");
  expect(read(null, "stopped")?.text).toBe("Stopped");
  expect(read({ result: "passed" }, "waiting")?.text).toBe("Waits for you");
});

it("keeps every piece of evidence, and under Latest only what nothing newer overtook", () => {
  const clock = (hour: number) => `2026-01-01T0${hour}:00:00.000Z`;
  const piece = (hour: number, report: Partial<GoalEvidenceReport>, more = {}) => ({
    ...result("a", { kind: "implementation", ...report }),
    sequence: hour,
    at: clock(hour),
    ...more,
  });
  const read = evidenceTimeline({
    phases: [
      phase({
        results: [
          piece(6, { kind: "test", subject: "Ten orders", result: "passed" }),
          piece(5, { summary: "Built it" }),
          piece(4, { summary: "Unnamed" }, { beforeBuild: true }),
          piece(3, { subject: "Ten orders" }, { replaced: { at: clock(6), result: "passed" } }),
        ],
        corrected: [
          piece(7, { summary: "Typo" }, { replaced: { at: clock(8), corrected: "by_itself" } }),
        ],
        contributors: [contributor("a", { files: [{ name: "After", path: "/tmp/after.png" }] })],
        endedAt: clock(6),
      }),
    ],
  });
  const names = (items: typeof read.latest) => items.map(({ title }) => title);
  expect(names(read.latest)).toEqual([
    "Ten orders: passed",
    "A picture from its message",
    "Built it",
  ]);
  expect(names(read.earlier)).toEqual(["Typo", "Unnamed", "Ten orders"]);
  expect(read.earlier.map((item) => Object.values(evidenceNote(item)!).join("|"))).toEqual([
    `Corrected by its agent|${clock(8)}|`,
    "From before the latest build||",
    `Replaced|${clock(6)}| by a newer one, which passed`,
  ]);
  const other = piece(1, {}, { replaced: { at: clock(2), corrected: "by_another" } });
  const [taken] = evidenceTimeline({ phases: [phase({ corrected: [other] })] }).earlier;
  expect(evidenceNote(taken!)?.before).toBe("Corrected");
});

it("reads a result whose finding has no number", () => {
  const unnumbered = phase({
    results: [result("a", { result: "failed", findings: [{ text: "Gap", state: "not_fixed" }] })],
  });
  expect([phaseTone(unnumbered), phaseVerdict(unnumbered, false)]).toEqual(["bad", "Failed"]);
  expect(phaseDetails(unnumbered)).toHaveLength(1);
});

it("counts the phases that newer ones pushed out of a read, and stops at the server's limit", () => {
  const read = (ids: string[], earlier: number) => ({
    phases: ids.map((id) => phase({ id })),
    earlier,
    more: false,
  });
  expect(pushedOutPhases(read(["d", "c", "b"], 1), read(["c", "b", "a"], 0))).toBe(1);
  expect(pushedOutPhases(read(["c", "a"], 1), read(["c", "b", "a"], 0))).toBe(0);
  // A phase that is gone altogether was not pushed out.
  expect(pushedOutPhases(read(["c", "b"], 0), read(["c", "b", "a"], 0))).toBe(0);
  expect([20, 1_980, 2_000].map((limit) => largerRead(limit, 40))).toEqual([60, 2_000, null]);
});

it("does not call a delivery done until its turn says that it worked", () => {
  const install = (report: Partial<GoalEvidenceReport>, completion = false) =>
    phase({
      kind: "install",
      results: [{ ...result("a", { kind: "install", ...report }), completion }],
    });
  expect(phaseTone(install({}))).toBe("quiet");
  expect(phaseTone(install({ result: "passed" }))).toBe("good");
  expect(phaseTone(install({}, true))).toBe("good");
});

it("waits for the user only while nobody else still works on the phase", () => {
  const beside = (state: "running" | "waiting" | "finished") =>
    phase({
      endedAt: null,
      contributors: [contributor("a", { state: "waiting" }), contributor("b", { state })],
    });
  expect(phaseTone(beside("running"))).toBe("running");
  expect(phaseTone(beside("waiting"))).toBe("waiting");
  expect(phaseTone(beside("finished"))).toBe("waiting");
});

it("does not put an agent's report in the user's mouth", () => {
  const said = (reportedByAgent: boolean) =>
    phase({
      kind: "you",
      answer: { question: null, text: "Ship it", thread: null, messageId: null, reportedByAgent },
    });
  expect([phaseLabel(said(true)), phaseHeadline(said(true)).text, phaseTone(said(true))]).toEqual([
    "Agent",
    "Reported by an agent: Ship it",
    "quiet",
  ]);
  expect([phaseLabel(said(false)), phaseHeadline(said(false)).text]).toEqual(["You", "“Ship it”"]);
});

it("links a file whose path tries to leave the link", () => {
  expect(fileLink("/tmp/a>](https://evil.example) [b.md")).toBe(
    "[evil.example) \\[b.md](</tmp/a\\>](https://evil.example) [b.md>)",
  );
});

it("leads a joint review with the reviewer's words, whoever reported last", () => {
  const joint = phase({
    contributors: [contributor("a"), contributor("b", { kind: "test" })],
    results: [result("a", {}), result("b", { kind: "test", summary: "Tried it" })],
  });
  expect(phaseHeadline(joint)).toEqual({ text: "Not yet", claimed: true });
  expect(phaseHeadline({ ...joint, results: [] })).toEqual({
    text: "Work of a, and 1 more",
    claimed: false,
  });
});

it("says of a finished goal's findings only what is recorded", () => {
  const mixed = phase({ results: failed, findings: findings("not_fixed", "fixed", "left_out") });
  expect(findingsLabel(mixed.findings, false)).toBe("3 found · 1 not fixed yet");
  expect(findingsLabel(mixed.findings, true)).toBe("3 found · 1 not recorded as fixed");
  expect(phaseVerdict(mixed, true)).toBe("1 not recorded as fixed");
  expect(findingsLabel(findings("fixed"), false)).toBe("1 found · nothing left to fix");
});

it("does not repeat a phase's headline when it opens", () => {
  const joint = phase({
    results: [result("a", {}), result("b", { kind: "test", summary: "Tried it" })],
  });
  expect(phaseDetails(joint).map(({ text }) => text)).toEqual(["Two gaps", "Tried it"]);
});

it("collects each document once with the newest phase that named it, without the pictures", () => {
  const files = [
    { name: "guide.md", path: "/docs/guide.md" },
    { name: "Plan", artifactId: "plan" },
    { name: "a.png", path: "/tmp/a.png" },
  ];
  const newer = phase({ id: "newer", results: [result("a", { files: files.slice(0, 1) })] });
  const older = phase({ id: "older", results: [result("a", { files })] });
  expect(
    phaseDocuments([newer, older]).map(({ file, phase: from }) => [file.name, from.id]),
  ).toEqual([
    ["guide.md", "newer"],
    ["Plan", "older"],
  ]);
});

it("shows a reported picture once, by its kept copy, when the agent's message shows it too", () => {
  const kept = { name: "After", attachmentId: "kept", path: "/tmp/after.png" };
  expect(
    phaseFiles(
      phase({
        contributors: [contributor("a", { files: [{ name: "x", path: "/tmp/after.png" }] })],
        results: [result("a", { files: [kept] })],
      }),
    ),
  ).toEqual([{ ...kept, thread: ref("a") }]);
});

it("takes what comes next out of the notes", () => {
  expect(goalSummary("Two gaps left.\n\nNext: landing")).toEqual({
    summary: "Two gaps left.",
    next: "landing",
  });
  expect(goalSummary("The next: step is unclear")).toEqual({
    summary: "The next: step is unclear",
    next: null,
  });
});

it("calls a phase by the name its agent gave it, and by its kind without one", () => {
  const named = result("a", { name: "Skeptical review" });
  expect(phaseLabel(phase({ results: [named] }))).toBe("Skeptical review");
  expect(phaseLabel(phase({ results: [named, result("a", {})] }))).toBe("Skeptical review");
  expect(phaseLabel(phase())).toBe("Review");
});

it("says how long work took", () => {
  expect([10, 41, 120, 90, 605].map((minutes) => workedLabel(minutes * 60_000))).toEqual([
    "10 min",
    "41 min",
    "2 h",
    "1 h 30",
    "10 h",
  ]);
});

it("names a contributor by what it is", () => {
  expect(contributorName({ subagent: true, title: "Second review" })).toBe(
    "Subagent “Second review”",
  );
  expect(contributorName({ subagent: false, title: "Arc page" })).toBe("Thread “Arc page”");
});
