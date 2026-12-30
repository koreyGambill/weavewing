import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  handoffCarryCounts,
  subagentResumedSince,
  subagentStatusVisual,
} from "./V2LifecycleRow.logic";

const failedAt = "2026-10-09T12:21:00.000Z";
const beforeFailure = DateTime.makeUnsafe("2026-10-09T12:05:00.000Z");
const afterFailure = DateTime.makeUnsafe("2026-10-09T12:48:00.000Z");

describe("subagentResumedSince", () => {
  it("is true while it runs even when the notification was delivered after the resume", () => {
    expect(
      subagentResumedSince(
        { status: "running", startedAt: afterFailure },
        "2026-10-09T12:50:00.000Z",
      ),
    ).toBe(true);
  });

  // regression: #18099 a resumed subagent's old failure notification row showed failed instead of resumed
  it("is true once a run started after the notification has settled", () => {
    expect(subagentResumedSince({ status: "completed", startedAt: afterFailure }, failedAt)).toBe(
      true,
    );
  });

  it("is false for the run the notification reported on", () => {
    expect(subagentResumedSince({ status: "failed", startedAt: beforeFailure }, failedAt)).toBe(
      false,
    );
  });
});

describe("subagentStatusVisual", () => {
  it.each(["running", "waiting", "pending"] as const)(
    "shows pending input over the %s lifecycle",
    (status) => {
      expect(
        subagentStatusVisual(status, { hasPendingUserInput: true, hasPendingApprovals: false })
          .label,
      ).toBe("Input requested");
      expect(
        subagentStatusVisual(status, { hasPendingUserInput: false, hasPendingApprovals: true })
          .label,
      ).toBe("Approval requested");
    },
  );
  it("preserves settled outcomes and clears the question once answered", () => {
    expect(
      subagentStatusVisual("completed", { hasPendingUserInput: true, hasPendingApprovals: false })
        .label,
    ).toBe("Completed");
    expect(
      subagentStatusVisual("running", { hasPendingUserInput: false, hasPendingApprovals: false })
        .label,
    ).toBe("Running");
  });
});

describe("handoffCarryCounts", () => {
  it("counts a single item in the singular", () => {
    expect(
      handoffCarryCounts({ mode: "summary", coveredItems: 1, estimatedTokens: 1_200 })[0],
    ).toBe("1 item in the conversation");
  });

  it("omits handed-off/left-out split for a delivered summary and includes it on fallback", () => {
    expect(
      handoffCarryCounts({ mode: "summary", coveredItems: 214, estimatedTokens: 1_200 }),
    ).toEqual(["214 items in the conversation", "About 1,200 tokens handed off"]);
    expect(
      handoffCarryCounts({
        mode: "summary",
        coveredItems: 214,
        omittedItems: 40,
        omittedToolItems: 39,
        estimatedTokens: 120_000,
        fellBack: true,
      }),
    ).toEqual([
      "214 items in the conversation",
      "174 handed off, 40 left out",
      "39 of those left out are tool results",
      "About 120,000 tokens handed off",
    ]);
  });
});
