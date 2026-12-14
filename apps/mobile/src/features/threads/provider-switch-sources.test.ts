import {
  type OrchestrationV2ProviderSwitchPreview,
  type OrchestrationV2ProviderSwitchSource,
  type OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  SOURCE_DETAIL_MAX_CHARS,
  selectedSource,
  sourceCountRows,
  sourceDetailView,
  sourceSampleRows,
} from "./provider-switch-sources";

const threadId = ThreadId.make("thread");
const source = (
  overrides: Partial<OrchestrationV2ProviderSwitchSource> = {},
): OrchestrationV2ProviderSwitchSource => ({
  threadId,
  itemId: TurnItemId.make("item-1"),
  kind: "user_message",
  disposition: "omitted",
  ...overrides,
});
const preview = (
  overrides: Partial<OrchestrationV2ProviderSwitchPreview> = {},
): OrchestrationV2ProviderSwitchPreview => ({
  planId: "plan",
  route: "inline",
  carry: { mode: "whole", coveredItems: 4 },
  historyBudgetTokens: 1000,
  inlineLimitApplied: false,
  coverage: {
    carriedMessages: 44,
    carriedToolItems: 135,
    omittedMessages: 171,
    omittedToolItems: 2632,
    unavailableItems: 3,
  },
  ...overrides,
});
const item = (fields: Record<string, unknown>) =>
  ({ id: "item-1", threadId, ...fields }) as unknown as OrchestrationV2TurnItem;

describe("sourceCountRows", () => {
  it("separates included and left-out counts from the totals", () => {
    expect(sourceCountRows(preview().coverage)).toEqual([
      { label: "Included", value: "44 messages · 135 tool results" },
      { label: "Left out", value: "171 messages · 2632 tool results · 3 unreadable" },
      { label: "Total", value: "215 messages · 2767 tool results · 3 unreadable" },
    ]);
  });

  it("leaves tool results out of a conversation with none", () => {
    const coverage = {
      carriedMessages: 1,
      carriedToolItems: 0,
      omittedMessages: 0,
      omittedToolItems: 0,
      unavailableItems: 0,
    };
    expect(sourceCountRows(coverage)).toEqual([
      { label: "Included", value: "1 message" },
      { label: "Left out", value: "0 messages" },
      { label: "Total", value: "1 message" },
    ]);
  });
});

describe("sourceSampleRows", () => {
  it("is empty for an older server's preview without sources", () => {
    expect(sourceSampleRows(preview(), threadId)).toEqual([]);
  });

  it("labels each sampled item and refuses one from another thread", () => {
    const rows = sourceSampleRows(
      preview({
        sources: [
          source({ kind: "user_message", disposition: "carried" }),
          source({ itemId: TurnItemId.make("item-2"), kind: "assistant_message" }),
          source({ itemId: TurnItemId.make("item-3"), kind: "proposed_plan" }),
          source({ itemId: TurnItemId.make("item-4"), threadId: ThreadId.make("other") }),
        ],
      }),
      threadId,
    );
    expect(rows.map((row) => [row.label, row.disposition, row.openable])).toEqual([
      ["Your message", "Included", true],
      ["Agent reply", "Left out", true],
      ["Plan", "Left out", true],
      ["Your message", "Left out", false],
    ]);
  });
});

describe("selectedSource", () => {
  it("drops a selection made on an earlier plan, so a revision starts unselected", () => {
    const current = preview({ sources: [source()] });
    const selection = { planId: "plan", itemId: "item-1" };
    expect(selectedSource(selection, current, threadId)).toEqual(source());
    expect(selectedSource(selection, current, ThreadId.make("other"))).toBeNull();
    expect(selectedSource({ planId: "older", itemId: "item-1" }, current, threadId)).toBeNull();
    expect(selectedSource({ planId: "plan", itemId: "gone" }, current, threadId)).toBeNull();
    expect(selectedSource(null, current, threadId)).toBeNull();
  });
});

describe("sourceDetailView", () => {
  const ready = (value: OrchestrationV2TurnItem | null) => ({
    isPending: false,
    failure: null,
    data: { item: value },
  });

  it("waits while the item loads, and explains a failed read", () => {
    expect(
      sourceDetailView(source(), { isPending: true, failure: new Error("old"), data: null }),
    ).toEqual({ status: "loading" });
    expect(sourceDetailView(source(), { isPending: true, failure: null, data: null })).toEqual({
      status: "loading",
    });
    expect(
      sourceDetailView(source(), { isPending: false, failure: new Error("x"), data: null }),
    ).toMatchObject({ status: "unavailable" });
    expect(sourceDetailView(source(), ready(null))).toMatchObject({ status: "unavailable" });
  });

  it("refuses an item of another thread or kind than the preview named", () => {
    expect(
      sourceDetailView(source(), ready(item({ id: "other", type: "user_message", text: "hi" }))),
    ).toMatchObject({ status: "mismatch" });
    expect(
      sourceDetailView(
        source(),
        ready(item({ type: "user_message", text: "hi", threadId: ThreadId.make("other") })),
      ),
    ).toMatchObject({ status: "mismatch" });
    expect(
      sourceDetailView(source(), ready(item({ type: "assistant_message", text: "hi" }))),
    ).toMatchObject({ status: "mismatch" });
  });

  it("shows message text and plan markdown", () => {
    expect(
      sourceDetailView(source(), ready(item({ type: "user_message", text: "" }))),
    ).toMatchObject({ status: "unavailable" });
    expect(
      sourceDetailView(source(), ready(item({ type: "user_message", text: "Ship it" }))),
    ).toEqual({ status: "ready", text: "Ship it", totalChars: 7, truncated: false });
    expect(
      sourceDetailView(
        source({ kind: "proposed_plan" }),
        ready(item({ type: "proposed_plan", markdown: "1. Plan" })),
      ),
    ).toMatchObject({ status: "ready", text: "1. Plan" });
  });

  it("treats a body the server left out as unavailable", () => {
    expect(
      sourceDetailView(
        source(),
        ready(item({ type: "user_message", text: "", textOmitted: true })),
      ),
    ).toMatchObject({ status: "unavailable" });
  });

  it("caps long text until the user asks for all of it", () => {
    const long = "x".repeat(SOURCE_DETAIL_MAX_CHARS + 10);
    const message = ready(item({ type: "user_message", text: long }));
    expect(sourceDetailView(source(), message)).toMatchObject({
      status: "ready",
      truncated: true,
      totalChars: long.length,
      text: long.slice(0, SOURCE_DETAIL_MAX_CHARS),
    });
    expect(sourceDetailView(source(), message, { showAll: true })).toMatchObject({
      truncated: false,
      text: long,
    });
  });
});
