import type { Processor } from "unified";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { boundedMarkdownPreview, neutralizeUntrustedMarkdown } from "./markdownDocument";

const parsedLengths = vi.hoisted(() => [] as number[]);

vi.mock("remark-parse", async (importOriginal) => {
  const { default: remarkParse } = await importOriginal<typeof import("remark-parse")>();
  return {
    default(this: Processor) {
      remarkParse.call(this);
      const parser = this.parser!;
      this.parser = (input, file) => {
        parsedLengths.push(input.length);
        if (input.length > 800) throw new Error("Preview exceeded its parse budget");
        return parser(input, file);
      };
    },
  };
});

beforeEach(() => {
  parsedLengths.length = 0;
});

it.each(["+ ", "1. ", "1) ", "+\t"])(
  "rejects repeated %j list markers before parsing a preview or full body",
  (marker) => {
    const body = marker.repeat(Math.floor(16_384 / marker.length));
    expect(boundedMarkdownPreview(body).length).toBeLessThan(body.length);
    expect(neutralizeUntrustedMarkdown(body)).toBeNull();
    expect(parsedLengths).toEqual([]);
  },
);

it("only parses the bounded prefix of a long paragraph", () => {
  const body = "**" + "A long report ".repeat(1000).trimEnd() + "**";
  expect(boundedMarkdownPreview(body)).toContain("A long report");
  expect(parsedLengths).toEqual([800]);
});
