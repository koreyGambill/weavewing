import { expect, it } from "vite-plus/test";
import { threadRowStatusPresentation } from "./thread-row-status";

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
