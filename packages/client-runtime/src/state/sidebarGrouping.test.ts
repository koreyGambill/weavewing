import { describe, expect, it } from "vite-plus/test";

import { sectionSidebarThreadLabels } from "./sidebarGrouping.ts";

const threads = [
  { id: "a", tags: ["bug", "payments"] },
  { id: "b", tags: ["idea"] },
  { id: "c", tags: [] },
  { id: "d", tags: ["payments"] },
];
const sectioned = (headings?: readonly string[]) =>
  sectionSidebarThreadLabels(threads, ({ tags }) => tags, headings).map(({ label, items }) => [
    label,
    ...items.map(({ id }) => id),
  ]);

describe("sectionSidebarThreadLabels", () => {
  it("puts each thread once under the first chosen heading it has, in the chosen order", () => {
    expect(sectioned(["payments", "gone", "bug"])).toEqual([
      ["payments", "a", "d"],
      ["Other", "b", "c"],
    ]);
    expect(sectioned(["bug", "payments"])).toEqual([
      ["bug", "a"],
      ["payments", "d"],
      ["Other", "b", "c"],
    ]);
  });

  it("counts a heading saved twice where it stands first", () => {
    expect(sectioned(["bug", "payments", "bug"])).toEqual([
      ["bug", "a"],
      ["payments", "d"],
      ["Other", "b", "c"],
    ]);
  });

  it("takes every label from A to Z while none is chosen", () => {
    expect(sectioned()).toEqual([
      ["bug", "a"],
      ["idea", "b"],
      ["payments", "d"],
      ["Unlabeled", "c"],
    ]);
  });
});
