import { describe, expect, it } from "vite-plus/test";

import {
  environmentMissingBanner,
  environmentUnavailableBanner,
} from "./environmentUnavailableBanner.logic";

describe("environmentUnavailableBanner", () => {
  it.each([
    [
      "session-expired",
      {
        variant: "error",
        title: "Session with Laptop expired",
        description: "Pair this device again to reconnect.",
        action: "pair-again",
      },
    ],
    [
      "access-removed",
      {
        variant: "error",
        title: "This device's access to Laptop was removed",
        description: "Pair it again with a new code to reconnect.",
        action: "pair-again",
      },
    ],
    [
      "error",
      { variant: "error", title: "Laptop is offline", description: null, action: "reconnect" },
    ],
    [
      "reconnecting",
      { variant: "warning", title: "Laptop is reconnecting", description: null, action: "retry" },
    ],
    [
      "connecting",
      { variant: "warning", title: "Connecting to Laptop", description: null, action: null },
    ],
  ] as const)("presents %s", (phase, expected) => {
    expect(environmentUnavailableBanner("Laptop", phase)).toEqual(expected);
  });

  it.each([
    [true, "Keep the app open, and messages go out once it's ready."],
    [false, "This thread loads when it's ready."],
  ])(
    "says what a starting machine's thread can do, messages loaded: %s",
    (messagesLoaded, description) => {
      expect(environmentUnavailableBanner("WSL", "connecting", { messagesLoaded })).toEqual({
        variant: "warning",
        title: "WSL is starting",
        description,
        action: null,
      });
    },
  );
});

it("does not speak of a saved copy that a missing machine's thread does not have", () => {
  expect(environmentMissingBanner("WSL", true).description).toMatch(/saved copy/);
  expect(environmentMissingBanner("WSL", false).description).toBe(
    "This thread loads when it's back.",
  );
});
