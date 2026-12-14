import { ThreadId, TurnItemId, type OrchestrationV2HistoricalMessage } from "@weave/contracts";
import { assert, describe, it } from "@effect/vitest";

import { sampleSwitchSources } from "./ProviderSwitchSources.ts";

const threadId = ThreadId.make("thread-switching");
const otherThreadId = ThreadId.make("thread-other");

const message = (
  itemId: string,
  kind: string,
  thread: ThreadId = threadId,
): OrchestrationV2HistoricalMessage => ({
  role: kind === "user_message" ? "user" : "assistant",
  text: `SECRET body of ${itemId}`,
  threadId: thread,
  runId: null,
  itemId: TurnItemId.make(itemId),
  providerThreadId: null,
  status: "completed",
  kind,
});

/** A conversation of `turns` user, plan and assistant items, oldest first. */
const conversation = (prefix: string, turns: number) =>
  Array.from({ length: turns }, (_, turn) => [
    message(`${prefix}-user-${turn}`, "user_message"),
    message(`${prefix}-plan-${turn}`, "proposed_plan"),
    message(`${prefix}-assistant-${turn}`, "assistant_message"),
  ]).flat();

const idsOf = (messages: ReadonlyArray<OrchestrationV2HistoricalMessage>) =>
  new Set<string>(messages.map((item) => item.itemId));

describe("sampleSwitchSources", () => {
  it("samples both groups by priority, in conversation order, from this thread only", () => {
    const omitted = conversation("old", 8);
    const carried = conversation("new", 8);
    const outside = [
      message("old-tool", "command_execution"),
      message("old-handoff", "handoff"),
      message("old-fork-user", "user_message", otherThreadId),
    ];
    const messages = [...outside, ...omitted, ...carried];
    const sources = sampleSwitchSources({
      threadId,
      messages,
      carriedItemIds: idsOf(carried),
      omittedItemIds: new Set([...idsOf(omitted), ...idsOf(outside)]),
    });

    assert.lengthOf(sources, 12);
    // Users win their group's six slots, newest first, before any plan or reply.
    assert.deepEqual(
      sources.map(({ itemId, disposition }) => `${disposition}:${itemId}`),
      [
        ...[2, 3, 4, 5, 6, 7].map((turn) => `omitted:old-user-${turn}`),
        ...[2, 3, 4, 5, 6, 7].map((turn) => `carried:new-user-${turn}`),
      ],
    );
    assert.isTrue(sources.every((source) => source.threadId === threadId));
    assert.notInclude(JSON.stringify(sources), "SECRET");
    assert.deepEqual(Object.keys(sources[0]!).sort(), [
      "disposition",
      "itemId",
      "kind",
      "threadId",
    ]);
  });

  it("gives a small group's unused slots to the other and samples plans after user messages", () => {
    const carried = conversation("new", 6);
    const omitted = [message("old-assistant", "assistant_message")];
    const sources = sampleSwitchSources({
      threadId,
      messages: [...omitted, ...carried],
      carriedItemIds: idsOf(carried),
      omittedItemIds: idsOf(omitted),
    });

    assert.lengthOf(sources, 12);
    assert.deepEqual(
      sources.filter((source) => source.disposition === "omitted").map((source) => source.itemId),
      ["old-assistant"],
    );
    const carriedKinds = sources
      .filter((source) => source.disposition === "carried")
      .map((source) => source.kind);
    assert.lengthOf(
      carriedKinds.filter((kind) => kind === "user_message"),
      6,
    );
    assert.lengthOf(
      carriedKinds.filter((kind) => kind === "proposed_plan"),
      5,
    );
  });

  it("stays within the byte budget with long IDs and keeps both groups", () => {
    const long = "x".repeat(400);
    const carried = conversation(`new-${long}`, 4);
    const omitted = conversation(`old-${long}`, 4);
    const sources = sampleSwitchSources({
      threadId,
      messages: [...omitted, ...carried],
      carriedItemIds: idsOf(carried),
      omittedItemIds: idsOf(omitted),
    });

    assert.isAtMost(Buffer.byteLength(JSON.stringify(sources)), 2_048);
    assert.isBelow(sources.length, 12);
    assert.sameMembers(
      [...new Set(sources.map((source) => source.disposition))],
      ["carried", "omitted"],
    );
  });

  it("names no other thread's item or tool output, even when carried", () => {
    const fork = [message("fork-user", "user_message", otherThreadId)];
    assert.deepEqual(
      sampleSwitchSources({
        threadId,
        messages: [...fork, message("tool", "command_execution")],
        carriedItemIds: new Set(["fork-user", "tool"]),
        omittedItemIds: new Set(),
      }),
      [],
    );
  });
});
