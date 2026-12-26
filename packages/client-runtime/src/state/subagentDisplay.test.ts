import { describe, expect, it } from "vite-plus/test";

import { ThreadId } from "@weave/contracts";

import {
  subagentCardDetail,
  subagentDetailPreview,
  summarizeSubagents,
} from "./subagentDisplay.js";

it("counts subagents that wait for an answer apart from working ones", () => {
  const member = (id: string, status: "running" | "completed") => ({
    status,
    item: { childThreadId: ThreadId.make(id) },
  });
  const members = [member("a", "running"), member("b", "running"), member("c", "completed")];
  const asking = (...ids: string[]) => new Set(ids.map((id) => ThreadId.make(id)));
  expect(summarizeSubagents(members, asking())).toBe("2 working · 1 done");
  expect(summarizeSubagents(members, asking("a"))).toBe("1 waiting · 1 working · 1 done");
  expect(summarizeSubagents(members, asking("a", "b", "c"))).toBe("2 waiting · 1 done");
});

describe("subagentDetailPreview", () => {
  it("prefers progress for live work and results for settled work", () => {
    const details = { progress: "Reading files", result: "Found two\n  problems" };
    expect(subagentDetailPreview({ ...details, status: "running" })).toBe("Reading files");
    expect(subagentDetailPreview({ ...details, status: "completed" })).toBe("Found two problems");
    expect(
      subagentDetailPreview({ status: "failed", progress: "Last progress", result: " " }),
    ).toBe("Last progress");
    expect(subagentDetailPreview({ status: "pending" })).toBeNull();
    expect(
      subagentDetailPreview({ ...details, status: "completed", result: " [react 1:ack] " }),
    ).toBeNull();
  });
});

it.each([279, 280, 281])("preserves the preview boundary at %i characters", (length) => {
  const result = "x".repeat(length);
  expect(subagentDetailPreview({ status: "completed", result })).toBe(
    length > 280 ? "x".repeat(280) + "…" : result,
  );
});

it("normalizes Unicode whitespace and ignores a large hidden suffix", () => {
  const progress = " \u00a0Reading\tfiles\n" + "x".repeat(1_000_000);
  expect(subagentDetailPreview({ status: "running", progress })).toBe(
    "Reading files " + "x".repeat(266) + "…",
  );
  expect(
    subagentDetailPreview({ status: "completed", result: "x".repeat(280) + " \n\u2028" }),
  ).toBe("x".repeat(280));
  expect(subagentDetailPreview({ status: "completed", result: "x".repeat(279) + " \n y" })).toBe(
    "x".repeat(279) + "…",
  );
  expect(
    subagentDetailPreview({ status: "running", progress: "\uFEFF\u2029", result: " Done " }),
  ).toBe("Done");
  expect(subagentDetailPreview({ status: "failed", result: "x".repeat(279) + "😀" })).toBe(
    "x".repeat(279) + "…",
  );
});

describe("subagentCardDetail", () => {
  it.each([
    ["![screenshot](screenshots/shot.png) Verified", "screenshot Verified"],
    ["[docs](https://en.wikipedia.org/wiki/WEAVE_(protocol))", "docs"],
    ["[report](outputs/report%20(final).md)", "report"],
    ["[report](outputs/report\\(final.md)", "report"],
  ])("strips image and link markup from %s", (detail, expected) => {
    expect(subagentCardDetail(detail)).toBe(expected);
  });
});
