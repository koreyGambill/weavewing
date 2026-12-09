import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { GroupDispatchInput, GroupImportInput, GroupTrackerLinkInput } from "./groups.ts";

const groupId = "b7791526-2ede-42c7-b157-7bc3f92b78cf";

it("accepts bounded tracker links with HTTP URLs", () => {
  const link = { id: groupId, tracker: "linear", key: "EX-1", target: "ticket" };
  const valid = Schema.is(GroupTrackerLinkInput);
  expect(valid({ ...link, url: "https://example.test/EX-1" })).toBe(true);
  expect(valid({ ...link, url: "http://example.test/EX-1" })).toBe(true);
  expect(valid({ ...link, url: "javascript:alert(1)" })).toBe(false);
  for (const field of ["tracker", "key", "title"] as const) {
    expect(valid({ ...link, [field]: "x".repeat(513) })).toBe(false);
  }
  expect(valid({ ...link, url: "https://example.test/" + "x".repeat(512) })).toBe(false);
});

it("bounds command and import sizes", () => {
  const validDispatch = Schema.is(GroupDispatchInput);
  const validImport = Schema.is(GroupImportInput);
  const rename = { type: "group.rename", groupId, name: "x".repeat(512) };
  expect(validDispatch({ commandId: "rename", commands: [rename] })).toBe(true);
  expect(
    validDispatch({ commandId: "rename", commands: [{ ...rename, name: rename.name + "x" }] }),
  ).toBe(false);
  expect(
    validDispatch({
      commandId: "batch",
      commands: Array.from({ length: 501 }, () => ({ ...rename })),
    }),
  ).toBe(false);
  const group = { groupId, name: "Legacy", threadIds: [] };
  expect(validImport({ commandId: "import", groups: [group] })).toBe(true);
  expect(
    validImport({ commandId: "import", groups: Array.from({ length: 201 }, () => ({ ...group })) }),
  ).toBe(false);
  expect(
    validImport({
      commandId: "import",
      groups: [{ ...group, threadIds: Array(1_001).fill("thread") }],
    }),
  ).toBe(false);
  expect(
    validImport({
      commandId: "import",
      groups: Array.from({ length: 6 }, () => ({
        ...group,
        threadIds: Array(1_000).fill("thread"),
      })),
    }),
  ).toBe(false);
});
