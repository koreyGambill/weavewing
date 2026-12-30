import { ThreadId, TurnItemId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { describeSwitchSample, switchSourceDetail } from "./providerSwitchSources.logic";

const threadId = ThreadId.make("thread-a");
const source = (
  itemId: string,
  kind: "user_message" | "assistant_message" | "proposed_plan",
  disposition: "carried" | "omitted",
) => ({ threadId, itemId: TurnItemId.make(itemId), kind, disposition });

describe("provider switch source review", () => {
  it("counts the sample apart from the coverage totals", () => {
    expect(
      describeSwitchSample({
        sources: [
          source("a", "user_message", "carried"),
          source("b", "assistant_message", "omitted"),
          source("c", "proposed_plan", "omitted"),
        ],
        coverage: {
          carriedMessages: 40,
          carriedToolItems: 0,
          omittedMessages: 171,
          omittedToolItems: 2_632,
          unavailableItems: 0,
        },
      }),
    ).toEqual({
      sampled: 3,
      sampledIncluded: 1,
      sampledLeftOut: 2,
      totals: "Of 211 messages, 40 included and 171 left out",
    });
  });

  it("counts a single message in the singular", () => {
    const coverage = {
      carriedMessages: 1,
      carriedToolItems: 0,
      omittedMessages: 0,
      omittedToolItems: 0,
      unavailableItems: 0,
    };
    expect(describeSwitchSample({ sources: [], coverage }).totals).toBe(
      "Of 1 message, 1 included and 0 left out",
    );
  });

  it("marks a reply without its body as unavailable", () => {
    const reply = source("reply", "assistant_message", "carried");
    const item = {
      id: reply.itemId,
      threadId,
      type: reply.kind,
      text: "",
      textOmitted: true,
    } as never;
    expect(switchSourceDetail(reply, { item })).toEqual({ state: "unavailable" });
  });

  it.each(["user_message", "assistant_message", "proposed_plan"] as const)(
    "explains a blank %s instead of opening an empty detail box",
    (type) => {
      const entry = source("blank", type, "carried");
      const item = { id: entry.itemId, threadId, type, text: "", markdown: "  " } as never;
      expect(switchSourceDetail(entry, { item })).toEqual({ state: "unavailable" });
    },
  );

  it("reads one item's text, refusing an answer for another thread or kind", () => {
    const user = source("a", "user_message", "carried");
    const item = {
      type: "user_message",
      id: user.itemId,
      threadId,
      text: "Ship the preview",
    } as never;
    expect(switchSourceDetail(user, { item })).toEqual({
      state: "ready",
      text: "Ship the preview",
    });
    expect(switchSourceDetail(user, { item: null })).toEqual({ state: "unavailable" });
    expect(
      switchSourceDetail(user, { item: { ...(item as object), threadId: "thread-b" } as never }),
    ).toEqual({ state: "mismatch" });
    expect(
      switchSourceDetail(user, {
        item: { ...(item as object), type: "assistant_message" } as never,
      }),
    ).toEqual({ state: "mismatch" });
    const plan = source("p", "proposed_plan", "omitted");
    expect(
      switchSourceDetail(plan, {
        item: { type: "proposed_plan", id: plan.itemId, threadId, markdown: "1. Plan" } as never,
      }),
    ).toEqual({ state: "ready", text: "1. Plan" });
  });
});
