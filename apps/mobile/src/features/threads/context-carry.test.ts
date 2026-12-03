import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  contextCarryFromMenuAction,
  contextCarryMenuActions,
  contextCarryResetForPick,
  handoffCarryLine,
} from "./context-carry";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const codexPick = { instanceId: codex, model: "gpt-5.5" };
const claudePick = { instanceId: claude, model: "opus" };

describe("context carry choice", () => {
  it("lists whole, messages and recent by default, and includes summary when advertised", () => {
    const actions = contextCarryMenuActions(undefined);
    expect(actions.map((action) => [action.id, action.state])).toEqual([
      ["whole", "on"],
      ["messages", "off"],
      ["recent", "off"],
    ]);
    expect(actions[2]?.subactions?.map((action) => action.id)).toEqual([
      "recent:32000",
      "recent:64000",
      "recent:128000",
      "recent:256000",
      "recent:512000",
    ]);

    const withSummary = contextCarryMenuActions({ mode: "summary" }, { summaryAvailable: true });
    expect(withSummary.map((action) => [action.id, action.state])).toEqual([
      ["whole", "off"],
      ["messages", "off"],
      ["summary", "on"],
      ["recent", "off"],
    ]);
    // Without summaryAvailable, a stale summary choice highlights whole instead.
    expect(contextCarryMenuActions({ mode: "summary" }).map((a) => [a.id, a.state])).toEqual([
      ["whole", "on"],
      ["messages", "off"],
      ["recent", "off"],
    ]);
  });

  it("maps each menu action to its carry, gating summary on availability", () => {
    expect(contextCarryFromMenuAction("whole")).toEqual({ carry: undefined });
    expect(contextCarryFromMenuAction("messages")).toEqual({ carry: { mode: "messages" } });
    expect(contextCarryFromMenuAction("recent:128000")).toEqual({
      carry: { mode: "recent", tokens: 128_000 },
    });
    expect(contextCarryFromMenuAction("summary")).toBeNull();
    expect(contextCarryFromMenuAction("summary", { summaryAvailable: true })).toEqual({
      carry: { mode: "summary" },
    });
    expect(contextCarryFromMenuAction("recent")).toBeNull();
    expect(contextCarryFromMenuAction("recent:1000")).toBeNull();
    const [, , recent] = contextCarryMenuActions({ mode: "recent", tokens: 128_000 });
    expect(recent?.subactions?.filter((action) => action.state === "on")).toEqual([
      expect.objectContaining({ id: "recent:128000" }),
    ]);
  });

  it("is dropped whenever the pick moves to another provider, as on web", () => {
    expect(contextCarryResetForPick(claudePick, codexPick)).toEqual({ contextCarry: undefined });
    expect(contextCarryResetForPick(null, codexPick)).toEqual({ contextCarry: undefined });
    expect(contextCarryResetForPick(claudePick, { ...claudePick, model: "sonnet" })).toEqual({});
  });
});

describe("committed handoff carry line", () => {
  // The text comes from client-runtime's describeHandoffCarry; mobile adds whether it fell back.
  it("marks a carry that fell back to messages first", () => {
    expect(handoffCarryLine({ status: "completed", carry: undefined })).toBeNull();
    expect(
      handoffCarryLine({
        status: "completed",
        carry: { mode: "whole", coveredItems: 214, omittedItems: 0, estimatedTokens: 61_000 },
      }),
    ).toEqual({ text: "Whole conversation · 214 items · ~61k tokens", fellBack: false });
    expect(
      handoffCarryLine({
        status: "completed",
        carry: { mode: "whole", coveredItems: 214, omittedItems: 40, fellBack: true },
      })?.fellBack,
    ).toBe(true);
  });
});
