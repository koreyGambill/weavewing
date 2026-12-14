import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { threadTickets } from "./threadTickets";

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("threadTickets", () => {
  it("lists checklist ticket links first, then mentioned keys once, with first mention times", () => {
    const items = [
      {
        links: [
          { type: "ticket" as const, target: "BW-2" },
          { type: "url" as const, target: "https://example.com/BW-9" },
        ],
      },
      { links: [{ type: "ticket" as const, target: "BW-2" }] },
    ];
    const messages = [
      { type: "user_message" as const, text: "Start BW-3 then BW-2", startedAt: null },
      {
        type: "assistant_message" as const,
        text: "BW-3 and BW-4 done; not XBW-5",
        startedAt: at("2026-12-01T10:00:00Z"),
      },
    ];
    expect(threadTickets(items, messages)).toEqual([
      { key: "BW-2" },
      { key: "BW-3", mentionedAt: "2026-12-01T10:00:00.000Z" },
      { key: "BW-4", mentionedAt: "2026-12-01T10:00:00.000Z" },
    ]);
  });

  it("returns nothing for a thread without tickets", () => {
    expect(threadTickets([], [{ type: "user_message", text: "no keys here" }])).toEqual([]);
  });
});
