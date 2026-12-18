import {
  ModelSelection,
  ThreadId,
  type CommentId,
  type PullRequestReviewGuide,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  GUIDE_EDIT_ADDITIONS_MAX,
  GUIDE_REVISIONS_MAX,
  GUIDE_STOP_NOTES_MAX,
  reviseReviewGuide,
} from "./pullRequestReviewGuideRevise.ts";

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

  it("bounds what one edit adds, what a stop holds and how many revisions it keeps", () => {
    const note = (index: number) => ({
      path: "a.ts",
      line: index + 1,
      title: `Note ${index}`,
      body: "",
    });
    let revised = guide;
    for (let round = 0; round < GUIDE_REVISIONS_MAX + 3; round++) {
      const next = reviseReviewGuide(
        revised,
        [{ stop: 0, notes: Array.from({ length: 8 }, (_, index) => note(round * 8 + index)) }],
        { ...revision, revisedAt: `2026-12-16T01:${String(round).padStart(2, "0")}:00.000Z` },
      );
      if ("missingStops" in next) throw new Error("unexpected missing stop");
      if (round === 0) expect(next.stops[0]!.notes).toHaveLength(GUIDE_EDIT_ADDITIONS_MAX);
      revised = next;
    }
    expect(revised.stops[0]!.notes).toHaveLength(GUIDE_STOP_NOTES_MAX);
    // The newest additions stay.
    expect(revised.stops[0]!.notes.at(-1)!.title).toBe(`Note ${(GUIDE_REVISIONS_MAX + 2) * 8 + 4}`);
    expect(revised.revisions).toHaveLength(GUIDE_REVISIONS_MAX);
    expect(revised.revisions!.at(-1)!.revisedAt).toBe(
      `2026-12-16T01:${String(GUIDE_REVISIONS_MAX + 2).padStart(2, "0")}:00.000Z`,
    );
  });

  it("caps additions across every edit that names the same stop", () => {
    const five = (prefix: string) => Array.from({ length: 5 }, (_, index) => `${prefix} ${index}?`);
    const note = (index: number) => ({
      path: "a.ts",
      line: index + 1,
      title: `Note ${index}`,
      body: "",
    });
    const revised = reviseReviewGuide(
      guide,
      [
        { stop: 0, notes: [0, 1, 2, 3, 4].map(note), questions: five("First") },
        { stop: 0, notes: [5, 6, 7, 8, 9].map(note), questions: five("Second") },
      ],
      revision,
    );
    if ("missingStops" in revised) throw new Error("unexpected missing stop");
    expect(revised.stops[0]!.notes).toHaveLength(GUIDE_EDIT_ADDITIONS_MAX);
    expect(revised.stops[0]!.questions).toHaveLength(
      guide.stops[0]!.questions.length + GUIDE_EDIT_ADDITIONS_MAX,
    );
  });
});
