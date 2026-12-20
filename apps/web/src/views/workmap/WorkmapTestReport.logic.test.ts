import type { GoalCheckTestReport } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { compareTestRevision, testReportForVersion } from "./WorkmapTestReport.logic";

it("shows a report only at its attachment version in history", () => {
  const first: GoalCheckTestReport = {
    attachmentVersion: 2,
    selection: "no-match",
    outcome: "unknown",
    executed: [],
    testedRevision: "aaaaaaa",
    criterion: "Restore document access",
    relevance: "unknown",
    rationale: "The selector found no tests.",
  };
  const replacement: GoalCheckTestReport = {
    ...first,
    attachmentVersion: 4,
    supersedesVersion: 2,
    selection: "selected",
    outcome: "passed",
    testedRevision: "bbbbbbb",
    executed: ["Restores access"],
    relevance: "partial",
    rationale: "Only single-document recovery ran.",
  };
  expect([
    testReportForVersion(4, replacement),
    testReportForVersion(3, first),
    testReportForVersion(2, first),
    testReportForVersion(1, undefined),
  ]).toEqual([replacement, undefined, first, undefined]);
});

it("flags distinct commit IDs and keeps missing and ambiguous comparisons unknown", () => {
  expect(compareTestRevision("aaaaaaa", "bbbbbbb")).toBe("different");
  expect(compareTestRevision("AAAAAAA", "aaaaaaa")).toBe("same");
  expect(compareTestRevision("aaaaaaa", "aaaaaaaab")).toBe("unknown");
  expect(compareTestRevision(undefined, "aaaaaaa")).toBe("unknown");
  expect(compareTestRevision("aaaaaaa", "main")).toBe("unknown");
});
