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

it("keeps what held a thread up on a computer out of reach, and never says that it asks", () => {
  const away = { live: false, goalsKnown: true };
  const read = (...args: Parameters<typeof threadRowStatusPresentation>) =>
    threadRowStatusPresentation(...args);
  expect(read("ready", false, true, null, [{ status: "paused" }], undefined, away)).toMatchObject({
    status: "paused",
    lastKnown: true,
    accessibilityLabel: "Paused (last known, its computer is offline)",
  });
  expect(read("approval", false, false, null, [], undefined, away)).toMatchObject({
    status: "open",
    label: "State unknown",
  });
  // Nothing says what the thread works on, so its ended turn is not called news.
  const started = { live: false, goalsKnown: false };
  expect(read("ready", false, true, null, [], undefined, started)).toMatchObject({
    status: "open",
  });
});
