import { assert, it } from "@effect/vitest";
import { GroupId } from "@weave/contracts";

import { renderPhaseReportContext } from "./phaseReportContext.ts";

const goals = [{ id: GroupId.make("00000000-0000-4000-8000-000000000001"), name: "Goal" }];
const findings = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    number: from + index,
    text: `Finding ${from + index} ${"says a lot ".repeat(25)}`,
  }));

it("asks a reviewer about earlier findings by number, and only then", () => {
  const options = { leads: false, unfixed: findings(1, 1) };
  const plain = renderPhaseReportContext(goals, options);
  const reviewer = renderPhaseReportContext(goals, {
    ...options,
    unchecked: findings(7, 1),
    subjects: ["Phone screens"],
  });
  assert.include(plain, 'Findings not fixed yet:\n1 "Finding 1');
  assert.notInclude(plain, "Said to be fixed");
  assert.notInclude(plain, "Evidence so far");
  assert.include(reviewer, 'Said to be fixed, not checked again:\n7 "Finding 7');
  assert.include(reviewer, 'Evidence so far: "Phone screens"');
});

it("names planned phases as not done, and is the same as ever without a plan", () => {
  const options = { leads: false, unfixed: [] };
  const plain = renderPhaseReportContext(goals, options);
  assert.equal(renderPhaseReportContext(goals, { ...options, planned: [] }), plain);
  assert.notInclude(plain, "lanned");
  // As many and as long as a plan may be. All of them count, so none may be cut.
  const planned = Array.from({ length: 8 }, (_, index) => ({
    name: `Review ${index} `.padEnd(40, "x"),
    kind: "review" as const,
    ...(index === 0 ? { by: "other_model" as const } : {}),
  }));
  const text = renderPhaseReportContext(goals, { ...options, planned });
  assert.include(
    text,
    `Planned, no result yet: "${planned[0]!.name}" (review, by another model), `,
  );
  for (const { name } of planned) assert.include(text, `"${name}"`);
  assert.isBelow(text.length - plain.length, 700);
});

it("stays short on a goal with many findings and says how many it left out", () => {
  const text = renderPhaseReportContext(goals, {
    leads: false,
    unfixed: findings(1, 300),
    unchecked: findings(301, 200),
    subjects: Array.from({ length: 50 }, (_, index) => `Screen ${index} `.repeat(6)),
  });
  assert.include(text, "and 292 more");
  assert.include(text, "and 192 more");
  assert.isBelow(text.length, 4_500);
});
