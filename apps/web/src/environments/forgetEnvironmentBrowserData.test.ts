import { EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  clearCookies: vi.fn(async () => undefined),
  clearCache: vi.fn(async () => undefined),
  hydrate: vi.fn<() => Promise<void>>(),
  profiles: [] as ReadonlyArray<{ id: string; name: string }>,
}));
vi.mock("../components/preview/previewBridge", () => ({ previewBridge: state }));
vi.mock("../hooks/useSettings", () => ({
  ensureClientSettingsHydrated: state.hydrate,
  getClientSettings: () => ({ browserProfiles: state.profiles }),
}));

import { forgetEnvironmentBrowserData } from "./forgetEnvironmentBrowserData";

const office = EnvironmentId.make("office");

it("waits for the settings, which name the user's own browser profiles", async () => {
  state.hydrate.mockImplementation(async () => {
    state.profiles = [{ id: "work", name: "Work" }];
  });
  await forgetEnvironmentBrowserData(office);
  expect(state.clearCookies).toHaveBeenCalledWith(office, "work");
  expect(state.clearCache).toHaveBeenCalledWith(office, "work");
});

it("fails without touching anything when the settings cannot be read", async () => {
  state.clearCookies.mockClear();
  state.hydrate.mockRejectedValue(new Error("Unreadable settings."));
  await expect(forgetEnvironmentBrowserData(office)).rejects.toThrow("Unreadable settings.");
  expect(state.clearCookies).not.toHaveBeenCalled();
});
