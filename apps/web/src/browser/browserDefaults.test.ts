import { describe, expect, it, vi } from "vite-plus/test";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  DROPDOWN_BROWSER_PROFILE_ID,
  DROPDOWN_TERMINAL_THREAD_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@weave/contracts";

const settings = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("~/hooks/useSettings", () => ({
  getClientSettings: () => settings.current,
  useClientSettings: () => undefined,
  ensureClientSettingsHydrated: vi.fn(async () => undefined),
}));

const { getBrowserDefaults, newTabProfileId } = await import("./browserDefaults");

const withDefaultProfile = (browserDefaultProfileId: string) => {
  settings.current = {
    browserDefaultViewport: { _tag: "fill" },
    browserDefaultZoomFactor: 1,
    browserDefaultAppearance: "system",
    browserAutoShowFloatingPreview: true,
    browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    browserDefaultProfileId,
  };
  return getBrowserDefaults();
};

describe("getBrowserDefaults profile resolution", () => {
  it("refuses incognito as the default", () => {
    expect(withDefaultProfile(INCOGNITO_BROWSER_PROFILE_ID).profileId).toBe(
      DEFAULT_BROWSER_PROFILE_ID,
    );
  });
});

it("gives the drop-down's tabs a profile of their own, and a thread's the default one", () => {
  const defaults = withDefaultProfile("work");
  expect(newTabProfileId(`${DROPDOWN_TERMINAL_THREAD_ID}-2`, defaults)).toBe(
    DROPDOWN_BROWSER_PROFILE_ID,
  );
  expect(newTabProfileId("thread-1", defaults)).toBe("work");
});
