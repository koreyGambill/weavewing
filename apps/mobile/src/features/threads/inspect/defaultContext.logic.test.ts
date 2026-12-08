import {
  ProviderInstanceId,
  ThreadId,
  type DefaultContextItem,
  type DefaultContextPreview,
} from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { defaultContextView } from "./defaultContext.logic";

const item = (overrides: Partial<DefaultContextItem> & Pick<DefaultContextItem, "id">) =>
  ({
    category: "weave",
    label: overrides.id,
    source: "Sample source",
    delivery: "every-turn",
    bytes: 400,
    estimatedTokens: 100,
    counted: true,
    readable: true,
    ...overrides,
  }) satisfies DefaultContextItem;

const preview = (overrides: Partial<DefaultContextPreview> = {}): DefaultContextPreview => ({
  threadId: ThreadId.make("root"),
  providerInstanceId: ProviderInstanceId.make("sample-provider"),
  driver: "claudeAgent",
  model: "sample-model",
  cwd: null,
  support: "estimate",
  filesSupported: true,
  notes: [],
  items: [],
  notVisible: [],
  lastTurn: null,
  estimateMethod: "Bytes divided by four.",
  ...overrides,
});

it("totals only counted items and summarises the rest apart", () => {
  const view = defaultContextView(
    preview({
      items: [
        item({ id: "weave:a", bytes: 2048, estimatedTokens: 512 }),
        item({ id: "tool:deferred", category: "tools", counted: false, bytes: 4096 }),
        item({ id: "tool:listed", category: "tools", estimatedTokens: 1500 }),
      ],
    }),
  );
  expect(view.total).toBe("~2,012 tokens");
  expect(view.totalDetail).toBe("2.4 KB · Estimate");
  expect(view.notCounted).toBe("Excluded from the total · 1 item · 4.0 KB");
  expect(view.categories.map((category) => category.text)).toEqual([
    "Weave instructions ~512 · 2.0 KB",
    "Weave tools ~1,500 · 400 B",
  ]);
  const deferred = view.rows.find((row) => row.key === "item:tool:deferred");
  expect(deferred).toMatchObject({ counted: false });
  expect(deferred?.kind === "item" && deferred.meta.startsWith("Not counted · ")).toBe(true);
  expect(view.rows.find((row) => row.key === "group:tools")).toMatchObject({
    meta: "2 items · ~1,500 counted",
  });
});

it("nests linked files under the file that links them", () => {
  const view = defaultContextView(
    preview({
      items: [
        item({ id: "file:/work/sample/AGENTS.md", category: "files" }),
        item({ id: "file:/work/sample/other.md", category: "files" }),
        item({
          id: "file:/work/sample/docs/linked.md",
          category: "files",
          parentId: "file:/work/sample/AGENTS.md",
          delivery: "on-demand",
          counted: false,
        }),
      ],
    }),
  );
  expect(
    view.rows.map((row) => (row.kind === "item" ? `${row.indent}:${row.label}` : row.label)),
  ).toEqual([
    "Instruction files",
    "0:file:/work/sample/AGENTS.md",
    "1:file:/work/sample/docs/linked.md",
    "0:file:/work/sample/other.md",
  ]);
});

it("keeps the last turn comparison and reported prompt apart from the estimate", () => {
  const view = defaultContextView(
    preview({
      items: [
        item({ id: "weave:a", bytes: 1000 }),
        item({ id: "file:/work/sample/AGENTS.md", category: "files", status: "not-loaded" }),
        item({
          id: "file:/work/sample/provider.md",
          category: "files",
          source: "Outside the instruction folders, not read",
          status: "unexpected",
          counted: false,
          readable: false,
        }),
      ],
      lastTurn: {
        capturedAt: "2026-01-05T10:02:00.000Z",
        model: "sample-model",
        reportsFiles: true,
        injectedBytes: 1000,
      },
      startingContext: null,
    }),
  );
  expect(view.lastTurn?.comparison).toContain("2 file statuses differ");
  expect(view.startingPrompt).toBeNull();
  expect(view.rows.find((row) => row.key.endsWith("AGENTS.md"))).toMatchObject({
    attention: true,
  });
  expect(view.rows.find((row) => row.key.endsWith("provider.md"))).toMatchObject({
    meta: "Not counted · Provider report · Every turn · 400 B · Loaded last turn, not expected",
  });
});

it("names unsupported providers and unresolved files as coverage", () => {
  expect(
    defaultContextView(preview({ driver: "", support: "unsupported", filesSupported: false }))
      .coverage,
  ).toEqual(["Default context isn't estimated for This provider."]);
  expect(
    defaultContextView(
      preview({
        filesSupported: false,
        notVisible: [{ label: "Built-in tools", why: "The provider adds them." }],
      }),
    ).coverage,
  ).toEqual([
    "Instruction files are not resolved for Claude.",
    "Not visible to Weave: Built-in tools. The provider adds them.",
  ]);
});
