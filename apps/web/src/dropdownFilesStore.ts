import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

type Folders = Readonly<Record<string, string>>;

interface DropdownFilesState {
  /** The folder last chosen on each computer, which its next Files tile starts in. */
  readonly last: Folders;
  /** The folder each drop-down tab's Files show, by the tab's key. */
  readonly shown: Folders;
}

const isFolders = (value: unknown): value is Folders =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every((folder) => typeof folder === "string");

export const useDropdownFilesStore = create<DropdownFilesState>()(
  persist((): DropdownFilesState => ({ last: {}, shown: {} }), {
    name: "weavewing_dropdown_files",
    version: 1,
    storage: createJSONStorage(() => resolveStorage(globalThis.localStorage)),
    merge: (persisted, current) => {
      const { last, shown } = (persisted ?? {}) as Partial<DropdownFilesState>;
      return {
        last: isFolders(last) ? last : current.last,
        shown: isFolders(shown) ? shown : current.shown,
      };
    },
  }),
);

export function chooseDropdownFolder(owner: ScopedThreadRef, folder: string) {
  useDropdownFilesStore.setState(({ last, shown }) => ({
    last: { ...last, [owner.environmentId]: folder },
    shown: { ...shown, [scopedThreadKey(owner)]: folder },
  }));
}

/** Starts a tab's Files in the folder last used on its computer, unless it shows one already. */
export function startDropdownFiles(owner: ScopedThreadRef) {
  useDropdownFilesStore.setState(({ last, shown }) => {
    const key = scopedThreadKey(owner);
    const folder = shown[key] ?? last[owner.environmentId];
    return folder === undefined ? {} : { shown: { ...shown, [key]: folder } };
  });
}
