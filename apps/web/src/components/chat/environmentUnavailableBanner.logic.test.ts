import { describe, expect, it } from "vite-plus/test";

import { environmentUnavailableBanner } from "./environmentUnavailableBanner.logic";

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

  it("offers nothing to retry while a machine starts", () => {
    expect(environmentUnavailableBanner("WSL", "connecting", true)).toMatchObject({
      title: "WSL is starting",
      action: null,
    });
  });
});
