import { describe, expect, it } from "vite-plus/test";

import { confirmWithCurrentCounts, type ServerDataCounts, unsentDataText } from "./unsentData.ts";

const counts = (threads: number, drafts: number, queued = 0, reviews = 0): ServerDataCounts => ({
  threads,
  unsent: { drafts, queued, reviews },
});

describe("unsentDataText", () => {
  it.each([
    [counts(0, 0).unsent, null],
    [counts(0, 1).unsent, "1 unsent draft"],
    [counts(0, 2, 1).unsent, "2 unsent drafts and 1 queued message"],
    [counts(0, 1, 2, 1).unsent, "1 unsent draft, 2 queued messages and 1 unsent review"],
    [null, "any unsent drafts, queued messages and reviews"],
  ])("%j is %s", (unsent, text) => expect(unsentDataText(unsent)).toBe(text));
});

describe("confirmWithCurrentCounts", () => {
  async function run(reads: ReadonlyArray<ServerDataCounts>, answers: ReadonlyArray<true | null>) {
    const asked: Array<readonly [ServerDataCounts, boolean]> = [];
    let read = 0;
    const answer = await confirmWithCurrentCounts(
      async () => reads[read++]!,
      async (shown, grew) => {
        asked.push([shown, grew]);
        return answers[asked.length - 1] ?? null;
      },
    );
    return { asked, answer };
  }

  it("asks once when nothing was added", async () => {
    expect(await run([counts(3, 2), counts(3, 1)], [true])).toEqual({
      asked: [[counts(3, 2), false]],
      answer: true,
    });
  });

  it.each([
    counts(4, 1),
    counts(3, 2),
    counts(3, 1, 1),
    counts(3, 1, 0, 1),
    { threads: 3, unsent: null },
  ])("shows the new counts before anything goes: %j", async (grown) => {
    expect(await run([counts(3, 1), grown, grown], [true, null])).toEqual({
      asked: [
        [counts(3, 1), false],
        [grown, true],
      ],
      answer: null,
    });
  });
});
