import { ProviderInstanceId, RunId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  contextCarryAvailable,
  contextCarryForSend,
  contextCarryFromMenuAction,
  contextCarryMenuActions,
  contextCarryResetForPick,
  handoffCarryLine,
  resolveCarryHandoff,
  summaryCarryAvailable,
} from "./context-carry";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const codexPick = { instanceId: codex, model: "gpt-5.5" };
const claudePick = { instanceId: claude, model: "opus" };
const providers: ServerProvider[] = [];
const withCarry = { environment: { capabilities: { contextCarry: true } } };
const withoutCarry = { environment: { capabilities: {} } };

const run = (id: string, ordinal: number, pick: typeof codexPick, startedAt: string | null) => ({
  id: RunId.make(id),
  ordinal,
  providerInstanceId: pick.instanceId,
  modelSelection: pick,
  status: "completed",
  contextHandoffId: null,
  startedAt,
});
const handoff = (failure?: "does_not_fit" | "summary_failed") => ({
  item: {
    type: "handoff",
    runId: RunId.make("claude-run"),
    status: failure === undefined ? "completed" : "failed",
    fromProviderInstanceIds: [codex],
    toProviderInstanceId: claude,
    ...(failure === undefined ? {} : { carry: { mode: "whole", coveredItems: 214, failure } }),
  },
});
const projection = (...items: ReadonlyArray<object>) =>
  ({
    runs: [run("codex-run", 1, codexPick, "2026-12-01T00:00:00Z")],
    visibleTurnItems: [{ item: { type: "user_message" } }, ...items],
  }) as never;
// A failed handoff whose run the server counts as started, so the ordinary rule sees no switch.
const afterFailure = (failure?: "does_not_fit" | "summary_failed") =>
  ({
    runs: [
      run("codex-run", 1, codexPick, "2026-12-01T00:00:00Z"),
      { ...run("claude-run", 2, claudePick, "2026-12-01T00:01:00Z"), status: "failed" },
    ],
    visibleTurnItems: [{ item: { type: "user_message" } }, handoff(failure)],
  }) as never;

describe("pending handoff divider", () => {
  it("shows for a pick on another provider and hides for the current one", () => {
    expect(resolveCarryHandoff(projection(), claudePick, providers)).toEqual({
      from: [codexPick],
      to: claudePick,
    });
    expect(resolveCarryHandoff(projection(), codexPick, providers)).toBeNull();
  });

  it.each(["does_not_fit", "summary_failed"] as const)(
    "shows again after a %s failure while the pick targets the failed handoff",
    (failure) => {
      expect(resolveCarryHandoff(afterFailure(failure), claudePick, providers)).toEqual({
        from: [codexPick],
        to: claudePick,
      });
      // When the server leaves the failed run unstarted, the ordinary rule already shows it.
      expect(resolveCarryHandoff(projection(handoff(failure)), claudePick, providers)).toEqual({
        from: [codexPick],
        to: claudePick,
      });
      expect(resolveCarryHandoff(projection(handoff(failure)), codexPick, providers)).toBeNull();
    },
  );

  it("stays hidden after a handoff that did not fail on its carry", () => {
    expect(resolveCarryHandoff(afterFailure(), claudePick, providers)).toBeNull();
  });
});

describe("context carry choice", () => {
  it("is offered only by servers that honor it, and summary not until a server announces it", () => {
    expect(contextCarryAvailable(withCarry)).toBe(true);
    expect(contextCarryAvailable(withoutCarry)).toBe(false);
    expect(contextCarryAvailable(null)).toBe(false);
    expect(summaryCarryAvailable(withCarry)).toBe(false);
    expect(contextCarryMenuActions(undefined, withCarry).map((action) => action.id)).toEqual([
      "whole",
      "messages",
      "recent",
    ]);
  });

  it("sends only a choice other than whole that the server can honor", () => {
    const recent = { mode: "recent", tokens: 64_000 } as const;
    expect(contextCarryForSend(recent, withCarry)).toBe(recent);
    expect(contextCarryForSend({ mode: "messages" }, withCarry)).toEqual({ mode: "messages" });
    expect(contextCarryForSend({ mode: "whole" }, withCarry)).toBeUndefined();
    expect(contextCarryForSend(undefined, withCarry)).toBeUndefined();
    expect(contextCarryForSend({ mode: "summary" }, withCarry)).toBeUndefined();
    expect(contextCarryForSend(recent, withoutCarry)).toBeUndefined();
  });

  it("maps each menu action to its carry, with whole stored as no choice", () => {
    expect(contextCarryFromMenuAction("whole")).toEqual({ carry: undefined });
    expect(contextCarryFromMenuAction("messages")).toEqual({ carry: { mode: "messages" } });
    expect(contextCarryFromMenuAction("recent:128000")).toEqual({
      carry: { mode: "recent", tokens: 128_000 },
    });
    expect(contextCarryFromMenuAction("recent")).toBeNull();
    expect(contextCarryFromMenuAction("recent:1000")).toBeNull();
    const [, , recent] = contextCarryMenuActions({ mode: "recent", tokens: 128_000 }, withCarry);
    expect(recent?.subactions?.filter((action) => action.state === "on")).toEqual([
      expect.objectContaining({ id: "recent:128000" }),
    ]);
  });

  it("is dropped when the pick returns to a provider that needs no handoff", () => {
    expect(contextCarryResetForPick(projection(), codexPick, providers)).toEqual({
      contextCarry: undefined,
    });
    expect(contextCarryResetForPick(projection(), claudePick, providers)).toEqual({});
    expect(contextCarryResetForPick(afterFailure("does_not_fit"), claudePick, providers)).toEqual(
      {},
    );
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
      { text: "Did not fit · choose Messages first, Summary or Recent", failed: true },
    ],
    [
      "a failed summary",
      "failed",
      { mode: "summary", ...covered, failure: "summary_failed" },
      { text: "Summary failed · choose again", failed: true },
    ],
  ] as const)("reads %s", (_state, status, carry, expected) => {
    expect(handoffCarryLine({ status, carry })).toEqual(expected);
  });
});
