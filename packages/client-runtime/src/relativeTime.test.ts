import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { messageAge } from "./relativeTime.ts";

it("says how long ago a message came until its date says more", () => {
  const now = Date.UTC(2026, 11, 29, 12);
  const ago = (minutes: number) =>
    messageAge(DateTime.formatIso(DateTime.makeUnsafe(now - minutes * 60_000)), now);
  const day = 24 * 60;
  expect([-5, 0, 12, 23 * 60, 5 * day, 28 * day - 1].map(ago)).toEqual([
    "just now",
    "just now",
    "12m ago",
    "23h ago",
    "5d ago",
    "27d ago",
  ]);
  expect(ago(28 * day)).toBeNull();
  expect(messageAge("no date", now)).toBeNull();
});
