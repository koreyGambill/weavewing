import { expect, it } from "@effect/vitest";
import { ScriptOutput } from "./scriptOutput.ts";

const shown = (...chunks: ReadonlyArray<string>) => {
  const output = new ScriptOutput();
  const write = output.writer();
  for (const chunk of chunks) write(chunk);
  return output.all().text;
};

it.each([
  ["colors", ["\u001b[1;31mred\u001b[0m\n"], "red\n"],
  ["a color code split between chunks", ["a\u001b[3", "1mb"], "ab"],
  ["links", ["\u001b]8;;https://acme.test\u0007shop\u001b]8;;\u001b\\\n"], "shop\n"],
  ["a link split between chunks", ["\u001b]8;;https://ac", "me.test\u001b", "\\shop\n"], "shop\n"],
  ["a title that is never closed", ["\u001b]0;title\nnext\n"], "\nnext\n"],
  ["line ends", ["a\r\nb\rc\n"], "a\nb\nc\n"],
])("shows output without %s", (_what, chunks, text) => {
  expect(shown(...chunks)).toBe(text);
});

it("reads one megabyte of unclosed control codes without a noticeable wait", () => {
  const before = process.cpuUsage().user;
  shown("\u001b]".repeat(512 * 1024));
  shown(...Array.from({ length: 16 }, () => "\u001b]".repeat(32 * 1024)));
  expect(process.cpuUsage().user - before).toBeLessThan(1_000_000);
});
