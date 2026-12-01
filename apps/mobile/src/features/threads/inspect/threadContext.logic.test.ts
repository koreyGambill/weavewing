import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  type InstructionFootprint,
  type TurnContextRecord,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  contextPageMatches,
  contextRecordRow,
  contextRequest,
  olderContextCursor,
} from "./threadContext.logic";

const THREAD = ThreadId.make("sample-thread");

const snapshot = (overrides: Partial<InstructionFootprint> = {}): InstructionFootprint => ({
  threadId: THREAD,
  runId: RunId.make("run-4"),
  providerInstanceId: ProviderInstanceId.make("sample-provider"),
  driver: "sample-driver",
  model: "sample-model",
  capturedAt: "2026-01-05T09:00:00.000Z",
  source: "Sample capture",
  parts: [],
  ...overrides,
});

const record = (overrides: Partial<TurnContextRecord> = {}): TurnContextRecord => ({
  runId: RunId.make("run-4"),
  status: "completed",
  ordinal: 4,
  model: "sample-model",
  providerInstanceId: ProviderInstanceId.make("sample-provider"),
  startedAt: "2026-01-05T09:00:00.000Z",
  instructions: [],
  reads: [],
  repeatedReads: 0,
  inputTokens: 1200,
  cachedInputTokens: 900,
  cachedInputTokensStatus: "complete",
  outputTokens: 80,
  usageStatus: "complete",
  truncated: false,
  ...overrides,
});

describe("context paging", () => {
  it("asks for a small page without tool names, and an older page by cursor", () => {
    expect(contextRequest(null)).toEqual({ limit: 5, includeInjectedTools: false });
    expect(contextRequest(7)).toEqual({ limit: 5, includeInjectedTools: false, beforeOrdinal: 7 });
  });

  it("rejects another thread's answer and a page that ignored the cursor", () => {
    const page = { threadId: THREAD, records: [record({ ordinal: 6 }), record({ ordinal: 5 })] };
    expect(contextPageMatches(page, THREAD, null)).toBe(true);
    expect(contextPageMatches(page, THREAD, 7)).toBe(true);
    expect(contextPageMatches(page, THREAD, 6)).toBe(false);
    expect(contextPageMatches(page, ThreadId.make("other-thread"), null)).toBe(false);
  });

  it("offers Older only for a cursor that moves back", () => {
    expect(olderContextCursor({ nextBeforeOrdinal: 5 }, null)).toBe(5);
    expect(olderContextCursor({ nextBeforeOrdinal: 3 }, 5)).toBe(3);
    expect(olderContextCursor({ nextBeforeOrdinal: 5 }, 5)).toBeNull();
    expect(olderContextCursor({ nextBeforeOrdinal: null }, 5)).toBeNull();
  });
});

describe("contextRecordRow", () => {
  it("summarizes state, unknown counts, completeness, repeats and a partial record", () => {
    const row = contextRecordRow(
      record({
        status: "rolled_back",
        model: "",
        inputTokens: null,
        cachedInputTokens: 400,
        cachedInputTokensStatus: "partial",
        usageStatus: "partial",
        repeatedReads: 2,
        truncated: true,
      }),
    );
    expect(row.title).toBe("Run 4");
    expect(row.model).toBe("Model unknown");
    expect(row.summary).toBe("Rolled back · ? in · 80 out · Partial · 2 repeats · Partial record");
    expect(row.usage).toBe("Billed input ? · Cached 400 (partial) · Output 80");
  });

  it("flags repeated and large reads in text and keeps unknown sizes unknown", () => {
    const row = contextRecordRow(
      record({
        reads: [
          {
            key: "file:/work/a.md",
            kind: "file",
            label: "/work/a.md",
            count: 3,
            outputBytes: 40_000,
            evidence: "inferred",
          },
          {
            key: "search:q",
            kind: "search",
            label: "q",
            count: 1,
            outputBytes: null,
            evidence: "reported",
          },
        ],
      }),
    );
    expect(row.reads.map(({ meta, flagged }) => [meta, flagged])).toEqual([
      ["File · Inferred · 3 reads · 40,000 output bytes · Repeated · Large", true],
      ["Search · Reported · 1 read · Output size unknown", false],
    ]);
  });

  it("lists instruction sizes, file sizes at capture and the tool count", () => {
    const row = contextRecordRow(
      record({
        instructions: [
          snapshot({
            parts: [
              {
                key: "p",
                label: "Sample part",
                category: "custom",
                bytes: 40_000,
                estimatedTokens: 10_000,
              },
            ],
            instructionSources: [
              { path: "/work/AGENTS.md", bytes: 3900 },
              { path: "/work/gone.md", bytes: null },
            ],
            injectedToolCount: 12,
            truncated: true,
          }),
          snapshot({ capturedAt: "2026-01-05T09:01:00.000Z" }),
        ],
      }),
    );
    const [first, second] = row.instructions;
    expect(first?.parts).toEqual([
      { key: "0:p", label: "Sample part", size: "40,000 bytes · ~10,000 tokens", large: true },
    ]);
    expect(first?.files.map((file) => file.size)).toEqual([
      "3,900 bytes at capture",
      "Size unknown",
    ]);
    expect(first?.tools).toBe("Injected tools 12 · Partial");
    expect(second?.tools).toBe("Injected tools ?");
  });
});
