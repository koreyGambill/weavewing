import { EnvironmentId, GoalReviewId, ThreadId, type GoalReview } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { reviewFiles } from "./goalReviews";

const thread = (id: string) => ({
  environmentId: EnvironmentId.make("environment:test"),
  threadId: ThreadId.make(id),
});

it("opens a result's document under the thread that owns it, not the one that offers it", () => {
  const review: GoalReview = {
    id: GoalReviewId.make("00000000-0000-4000-8000-000000000001"),
    offeredAt: "2026-01-01T08:00:00.000Z",
    offeredBy: { thread: thread("offers"), title: "Offers", glyphSeed: null, subagent: false },
    offer: {
      question: "Is the plan clear?",
      files: [
        { name: "Own plan", artifactId: "plan" },
        { name: "Their plan", artifactId: "plan", thread: thread("owns") },
      ],
      results: [],
      proven: [],
      unproven: [],
    },
    state: "open",
    closedAt: null,
    answer: null,
  };
  expect(reviewFiles(review).map((file) => file.thread.threadId)).toEqual(["offers", "owns"]);
});
