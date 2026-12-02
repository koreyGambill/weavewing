import { ProviderInstanceId, RunId, type ServerProvider } from "@t3tools/contracts";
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
const providers: ServerProvider[] = [];

const run = (id: string, ordinal: number, pick: typeof codexPick) => ({
  id: RunId.make(id),
  ordinal,
  providerInstanceId: pick.instanceId,
  modelSelection: pick,
  status: "completed",
  contextHandoffId: null,
  startedAt: "2026-12-01T00:00:00Z",
});
const projection = {
  runs: [run("codex-run", 1, codexPick)],
  visibleTurnItems: [{ item: { type: "user_message" } }],
} as never;

describe("context carry choice", () => {
  it("lists whole, messages and recent with the recent presets", () => {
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
  });

  it("maps each menu action to its carry, with whole stored as no choice", () => {
    expect(contextCarryFromMenuAction("whole")).toEqual({ carry: undefined });
    expect(contextCarryFromMenuAction("messages")).toEqual({ carry: { mode: "messages" } });
    expect(contextCarryFromMenuAction("recent:128000")).toEqual({
      carry: { mode: "recent", tokens: 128_000 },
    });
    expect(contextCarryFromMenuAction("summary")).toBeNull();
    expect(contextCarryFromMenuAction("recent")).toBeNull();
    expect(contextCarryFromMenuAction("recent:1000")).toBeNull();
    const [, , recent] = contextCarryMenuActions({ mode: "recent", tokens: 128_000 });
    expect(recent?.subactions?.filter((action) => action.state === "on")).toEqual([
      expect.objectContaining({ id: "recent:128000" }),
    ]);
  });

  it("is dropped when the pick returns to a provider that needs no handoff", () => {
    expect(contextCarryResetForPick(projection, codexPick, providers)).toEqual({
      contextCarry: undefined,
    });
    expect(contextCarryResetForPick(projection, claudePick, providers)).toEqual({});
  });
});

describe("committed handoff carry line", () => {
  const covered = { coveredItems: 214 };
  it.each([
    ["an item without a carry", "completed", undefined, null],
    [
      "a whole conversation",
      "completed",
      { mode: "whole", ...covered, omittedItems: 0, estimatedTokens: 61_000 },
      { text: "Whole conversation · 214 items · ~61k tokens", failed: false },
    ],
    [
      "messages first",
      "completed",
      { mode: "messages", ...covered, omittedItems: 34, omittedToolItems: 34 },
      { text: "Messages first · 180 of 214 items · left out 34 tool results", failed: false },
    ],
    [
      "recent tokens",
      "completed",
      { mode: "recent", recentTokens: 32_000, ...covered, omittedItems: 156 },
      { text: "Last 32k tokens · 58 of 214 items · left out 156 older items", failed: false },
    ],
    [
      "a summary being written",
      "running",
      { mode: "summary", ...covered },
      { text: "Summarizing 214 items…", failed: false },
    ],
    [
      "a delivered summary",
      "completed",
      { mode: "summary", ...covered, omittedItems: 0, estimatedTokens: 1_200 },
      { text: "Summary of 214 items · ~1.2k tokens", failed: false },
    ],
    [
      "a conversation that did not fit",
      "failed",
      { mode: "whole", ...covered, failure: "does_not_fit" },
      { text: "Did not fit · choose Messages first or Recent, then Resume", failed: true },
    ],
    [
      "a failed summary",
      "failed",
      { mode: "summary", ...covered, failure: "summary_failed" },
      { text: "Summary failed · choose again, then Resume", failed: true },
    ],
  ] as const)("reads %s", (_state, status, carry, expected) => {
    expect(handoffCarryLine({ status, carry })).toEqual(expected);
  });
});
