import { EnvironmentId, ProfileId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { expect, it } from "vite-plus/test";

import {
  __resetClientSettingsPersistenceForTests,
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsUpdate,
  startClientSettingsOf,
  subscribeClientSettings,
  updateClientSettings,
} from "../hooks/useSettings";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "../hooks/useTheme";
import { type PromptStashEntry, usePromptStashStore } from "../promptStashStore";
import { setOpenProfileOfWindow } from "./openProfileOfWindow";

const personal = ProfileId.make("personal");
const open = (id: string) =>
  setOpenProfileOfWindow({
    environmentId: EnvironmentId.make("local"),
    id: ProfileId.make(id),
    first: id === "work",
  });
const reload = () => {
  __resetClientSettingsPersistenceForTests();
  return ensureClientSettingsHydrated();
};
const file = () => localStorage.getItem("weave:client-settings:v1");

/** Work, with settings of its own, on a device that knows no other profile yet. */
async function asWork() {
  localStorage.clear();
  open("work");
  await reload();
  await updateClientSettings({ wordWrap: false, fontSizeCode: 17 });
  return {
    [Symbol.dispose]() {
      setOpenProfileOfWindow(null);
      localStorage.clear();
      __resetClientSettingsPersistenceForTests();
    },
  };
}

it("starts fresh with Weavewing's defaults, and copies only when asked", async () => {
  using _ = await asWork();
  await startClientSettingsOf(personal, "fresh");
  await startClientSettingsOf(ProfileId.make("garden"), "copy");
  open("personal");
  expect(getClientSettings()).toMatchObject({
    wordWrap: DEFAULT_CLIENT_SETTINGS.wordWrap,
    fontSizeCode: DEFAULT_CLIENT_SETTINGS.fontSizeCode,
  });
  open("garden");
  expect(getClientSettings()).toMatchObject({ wordWrap: false, fontSizeCode: 17 });
  // A profile starts once: a second look at it must not undo what was changed since.
  await updateClientSettings({ fontSizeCode: 12 });
  await startClientSettingsOf(ProfileId.make("garden"), "copy");
  expect(getClientSettings().fontSizeCode).toBe(12);
});

it("keeps a profile's changes out of the first one's file, also after a reload", async () => {
  using _ = await asWork();
  await startClientSettingsOf(personal, "fresh");
  const before = file();
  open("personal");
  await updateClientSettings({ fontSizeCode: 15 });
  await persistClientSettingsUpdate((current) => ({ ...current, wordWrap: true }));
  expect(file()).toBe(before);
  await reload();
  expect(getClientSettings().fontSizeCode).toBe(15);
  open("work");
  expect(getClientSettings()).toMatchObject({ wordWrap: false, fontSizeCode: 17 });
});

it("shares what belongs to the device, whichever profile changes it", async () => {
  using _ = await asWork();
  await startClientSettingsOf(personal, "fresh");
  open("personal");
  await updateClientSettings({ showNextEvent: !DEFAULT_CLIENT_SETTINGS.showNextEvent });
  await reload();
  open("work");
  expect(getClientSettings()).toMatchObject({
    showNextEvent: !DEFAULT_CLIENT_SETTINGS.showNextEvent,
    fontSizeCode: 17,
  });
});

it("saves a change for the profile it was made in, although another opens at once", async () => {
  using _ = await asWork();
  await startClientSettingsOf(personal, "fresh");
  const saved = updateClientSettings({ fontSizeCode: 16 });
  open("personal");
  await saved;
  expect(getClientSettings().fontSizeCode).toBe(DEFAULT_CLIENT_SETTINGS.fontSizeCode);
  await reload();
  open("work");
  expect(getClientSettings().fontSizeCode).toBe(16);
});

it("tells the app about a switch, and about another tab's change", async () => {
  using _ = await asWork();
  await startClientSettingsOf(personal, "fresh");
  const seen: number[] = [];
  const stop = subscribeClientSettings(() => seen.push(getClientSettings().fontSizeCode));
  open("personal");
  expect(seen).toEqual([DEFAULT_CLIENT_SETTINGS.fontSizeCode]);
  const key = "weave:client-settings:profile:personal:v1";
  localStorage.setItem(key, JSON.stringify({ fontSizeCode: 11 }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(seen.at(-1)).toBe(11);
  stop();
});

it("gives each profile a theme of its own, and shows it in the step of the switch", async () => {
  using _ = await asWork();
  const isDark = () => document.documentElement.classList.contains("dark");
  setTheme("dark");
  setAppearanceMode("dark");
  await startClientSettingsOf(ProfileId.make("garden"), "copy");
  await startClientSettingsOf(personal, "fresh");
  open("personal");
  expect(getThemeSnapshot().theme).toBe("system");
  setTheme("light");
  setAppearanceMode("light");
  expect(isDark()).toBe(false);
  open("garden");
  expect([isDark(), getThemeSnapshot().theme]).toEqual([true, "dark"]);
  open("personal");
  expect(isDark()).toBe(false);
  open("work");
  expect([isDark(), getThemeSnapshot().theme]).toEqual([true, "dark"]);
});

it("stashes prompts for the open profile, and finishes one whose images were still encoding", async () => {
  using _ = await asWork();
  await startClientSettingsOf(personal, "copy");
  const entry: PromptStashEntry = {
    id: "seats",
    createdAt: "2026-07-24T12:00:00.000Z",
    prompt: "Fix the seats",
    attachments: [],
    droppedImageNames: [],
    pendingImageCount: 1,
  };
  const stash = () => usePromptStashStore.getState();
  stash().stashEntry(entry);
  open("personal");
  expect(stash().entries).toEqual([]);
  const images = { attachments: [], droppedImageNames: ["big.png"], unreadableImageNames: [] };
  expect(stash().finalizeEntryImages("seats", images).attached).toBe(true);
  expect(stash().entries).toEqual([]);
  open("work");
  expect(stash().entries).toMatchObject([
    { prompt: "Fix the seats", droppedImageNames: ["big.png"], pendingImageCount: 0 },
  ]);
});
