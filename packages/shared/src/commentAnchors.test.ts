import { describe, expect, it } from "vite-plus/test";

import { diffCommentText, fileSideLines, isDiffCommentFile, resolveDiffCommentAnchor } from "./commentAnchors.ts";

const revision1 = [
  "export class SessionClient {",
  "  private accessToken: Token | null = null;",
  "",
  "  refreshSession(): Promise<Token> {",
  "    this.inFlight ??= this.fetchToken(this.refreshToken)",
  "      .finally(() => { this.inFlight = null; });",
  "    return this.inFlight;",
  "  }",
  "",
  "  private async fetchToken(refresh: string) {",
].join("\n");

const anchorOn = (contents: string, start: number, end: number) => {
  const text = diffCommentText(fileSideLines(contents), start, end);
  if (text === null) throw new Error("lines not shown");
  return { start, end, ...text };
};

describe("diffCommentText", () => {
  it("keeps the selected lines and three lines of context on each side", () => {
    expect(anchorOn(revision1, 5, 6)).toEqual({
      start: 5,
      end: 6,
      lines:
        "    this.inFlight ??= this.fetchToken(this.refreshToken)\n      .finally(() => { this.inFlight = null; });",
      before: "  private accessToken: Token | null = null;\n\n  refreshSession(): Promise<Token> {",
      after: "    return this.inFlight;\n  }\n",
    });
  });

  it("stops context at a gap the diff does not show", () => {
    const shown = fileSideLines(revision1).filter((line) => line.number !== 3);
    expect(diffCommentText(shown, 5, 5)?.before).toBe("  refreshSession(): Promise<Token> {");
  });

  it("refuses a selection with a line the diff does not show", () => {
    const shown = fileSideLines(revision1).filter((line) => line.number !== 6);
    expect(diffCommentText(shown, 5, 7)).toBeNull();
  });
});

describe("resolveDiffCommentAnchor", () => {
  const anchor = anchorOn(revision1, 5, 6);

  it("keeps the lines when the same text sits there", () => {
    expect(resolveDiffCommentAnchor(anchor, fileSideLines(revision1))).toEqual({
      status: "placed",
      start: 5,
      end: 6,
    });
  });

  it("follows the lines when a newer revision moves them down", () => {
    const revision2 = revision1.replace(
      "  private accessToken: Token | null = null;\n",
      "  private accessToken: Token | null = null;\n  private inFlight: Promise<Token> | null = null;\n  private retries = 0;\n",
    );
    expect(resolveDiffCommentAnchor(anchor, fileSideLines(revision2))).toEqual({
      status: "placed",
      start: 7,
      end: 8,
    });
  });

  it("picks the copy nearest the old position, then the one whose context matches", () => {
    const block = ["    this.inFlight ??= this.fetchToken(this.refreshToken)", "      .finally(() => { this.inFlight = null; });"];
    const lines = [
      ...["a", "b", "c"].map((text, index) => ({ number: index + 1, text })),
      { number: 4, text: block[0]! },
      { number: 5, text: block[1]! },
      { number: 6, text: "x" },
      { number: 7, text: block[0]! },
      { number: 8, text: block[1]! },
      { number: 20, text: block[0]! },
      { number: 21, text: block[1]! },
    ];
    expect(resolveDiffCommentAnchor({ ...anchor, start: 6, end: 7 }, lines)).toMatchObject({ start: 7 });
    // 4 and 8 are equally near 6; 8 has no matching context either, so the earlier wins the tie only by context.
    const tied = [
      { number: 2, text: "  refreshSession(): Promise<Token> {" },
      { number: 3, text: block[0]! },
      { number: 4, text: block[1]! },
      { number: 9, text: block[0]! },
      { number: 10, text: block[1]! },
    ];
    expect(resolveDiffCommentAnchor({ ...anchor, start: 6, end: 7 }, tied)).toMatchObject({ start: 3 });
  });

  it("ignores trailing whitespace changes", () => {
    const revision2 = revision1.replace(
      "      .finally(() => { this.inFlight = null; });",
      "      .finally(() => { this.inFlight = null; });   ",
    );
    expect(resolveDiffCommentAnchor(anchor, fileSideLines(revision2))).toMatchObject({ start: 5 });
  });

  it("marks the comment outdated when its lines changed", () => {
    const revision2 = revision1.replace("this.fetchToken(this.refreshToken)", "this.fetchToken(refresh)");
    expect(resolveDiffCommentAnchor(anchor, fileSideLines(revision2))).toEqual({ status: "outdated" });
  });

  it("marks the comment outdated when the side shows none of its lines", () => {
    expect(resolveDiffCommentAnchor(anchor, [])).toEqual({ status: "outdated" });
  });
});

describe("isDiffCommentFile", () => {
  it("follows a rename through the file's previous path", () => {
    expect(isDiffCommentFile({ path: "src/a.ts" }, { path: "src/b.ts", previousPath: "src/a.ts" })).toBe(true);
    expect(isDiffCommentFile({ path: "src/a.ts" }, { path: "src/b.ts", previousPath: null })).toBe(false);
  });
});
