import type { GoalCheckTestReport } from "@weave/contracts";

export function compareTestRevision(tested: string | undefined, current: string | undefined) {
  const commit = /^[a-f0-9]{7,64}$/i;
  if (!tested || !current || !commit.test(tested) || !commit.test(current)) return "unknown";
  const a = tested.toLowerCase();
  const b = current.toLowerCase();
  if (a === b) return "same";
  if (a.startsWith(b) || b.startsWith(a)) return "unknown";
  return "different";
}

export function testReportForVersion(version: number, report: GoalCheckTestReport | undefined) {
  return report?.attachmentVersion === version ? report : undefined;
}
