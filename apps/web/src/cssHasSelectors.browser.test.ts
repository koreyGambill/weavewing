import { expect, it } from "vite-plus/test";

import "~/index.css";

const LOGICAL_PSEUDOS = new Set(["is", "where", "not", "matches"]);
const BROAD_SUBJECT = /^(?:\*|(?:\[data-slot(?:[~|^$*]?=[^\]]*)?\])+)$/;

/**
 * Chromium restyles most of the page on every text edit for a `:has()` followed by a combinator
 * inside `:is()`/`:where()`/`:not()` (`group-has-*`, `has-*:*:`) or whose subject is only `[data-slot]`.
 * Write `[:where([class~='group/name']):has(…)_&]:` or `[&:has(…)>input]:` instead.
 */
function restylesDocument(selector: string): boolean {
  const frames = [{ name: "", afterHas: false }];
  let hasBeforeCombinator = false;
  let subjectStart = 0;
  const broadSubject = (end: number) =>
    hasBeforeCombinator &&
    BROAD_SUBJECT.test(
      selector
        .slice(subjectStart, end)
        .trim()
        .replace(/::?[\w-]+$/, ""),
    );
  for (let index = 0; index < selector.length; index++) {
    const char = selector[index]!;
    if (char === "\\") {
      index++;
    } else if (char === '"' || char === "'") {
      index = selector.indexOf(char, index + 1);
    } else if (char === "[") {
      index = selector.indexOf("]", index);
    } else if (char === "(") {
      frames.push({
        name: /:([\w-]+)$/.exec(selector.slice(0, index))?.[1] ?? "",
        afterHas: false,
      });
    } else if (char === ")") {
      const closed = frames.pop()!;
      if (closed.name === "has" || closed.afterHas) frames.at(-1)!.afterHas = true;
    } else if (char === ",") {
      if (frames.length === 1) {
        if (broadSubject(index)) return true;
        hasBeforeCombinator = false;
        subjectStart = index + 1;
      }
      frames.at(-1)!.afterHas = false;
    } else if (" >+~".includes(char)) {
      const frame = frames.at(-1)!;
      if (frame.afterHas && LOGICAL_PSEUDOS.has(frame.name)) return true;
      if (frames.length === 1) {
        hasBeforeCombinator ||= frame.afterHas;
        subjectStart = index + 1;
      }
    }
  }
  return broadSubject(selector.length);
}

function costlyHasRules(): string[] {
  const found: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && restylesDocument(rule.selectorText)) {
        found.push(rule.selectorText);
      }
      if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  return found;
}

it("recognizes the selector shapes that restyle the whole document", () => {
  expect(restylesDocument(".x:is(:where(.group\\/a):has([data-b]) *)"), "group-has").toBe(true);
  expect(restylesDocument(":is(.x:has(+ [data-b]) > *)[data-c]"), "has-*:*:").toBe(true);
  expect(restylesDocument(".x:is(:where(.g):not(:has(> [data-b])) *)")).toBe(true);
  expect(restylesDocument(":where([class~='group/a']):has([data-b]) .x")).toBe(false);
  expect(restylesDocument(":where(:is([data-a]:has([data-b]))) .x")).toBe(false);
  expect(restylesDocument(".x:not(:hover, :has(:focus-visible)) .y")).toBe(false);
  expect(restylesDocument(".x:has(:is(input:focus-visible, textarea))")).toBe(false);
  expect(restylesDocument(".x:is([data-a='a b'] :has(y))")).toBe(false);
  expect(restylesDocument('.x:has(+ [data-a]) > [data-slot="y"]'), "data-slot").toBe(true);
  expect(restylesDocument('.x:has([data-a]) [data-slot="y"]::before')).toBe(true);
  expect(restylesDocument(".x:has([data-a]) *, .z")).toBe(true);
  expect(restylesDocument(".x:has(+ [data-a]) > input")).toBe(false);
  expect(restylesDocument('.x:has([data-a]) .y[data-slot="y"]')).toBe(false);
  expect(restylesDocument('[data-slot="y"]:has([data-a])')).toBe(false);
  expect(restylesDocument('.x:has([data-a]), .w [data-slot="y"]')).toBe(false);
});

it("ships no :has() rule that restyles the whole document on a text edit", () => {
  expect(document.styleSheets.length).toBeGreaterThan(0);
  expect(costlyHasRules()).toEqual([]);
});
