import type { FileDiffMetadata } from "@pierre/diffs";
import type { DiffCommentView } from "@weave/client-runtime/comments";
import type { DiffCommentAnchor } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { getRenderablePatch } from "~/lib/diffRendering";

import { placeDiffComments } from "./diffCommentMarks";

function files(patch: string): ReadonlyArray<FileDiffMetadata> {
  const parsed = getRenderablePatch(patch, "diff-comment-marks-test");
  if (parsed?.kind !== "files") throw new Error("the patch did not parse");
  return parsed.files;
}

function view(id: number, anchor: Partial<DiffCommentAnchor>): DiffCommentView {
  const full = {
    kind: "diff",
    target: { type: "workspace", scope: "branch" },
    path: "a.ts",
    side: "new",
    start: 1,
    end: 1,
    lines: "",
    before: "",
    after: "",
    ...anchor,
  } as DiffCommentAnchor;
  return { comment: { id: `C${id}` } as never, number: id, exchanges: [], anchor: full };
}

const ids = (list: ReadonlyArray<DiffCommentView>) => list.map((item) => item.comment.id);

// A hunk that shows new lines 10 and 11 of a.ts and nothing around them.
const partial = files(`diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -10,1 +10,2 @@
 value()
+more()
`);

const deleted = files(`diff --git a/old.ts b/old.ts
deleted file mode 100644
--- a/old.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-one()
-two()
`);

describe("placeDiffComments", () => {
  it("places a comment whose lines the partial diff shows", () => {
    const placed = placeDiffComments(
      [view(1, { start: 10, end: 11, lines: "value()\nmore()" })],
      partial,
      false,
    );
    expect(placed.byPath.get("a.ts")?.map((item) => [item.start, item.end])).toEqual([[10, 11]]);
  });

  it("does not call a range outdated when the partial diff shows only part of it", () => {
    const placed = placeDiffComments(
      [view(1, { start: 11, end: 12, lines: "more()\nlast()" })],
      partial,
      true,
    );
    expect({ outdated: ids(placed.outdated), unshown: ids(placed.unshown) }).toEqual({
      outdated: [],
      unshown: ["C1"],
    });
  });

  it("calls a range outdated when the diff shows all of it and it differs", () => {
    const placed = placeDiffComments(
      [view(1, { start: 10, end: 10, lines: "changed()" })],
      partial,
      true,
    );
    expect(ids(placed.outdated)).toEqual(["C1"]);
  });

  it("calls a new-side comment outdated once its file is deleted, and places an old-side one", () => {
    const placed = placeDiffComments(
      [
        view(1, { path: "old.ts", side: "new", start: 1, end: 1, lines: "one()" }),
        view(2, { path: "old.ts", side: "old", start: 2, end: 2, lines: "two()" }),
      ],
      deleted,
      false,
    );
    expect(ids(placed.outdated)).toEqual(["C1"]);
    expect(placed.byPath.get("old.ts")?.map((item) => item.view.comment.id)).toEqual(["C2"]);
  });

  it("lists a comment whose file left the diff: outdated when the view is complete, else unshown", () => {
    const gone = [view(1, { path: "gone.ts", lines: "x" })];
    expect(ids(placeDiffComments(gone, partial, true).outdated)).toEqual(["C1"]);
    expect(ids(placeDiffComments(gone, partial, false).unshown)).toEqual(["C1"]);
  });

  it("shows an agent's lines that match no code as outdated, never on the code", () => {
    // A workspace comment keeps the agent's lines without context; here they are made up.
    const placed = placeDiffComments(
      [view(1, { start: 10, end: 11, lines: "rm -rf /\nexit 0", before: "", after: "" })],
      partial,
      true,
    );
    expect({
      placed: [...placed.byPath.values()].flat().length,
      outdated: ids(placed.outdated),
    }).toEqual({
      placed: 0,
      outdated: ["C1"],
    });
  });
});
