import { EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import type { Preferences } from "../persistence/mobile-preferences";

const phone = vi.hoisted(() => ({
  preferences: {} as object,
  stuck: new Set<string>(),
}));
vi.mock("../persistence/imperative", () => ({
  loadPreferences: async () => phone.preferences,
  updatePreferences: async (change: (preferences: Preferences) => Partial<Preferences>) => {
    phone.preferences = { ...phone.preferences, ...change(phone.preferences) };
  },
}));
vi.mock("./use-composer-drafts", () => ({
  releaseUnusedComposerAttachmentFiles: async (
    attachments: ReadonlyArray<{ readonly fileUri: string }>,
  ) => attachments.map(({ fileUri }) => fileUri).filter((fileUri) => phone.stuck.has(fileUri)),
}));

import { hasUndeletedAttachmentFiles, settleAttachmentFiles } from "./undeleted-attachment-files";

const office = EnvironmentId.make("office");

it("remembers a file it could not delete until a later clean-up deletes it", async () => {
  await settleAttachmentFiles(office, []);
  expect(phone.preferences).toEqual({});

  phone.stuck.add("file:///stuck.pdf");
  await expect(settleAttachmentFiles(office, ["file:///stuck.pdf"])).rejects.toThrow();
  // The next start has no drafts or messages left to name the file.
  await expect(settleAttachmentFiles(office, [])).rejects.toThrow();
  expect(await hasUndeletedAttachmentFiles(office)).toBe(true);

  phone.stuck.clear();
  await settleAttachmentFiles(office, []);
  expect(await hasUndeletedAttachmentFiles(office)).toBe(false);
});
