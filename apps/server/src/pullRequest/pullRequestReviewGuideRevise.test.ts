import {
  ModelSelection,
  ThreadId,
  type CommentId,
  type PullRequestReviewGuide,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { reviseReviewGuide } from "./pullRequestReviewGuideRevise.ts";

const guide: PullRequestReviewGuide = {
  headSha: "abc1234",
  generatedAt: "2026-12-16T00:00:00.000Z",
  modelSelection: Schema.decodeSync(ModelSelection)({ instanceId: "codex", model: "gpt-5" }),
  stops: [
    {
      title: "Single-flight refresh",
      summary: "Callers share one refresh.",
      attention: null,
      excerpts: [],
      files: [],
      notes: [],
      questions: ["Does a failure clear the promise?"],
    },
  ],
};
const revision = {
  revisedAt: "2026-12-16T01:00:00.000Z",
  threadId: ThreadId.make("thread-1"),
  comments: ["C1", "C2"] as Array<CommentId>,
};

describe("reviseReviewGuide", () => {
  it("replaces a summary, adds notes and new questions, and records the revision", () => {
    const revised = reviseReviewGuide(
      guide,
      [
        {
          stop: 0,
          summary: "Callers share one refresh; a failure clears it so the next caller retries.",
          notes: [
            {
              path: "src/refresh.ts",
              line: 36,
              title: "No timeout",
              body: "A hung fetch stalls every caller.",
            },
          ],
          questions: ["Does a failure clear the promise?", "Should the fetch time out?"],
        },
      ],
      revision,
    );
    expect(revised).toMatchObject({
      stops: [
        {
          summary: "Callers share one refresh; a failure clears it so the next caller retries.",
          notes: [{ title: "No timeout" }],
          questions: ["Does a failure clear the promise?", "Should the fetch time out?"],
        },
      ],
      revisions: [revision],
    });
  });

  it("applies nothing when an edit names a stop the guide lacks", () => {
    expect(reviseReviewGuide(guide, [{ stop: 0, summary: "x" }, { stop: 3 }], revision)).toEqual({
      missingStops: [3],
    });
  });
});
