import { describe, expect, it } from "vite-plus/test";

import { DIFF_COMMENT_LINES_MAX_LENGTH } from "@weave/contracts";

import {
  diffCommentText,
  fileSideLines,
  isDiffCommentFile,
  resolveDiffCommentAnchor,
} from "./commentAnchors.ts";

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
      clipped: false,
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
    const block = [
      "    this.inFlight ??= this.fetchToken(this.refreshToken)",
      "      .finally(() => { this.inFlight = null; });",
    ];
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
    expect(resolveDiffCommentAnchor({ ...anchor, start: 6, end: 7 }, lines)).toMatchObject({
      start: 7,
    });
    // 4 and 8 are equally near 6; 8 has no matching context either, so the earlier wins the tie only by context.
    const tied = [
      { number: 2, text: "  refreshSession(): Promise<Token> {" },
      { number: 3, text: block[0]! },
      { number: 4, text: block[1]! },
      { number: 9, text: block[0]! },
      { number: 10, text: block[1]! },
    ];
    expect(resolveDiffCommentAnchor({ ...anchor, start: 6, end: 7 }, tied)).toMatchObject({
      start: 3,
    });
  });

  it("keeps a blank selected line on the revision it was made on", () => {
    const blank = fileSideLines("before\n\nafter\n");
    const text = diffCommentText(blank, 2, 2)!;
    expect(resolveDiffCommentAnchor({ start: 2, end: 2, ...text }, blank)).toEqual({
      status: "placed",
      start: 2,
      end: 2,
    });
  });

  it("keeps a selection cut short to fit, on its own revision and after it moves", () => {
    const contents = `${"a".repeat(DIFF_COMMENT_LINES_MAX_LENGTH - 1)}\nb\nc\n`;
    const text = diffCommentText(fileSideLines(contents), 1, 3)!;
    expect(text).toMatchObject({ clipped: true });
    expect(text.lines.length).toBe(DIFF_COMMENT_LINES_MAX_LENGTH);
    expect(
      resolveDiffCommentAnchor({ start: 1, end: 3, ...text }, fileSideLines(contents)),
    ).toEqual({
      status: "placed",
      start: 1,
      end: 3,
    });
    expect(
      resolveDiffCommentAnchor(
        { start: 1, end: 3, ...text },
        fileSideLines(`new first line\n${contents}`),
      ),
    ).toEqual({ status: "placed", start: 2, end: 4 });
  });

  it("matches an excerpt at the length limit in full unless it was stored clipped", () => {
    const limit = "a".repeat(DIFF_COMMENT_LINES_MAX_LENGTH);
    const stored = diffCommentText(fileSideLines(`${limit}\n`), 1, 1)!;
    expect(stored.clipped).toBe(false);
    // A later head lengthened the line, so the complete excerpt is now only its start.
    const longer = fileSideLines(`${limit}a\n`);
    expect(resolveDiffCommentAnchor({ start: 1, end: 1, ...stored }, longer)).toEqual({
      status: "outdated",
    });
    // An anchor stored before clipping was recorded is matched as complete.
    expect(
      resolveDiffCommentAnchor({ start: 1, end: 1, lines: limit, before: "", after: "" }, longer),
    ).toEqual({ status: "outdated" });
    expect(
      resolveDiffCommentAnchor(
        { start: 1, end: 1, lines: limit, before: "", after: "", clipped: true },
        longer,
      ),
    ).toEqual({ status: "placed", start: 1, end: 1 });
  });

  it("follows the context to a moved block rather than a nearer copy without it", () => {
    const lines = [
      { number: 10, text: "other block" },
      { number: 11, text: "value()" },
      { number: 12, text: "other exit" },
      { number: 109, text: "expected context" },
      { number: 110, text: "value()" },
      { number: 111, text: "expected exit" },
    ];
    expect(
      resolveDiffCommentAnchor(
        {
          start: 10,
          end: 10,
          lines: "value()",
          before: "expected context",
          after: "expected exit",
        },
        lines,
      ),
    ).toEqual({ status: "placed", start: 110, end: 110 });
  });

  it("moves a comment off a duplicate at its saved line to the copy whose context matches", () => {
    const lines = [
      { number: 10, text: "other block" },
      { number: 11, text: "value()" },
      { number: 12, text: "other exit" },
      { number: 109, text: "expected context" },
      { number: 110, text: "value()" },
      { number: 111, text: "expected exit" },
    ];
    expect(
      resolveDiffCommentAnchor(
        {
          start: 11,
          end: 11,
          lines: "value()",
          before: "expected context",
          after: "expected exit",
        },
        lines,
      ),
    ).toEqual({ status: "placed", start: 110, end: 110 });
  });

  it("reports two equally good copies as outdated instead of guessing", () => {
    const lines = [
      { number: 5, text: "value()" },
      { number: 15, text: "value()" },
    ];
    expect(
      resolveDiffCommentAnchor(
        { start: 10, end: 10, lines: "value()", before: "", after: "" },
        lines,
      ),
    ).toEqual({ status: "outdated" });
  });

  it("counts trailing spaces, which can change a string, but not a carriage return", () => {
    const spaced = revision1.replace(
      "      .finally(() => { this.inFlight = null; });",
      "      .finally(() => { this.inFlight = null; });   ",
    );
    expect(resolveDiffCommentAnchor(anchor, fileSideLines(spaced))).toEqual({
      status: "outdated",
    });
    const crlf = revision1.replaceAll("\n", "\r\n");
    expect(resolveDiffCommentAnchor(anchor, fileSideLines(crlf))).toMatchObject({ start: 5 });
  });

  it("marks the comment outdated when its lines changed", () => {
    const revision2 = revision1.replace(
      "this.fetchToken(this.refreshToken)",
      "this.fetchToken(refresh)",
    );
    expect(resolveDiffCommentAnchor(anchor, fileSideLines(revision2))).toEqual({
      status: "outdated",
    });
  });

  it("marks the comment outdated when the side shows none of its lines", () => {
    expect(resolveDiffCommentAnchor(anchor, [])).toEqual({ status: "outdated" });
  });
});

describe("isDiffCommentFile", () => {
  it("follows a rename through the file's previous path", () => {
    expect(
      isDiffCommentFile({ path: "src/a.ts" }, { path: "src/b.ts", previousPath: "src/a.ts" }),
    ).toBe(true);
    expect(isDiffCommentFile({ path: "src/a.ts" }, { path: "src/b.ts", previousPath: null })).toBe(
      false,
    );
  });
});
