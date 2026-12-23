import { EnvironmentId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { arcOfSection, arcPlace, arcSection, sectionAddsGoal } from "./arcSection";

const environment = EnvironmentId.make("desk:1");
const arc = "00000000-0000-4000-8000-000000000001";
const goal = "00000000-0000-4000-8000-000000000002";

it("keeps the arc, its computer and the goal, and drops a request to add one", () => {
  const section = arcSection(environment, arc, { kind: "goal", id: goal }, true);
  expect(sectionAddsGoal(section)).toBe(true);
  const kept = arcOfSection(section)!;
  expect(sectionAddsGoal(kept)).toBe(false);
  expect(arcPlace(kept)).toEqual({
    environmentId: environment,
    groupId: arc,
    view: { kind: "goal", id: goal },
  });
});

it("reads links saved before goals had a place, and refuses ones that name nothing", () => {
  expect(arcPlace(arcOfSection(`initiative::${arc}:false`)!)).toEqual({
    environmentId: null,
    groupId: arc,
    view: { kind: "list" },
  });
  // An unreadable computer must not open an arc of the same id elsewhere.
  expect(arcPlace(`initiative:${encodeURIComponent(" ")}:${arc}:false`).groupId).toBeNull();
  expect(arcPlace("initiative::invalid:false").groupId).toBeNull();
  for (const nothing of [null, 7, "work-map:initiative", "initiative:desk:"])
    expect(arcOfSection(nothing)).toBeNull();
});
