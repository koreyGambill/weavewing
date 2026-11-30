import { describe, expect, it } from "vite-plus/test";

import { mobileApplicationActiveWakeup } from "./app-state-wakeups";

describe("mobile connection wakeups", () => {
  it("probes only after the app returns from background", () => {
    expect(mobileApplicationActiveWakeup(null, 12_000)).toBeNull();
    expect(mobileApplicationActiveWakeup(5_000, 14_999)).toBe("application-active-probe");
    expect(mobileApplicationActiveWakeup(5_000, 15_000)).toBe("application-active-long");
  });
});
