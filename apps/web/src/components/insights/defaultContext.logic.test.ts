import type { DefaultContextItem, DefaultContextPreview } from "@weave/contracts";
import { ProviderInstanceId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  defaultContextSummary,
  fileTree,
  homeOf,
  shortenPath,
  splitPath,
  turnListWindow,
  usedContextSources,
} from "./defaultContext.logic";

const item = (overrides: Partial<DefaultContextItem>): DefaultContextItem => ({
  id: overrides.label ?? "x",
  category: "weave",
  label: "x",
  source: "test",
  delivery: "every-turn",
  bytes: 0,
  estimatedTokens: 0,
  counted: true,
  readable: true,
  ...overrides,
});

const preview = (
  items: ReadonlyArray<DefaultContextItem>,
  lastTurn?: { readonly injectedBytes: number },
): DefaultContextPreview => ({
  threadId: ThreadId.make("thread"),
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  driver: "claudeAgent",
  model: "opus",
  cwd: null,
  support: "exact",
  filesSupported: true,
  notes: [],
  items,
  notVisible: [],
  lastTurn:
    lastTurn === undefined
      ? null
      : { capturedAt: "2026-11-13T00:00:00.000Z", model: "opus", reportsFiles: true, ...lastTurn },
  estimateMethod: "",
});

describe("defaultContextSummary", () => {
  it("totals only counted items and orders categories and groups", () => {
    const summary = defaultContextSummary(
      preview(
        [
          item({ label: "tool", category: "tools", bytes: 400, estimatedTokens: 100 }),
          item({
            label: "deferred",
            category: "tools",
            bytes: 4000,
            estimatedTokens: 1000,
            counted: false,
          }),
          item({
            label: "CLAUDE.md",
            category: "files",
            bytes: 400,
            estimatedTokens: 100,
            status: "not-loaded",
          }),
          item({ label: "runtime", bytes: 800, estimatedTokens: 200 }),
          item({ label: "AGENTS.md", category: "files", bytes: 9, status: "unexpected" }),
          item({ label: "append", category: "custom", bytes: 9, counted: false }),
          item({ label: "tdd", category: "skills", bytes: 40, estimatedTokens: 10 }),
        ],
        { injectedBytes: 800 },
      ),
    );
    expect(summary).toMatchObject({
      bytes: 1649,
      tokens: 410,
      attention: 2,
      injectedDiff: 9,
    });
    expect(summary.categories.map((category) => [category.category, category.share])).toEqual([
      ["weave", 800 / 1649],
      ["files", 409 / 1649],
      ["skills", 40 / 1649],
      ["tools", 400 / 1649],
    ]);
    expect(summary.groups.map((group) => [group.category, group.items.length])).toEqual([
      ["weave", 1],
      ["files", 2],
      ["skills", 1],
      ["tools", 2],
      ["custom", 1],
    ]);
  });
});

describe("fileTree", () => {
  it("nests linked files under their parent and keeps orphans visible", () => {
    const { roots, childrenOf } = fileTree([
      item({ label: "CLAUDE.md" }),
      item({ label: "a.md", parentId: "CLAUDE.md" }),
      item({ label: "b.md", parentId: "a.md" }),
      item({ label: "orphan.md", parentId: "gone.md" }),
    ]);
    expect(roots.map((entry) => entry.label)).toEqual(["CLAUDE.md", "orphan.md"]);
    expect(childrenOf.get("CLAUDE.md")?.map((entry) => entry.label)).toEqual(["a.md"]);
    expect(childrenOf.get("a.md")?.map((entry) => entry.label)).toEqual(["b.md"]);
  });
});

describe("paths", () => {
  it("collapses the home folder only on a whole path segment", () => {
    const home = homeOf(["/srv/x", "/home/dev/code/AGENTS.md"]);
    expect(home).toBe("/home/dev");
    expect(shortenPath("/home/dev/.claude/CLAUDE.md", home)).toBe("~/.claude/CLAUDE.md");
    expect(shortenPath("/home/devx/CLAUDE.md", home)).toBe("/home/devx/CLAUDE.md");
    expect(shortenPath("/etc/claude-code/CLAUDE.md", null)).toBe("/etc/claude-code/CLAUDE.md");
    expect(splitPath("~/.config/wing/AGENT_BOOTSTRAP.md")).toEqual({
      directory: "~/.config/wing/",
      name: "AGENT_BOOTSTRAP.md",
    });
  });
});

describe("usedContextSources", () => {
  const items = [
    item({ label: "weave part", category: "weave", estimatedTokens: 2_000 }),
    item({
      label: "/home/me/.claude/CLAUDE.md",
      category: "files",
      estimatedTokens: 8_500,
      repository: false,
    }),
    // Above the nested working folder below, yet inside the repository the server resolved.
    item({
      label: "/home/me/repo/AGENTS.md",
      category: "files",
      estimatedTokens: 9_000,
      repository: true,
    }),
    item({
      label: "/home/me/repo/app/x.md",
      category: "files",
      estimatedTokens: 700,
      repository: true,
    }),
    item({ label: "skill", category: "skills", estimatedTokens: 4_400 }),
    item({ label: "deferred", category: "tools", estimatedTokens: 5_000, counted: false }),
  ];
  const known = 24_600;
  const active = "provider-thread-active";
  const withStarting = (promptTokens: number | null, providerThreadId = active) => ({
    ...preview(items),
    cwd: "/home/me/repo/app",
    startingContext:
      promptTokens === null ? null : { providerThreadId: providerThreadId as never, promptTokens },
  });
  const hasStartingRow = (result: ReturnType<typeof usedContextSources>) =>
    rows(result)?.some(([key]) => key === "harness") ?? false;
  const rows = (result: ReturnType<typeof usedContextSources>) =>
    result?.reconciles ? result.sources.map((source) => [source.key, source.tokens]) : null;
  const total = (result: ReturnType<typeof usedContextSources>) =>
    result?.reconciles ? result.sources.reduce((sum, source) => sum + source.tokens, 0) : null;

  it("groups instruction files by the server's repository flag and splits off the starting context", () => {
    const result = usedContextSources(withStarting(70_000), 163_000, active);
    expect(rows(result)).toEqual([
      ["conversation", 93_000],
      ["harness", 70_000 - known],
      ["repository-files", 9_700],
      ["global-files", 8_500],
      ["skills", 4_400],
      ["weave", 2_000],
    ]);
    expect(total(result)).toBe(163_000);
  });

  it("keeps instruction files in one row when the server sends no repository flag", () => {
    const unflagged = items.map(({ repository: _repository, ...rest }) => rest);
    const result = usedContextSources(
      { ...preview(unflagged), startingContext: null },
      70_000,
      active,
    );
    expect(rows(result)).toContainEqual(["files", 18_200]);
  });

  it("folds the conversation into one remainder without a first-request report", () => {
    const result = usedContextSources(withStarting(null), 70_000, active);
    expect(rows(result)?.at(0)).toEqual(["rest", 70_000 - known]);
    expect(total(result)).toBe(70_000);
  });

  it("ignores a first-request report larger than current use, as after compaction", () => {
    const result = usedContextSources(withStarting(100_000), 30_000, active);
    expect(rows(result)).toContainEqual(["rest", 30_000 - known]);
    expect(total(result)).toBe(30_000);
  });

  it("ignores a first-request report smaller than the itemized estimates", () => {
    const result = usedContextSources(withStarting(10_000), 30_000, active);
    expect(hasStartingRow(result)).toBe(false);
    expect(total(result)).toBe(30_000);
  });

  it("shows no starting row for a preview that carries only the older first-turn count", () => {
    const legacy = { ...preview(items), firstTurn: { promptTokens: 70_000, reportedAt: "x" } };
    const result = usedContextSources(legacy as never, 163_000, active);
    expect(hasStartingRow(result)).toBe(false);
    expect(total(result)).toBe(163_000);
  });

  it("shows no starting row when the baseline belongs to another provider thread", () => {
    const stale = withStarting(70_000, "provider-thread-before-switch");
    const result = usedContextSources(stale, 163_000, active);
    expect(hasStartingRow(result)).toBe(false);
    expect(rows(result)?.at(0)).toEqual(["rest", 163_000 - known]);
  });

  it("reports estimates that exceed the provider's count instead of rows", () => {
    expect(usedContextSources(withStarting(10_000), 5_000, active)).toEqual({
      reconciles: false,
      knownTokens: known,
      usedTokens: 5_000,
    });
  });

  it("returns null when the provider's default context is unsupported", () => {
    expect(usedContextSources({ ...preview(items), support: "unsupported" }, 1, active)).toBeNull();
  });
});

describe("turnListWindow", () => {
  it("renders all rows without spacers at or below the threshold", () => {
    expect(turnListWindow(20, 100, 20, 160, 6, 20)).toEqual({
      start: 0,
      end: 20,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
    });
  });

  it("windows long lists with overscan and clamps scrollPastEnd", () => {
    expect(turnListWindow(250, 0, 20, 160, 6, 20)).toEqual({
      start: 0,
      end: 14,
      topSpacerPx: 0,
      bottomSpacerPx: 236 * 20,
    });
    expect(turnListWindow(250, 2_000, 20, 160, 6, 20)).toEqual({
      start: 94,
      end: 114,
      topSpacerPx: 94 * 20,
      bottomSpacerPx: 136 * 20,
    });
    expect(turnListWindow(250, 99_999, 20, 160, 6, 20)).toEqual({
      start: 236,
      end: 250,
      topSpacerPx: 236 * 20,
      bottomSpacerPx: 0,
    });
  });
});
