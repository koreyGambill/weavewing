import { expect, it } from "vite-plus/test";
import { threadRowStatusPresentation } from "./thread-row-status";

it.each([
  ["blocked", "Blocked", "blocked"],
  ["paused", "Paused", "paused"],
  ["active", "New reply", "new reply"],
] as const)("reads a finished turn on a goal recorded %s as %s", (recorded, label, status) => {
  expect(
    threadRowStatusPresentation("ready", false, true, null, [{ status: recorded }]),
  ).toMatchObject({ label, status, accessibilityLabel: label });
});

it("marks a failed thread as an error, though it still needs the user", () => {
  expect(threadRowStatusPresentation("failed", false, false)).toMatchObject({
    status: "needs you",
    mark: "broken",
    accessibilityLabel: "Failed",
  });
  expect(threadRowStatusPresentation("input", false, false)?.mark).toBeUndefined();
});

it("says that the state is unknown once a computer at work goes out of reach", () => {
  expect(threadRowStatusPresentation("ready", false, false, null, [], "unknown")).toMatchObject({
    status: "open",
    accessibilityLabel: "State unknown",
  });
});

it("labels a working goal and announces a blocked thread as waiting", () => {
  expect(threadRowStatusPresentation("working", true, false)).toMatchObject({
    label: "Goal",
    accessibilityLabel: "Goal",
  });
  expect(threadRowStatusPresentation("waiting", true, false)).toMatchObject({
    label: null,
    accessibilityLabel: "Waiting",
  });
  expect(
    threadRowStatusPresentation("waiting", false, false, "Waiting on subagent \u201CReview\u201D"),
  ).toMatchObject({ label: null, accessibilityLabel: "Waiting on subagent \u201CReview\u201D" });
});
