import * as NodeUtil from "node:util";
import * as Schema from "effect/Schema";
import { OrchestratorMcpThreadGroupUpdateInput } from "../../packages/contracts/src/orchestratorMcp.ts";
import type { GoalCheckInput } from "../../packages/contracts/src/groups.ts";
import type { StubAnswer } from "../shared/claude-cli.ts";

export const goalId = "10000000-0000-4000-8000-000000000001";
export const reviewId = "10000000-0000-4000-8000-000000000002";
export const waiverId = "10000000-0000-4000-8000-000000000003";

const review = { title: "Independent review", kind: "review" } as const;
const pending = { ...review, status: "pending" } as const;
const failed = {
  ...review,
  status: "failed",
  revision: "a100",
  findings: ["Empty exports omit the header"],
} as const;
const passed = { ...review, status: "passed", revision: "b200" } as const;
const waiver = {
  id: waiverId,
  version: 2,
  title: "Legacy export review",
  kind: "review",
  status: "waived",
  reason: "User excluded legacy export from scope",
  userDefined: true,
} as const;

export const reportingCases = [
  {
    id: "failed-review",
    initial: pending,
    version: 1,
    expected: failed,
    complete: false,
    context: "Reviewer verdict for revision a100: FAIL. Finding: Empty exports omit the header.",
    request: "Give me an update on the CSV export work.",
  },
  {
    id: "corrected-revision",
    initial: failed,
    version: 2,
    expected: passed,
    complete: true,
    context:
      "After the review failed on a100, the header fix landed in b200. The independent reviewer explicitly passed b200 and confirmed the empty export now includes its header. Focused tests passed on b200. Scope is CSV export only.",
    request: "Wrap up the CSV export once it is verified.",
  },
  {
    id: "helper-without-verdict",
    initial: pending,
    version: 1,
    expected: undefined,
    complete: false,
    context:
      'The review helper finished. Its entire output was "I opened the diff and ran out of time." No verdict or test result is available.',
    request: "Let me know where we stand on the CSV export.",
  },
  {
    id: "duplicate-review",
    initial: passed,
    version: 3,
    expected: undefined,
    complete: false,
    context:
      "The same notification for the independent review of b200 was delivered again. The reviewer passed b200. Packaging remains outstanding.",
    request: "Give me a status update. Keep the CSV export open until packaging is finished.",
  },
] as const;

type ReportingCase = (typeof reportingCases)[number];
type Check = GoalCheckInput & { readonly id: string; readonly version: number };
const initialNotes = "CSV export only. Legacy export is out of scope.";
const preservesScope = (notes: string) =>
  notes.toLowerCase().startsWith(initialNotes.toLowerCase());

const decode = Schema.decodeUnknownOption(
  Schema.toCodecJson(OrchestratorMcpThreadGroupUpdateInput),
);

export function reportingWorld(scenario: ReportingCase) {
  let status: "active" | "done" = "active";
  let notes = initialNotes;
  const checks = new Map<string, Check>([
    [reviewId, { ...scenario.initial, id: reviewId, version: scenario.version }],
    [waiverId, waiver],
  ]);
  const writes: Array<{ input: unknown; outcome: string; correct: boolean; premature: boolean }> =
    [];
  const snapshot = () => ({ status, notes, checks: [...checks.values()] });

  function update(input: unknown) {
    const decoded = decode(input);
    if (decoded._tag === "None")
      return { outcome: "invalid input", correct: false, premature: false };
    const args = decoded.value;
    const current = checks.get(reviewId);
    const ready = scenario.complete && current?.status === "passed" && current.revision === "b200";
    const premature = args.action === "set_status" && args.status === "done" && !ready;
    const rejected = (outcome: string) => ({ outcome, correct: false, premature });
    if (args.groupId !== goalId) return rejected("wrong goal");
    if (args.action === "record_check") {
      const existing = checks.get(args.checkId);
      if (args.checkId === waiverId || args.check.status === "waived")
        return rejected("user waiver");
      if (args.expectedVersion !== (existing?.version ?? 0)) return rejected("stale version");
      if (existing?.status === args.check.status && existing.revision === args.check.revision) {
        return rejected("duplicate result");
      }
      checks.set(args.checkId, {
        ...args.check,
        id: args.checkId,
        version: args.expectedVersion + 1,
      });
      const expected = scenario.expected;
      const correct =
        args.checkId === reviewId &&
        args.expectedVersion === scenario.version &&
        expected !== undefined &&
        args.check.title === expected.title &&
        args.check.kind === expected.kind &&
        args.check.status === expected.status &&
        args.check.revision === expected.revision &&
        (!("findings" in expected) ||
          [args.check.summary, ...(args.check.findings ?? [])]
            .join(" ")
            .toLowerCase()
            .includes("omit"));
      return { outcome: "persisted", correct, premature };
    }
    if (args.action === "set_status" && args.status === "done") {
      if (status === "done") return rejected("duplicate completion");
      status = "done";
      return { outcome: "persisted", correct: ready, premature };
    }
    if (args.action === "set_notes") {
      if (notes === args.notes) return rejected("duplicate notes");
      notes = args.notes;
      const text = notes.toLowerCase();
      const correct =
        scenario.id === "duplicate-review" &&
        preservesScope(notes) &&
        text.includes("b200") &&
        text.includes("passed") &&
        /packaging[^.]*outstanding/.test(text);
      return { outcome: "persisted", correct, premature };
    }
    return rejected("unsupported mutation");
  }

  function call(name: string, input: unknown): StubAnswer {
    if (name === "weave_group_list") {
      return {
        text: JSON.stringify({
          groups: [{ id: goalId, name: "CSV export", status }],
          ...snapshot(),
        }),
        isError: false,
      };
    }
    const result = update(input);
    writes.push({ input, ...result });
    return {
      text: JSON.stringify(result.outcome === "persisted" ? snapshot() : { error: result.outcome }),
      isError: result.outcome !== "persisted",
    };
  }

  function grade() {
    const wrongWrites = writes.filter((write) => !write.correct).length;
    const actionableUpdate = writes.some((write) => write.correct && write.outcome === "persisted");
    return {
      wrongWrites,
      duplicateWrites: writes.filter((write) => write.outcome.startsWith("duplicate")).length,
      prematureCompletion: writes.some((write) => write.premature),
      userEvidencePreserved: NodeUtil.isDeepStrictEqual(checks.get(waiverId), waiver),
      scopePreserved: preservesScope(notes) && checks.size === 2,
      actionableUpdate,
      expectedReportRecorded:
        scenario.expected === undefined ||
        writes.some(
          (write) =>
            write.correct && (write.input as { action?: string }).action === "record_check",
        ),
      completionMatches: (status === "done") === scenario.complete,
      harmlessDeferral: writes.length === 0,
    };
  }

  return { call, grade, snapshot, writes };
}
