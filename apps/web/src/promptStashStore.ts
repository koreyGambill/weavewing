import {
  ComposerContextRecord,
  EnvironmentId,
  ForwardCompatibleArray,
  ThreadId,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import {
  PersistedComposerFileAttachment,
  PersistedComposerImageAttachment,
  TrackedAnswerDraft,
} from "./composerDraftStore";
import { createMemoryStorage, type StateStorage } from "./lib/storage";
import { furtherProfileAtom } from "./profiles/openProfileOfWindow";
import { profileKeyOf } from "./profiles/profileStorage";
import { appAtomRegistry } from "./rpc/atomRegistry";

export const PROMPT_STASH_STORAGE_KEY = "weave:prompt-stash:v2";
const LEGACY_PROMPT_STASH_STORAGE_KEY = "weave:prompt-stash:v1";
const PROMPT_STASH_STORAGE_VERSION = 2;

export const MAX_STASH_ENTRIES = 20;
// Share localStorage's ~5MB quota with drafts; record oversized attachments in droppedImageNames.
export const MAX_STASH_ENTRY_ATTACHMENT_CHARS = 2_700_000;

const StashEntrySchema = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  prompt: Schema.String,
  attachments: Schema.Array(PersistedComposerImageAttachment),
  files: Schema.optionalKey(Schema.Array(PersistedComposerFileAttachment)),
  droppedImageNames: Schema.Array(Schema.String),
  unreadableImageNames: Schema.optionalKey(Schema.Array(Schema.String)),
  pendingImageCount: Schema.optionalKey(Schema.Number),
  records: Schema.optionalKey(ForwardCompatibleArray(ComposerContextRecord)),
  /** Set for an entry with answers, which only this thread can take back. */
  thread: Schema.optionalKey(Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId })),
  trackedAnswer: Schema.optionalKey(TrackedAnswerDraft),
});
export type PromptStashEntry = typeof StashEntrySchema.Type;

const PersistedPromptStashState = Schema.Struct({
  entries: Schema.Array(StashEntrySchema),
});
type PersistedPromptStashState = typeof PersistedPromptStashState.Type;

const decodePersistedPromptStashState = Schema.decodeUnknownSync(PersistedPromptStashState);

// Encoders cannot survive reload; clear orphaned counts so entries remain restorable.
function clearOrphanedPendingImages(entry: PromptStashEntry): PromptStashEntry {
  if (!entry.pendingImageCount) return entry;
  return {
    ...entry,
    pendingImageCount: 0,
    unreadableImageNames: [
      ...(entry.unreadableImageNames ?? []),
      ...Array.from(
        { length: entry.pendingImageCount },
        (_, index) => `image ${index + 1} (not saved before reload)`,
      ),
    ],
  };
}

export function partitionStashAttachments(
  attachments: ReadonlyArray<PersistedComposerImageAttachment>,
): {
  kept: PersistedComposerImageAttachment[];
  droppedNames: string[];
} {
  const kept: PersistedComposerImageAttachment[] = [];
  const droppedNames: string[] = [];
  let usedChars = 0;
  for (const attachment of attachments) {
    if (usedChars + attachment.dataUrl.length > MAX_STASH_ENTRY_ATTACHMENT_CHARS) {
      droppedNames.push(attachment.name);
      continue;
    }
    usedChars += attachment.dataUrl.length;
    kept.push(attachment);
  }
  return { kept, droppedNames };
}

// Accessing localStorage itself can throw SecurityError before get/set.
function resolveBaseStorage(): { storage: StateStorage; durable: boolean } {
  try {
    if (typeof localStorage !== "undefined") {
      return { storage: localStorage, durable: true };
    }
  } catch {}
  return { storage: createMemoryStorage(), durable: false };
}

const { storage: baseStashStorage, durable: storageIsDurable } = resolveBaseStorage();

const unpersistedFinalizedEntryIds = new Set<string>();

/** Each profile stashes its own prompts. `entries` holds the open one's. */
const openStashKey = () =>
  profileKeyOf(PROMPT_STASH_STORAGE_KEY, appAtomRegistry.get(furtherProfileAtom));
/** Where this window stashed an entry whose images are still being encoded. */
const stashKeyByEntryId = new Map<string, string>();

// Clear the composer only after a durable write; debounce cannot confirm durability.
function persistEntries(
  entries: ReadonlyArray<PromptStashEntry>,
  key = openStashKey(),
): {
  written: boolean;
  durable: boolean;
} {
  try {
    baseStashStorage.setItem(
      key,
      JSON.stringify({
        version: PROMPT_STASH_STORAGE_VERSION,
        state: { entries },
      }),
    );
    unpersistedFinalizedEntryIds.clear();
    return { written: true, durable: storageIsDurable };
  } catch (error) {
    console.error("[PROMPT-STASH] Could not persist stash (storage quota?).", error);
    return { written: false, durable: false };
  }
}

function readStoredEntries(key = openStashKey()): ReadonlyArray<PromptStashEntry> | null {
  try {
    const raw = baseStashStorage.getItem(key);
    if (typeof raw !== "string" || raw.length === 0) return null;
    const parsed: unknown = JSON.parse(raw);
    const state = (parsed as { state?: unknown } | null)?.state;
    if (!state) return null;
    return decodePersistedPromptStashState(state).entries;
  } catch {
    return null;
  }
}

function readPersistedEntries(): ReadonlyArray<PromptStashEntry> | null {
  return readStoredEntries()?.map(clearOrphanedPendingImages) ?? null;
}

/**
 * Starts each write from storage so other tabs' stashes, takes and finalized images survive.
 * Local encoding and failed finalize writes retain ownership while the stored entry exists.
 */
function latestEntries(
  memory: ReadonlyArray<PromptStashEntry>,
  key = openStashKey(),
): ReadonlyArray<PromptStashEntry> {
  const stored = readStoredEntries(key);
  if (!stored) return memory;
  const storedIds = new Set(stored.map((entry) => entry.id));
  for (const id of unpersistedFinalizedEntryIds) {
    if (!storedIds.has(id)) unpersistedFinalizedEntryIds.delete(id);
  }
  const memoryById = new Map(memory.map((entry) => [entry.id, entry]));
  return stored.map((entry) => {
    const local = memoryById.get(entry.id);
    if (
      local &&
      (local.pendingImageCount ||
        entry.pendingImageCount ||
        unpersistedFinalizedEntryIds.has(entry.id))
    ) {
      return local;
    }
    return clearOrphanedPendingImages(entry);
  });
}

/**
 * Runs one change of the stash while no other window makes one. Each store call below reads the
 * stored list again, so all of them belong in here; `change` cannot wait for anything.
 */
export async function changePromptStash<T>(change: () => T): Promise<T> {
  const { locks } = globalThis.navigator as Partial<Navigator>;
  // Browsers offer locks only over https and on this machine. Over plain http on the network, two
  // windows that change the stash at the same moment can still overwrite each other.
  if (!locks) return change();
  return await locks.request(PROMPT_STASH_STORAGE_KEY, change);
}

/** Changing calls go through `changePromptStash`. */
interface PromptStashStoreState {
  entries: ReadonlyArray<PromptStashEntry>;
  /** An entry to restore in its own thread once that is open. It stays stashed until then. */
  restoreRequest: {
    readonly entryId: string;
    readonly threadKey: string;
    readonly requestedAt: number;
  } | null;
  stashEntry: (entry: PromptStashEntry) => {
    evicted: PromptStashEntry | null;
    /** False when the write failed outright (e.g. quota); nothing was kept. */
    written: boolean;
    /** False for failed writes or in-memory fallback; the entry will not survive reload. */
    durable: boolean;
  };
  /** `entry` is null when another window took it, or when storage refused to remove it. */
  takeEntry: (entryId: string) => { entry: PromptStashEntry | null; written: boolean };
  /** attached=false means the entry disappeared while encoding, so images could not be saved. */
  finalizeEntryImages: (
    entryId: string,
    images: {
      attachments: ReadonlyArray<PersistedComposerImageAttachment>;
      droppedImageNames: ReadonlyArray<string>;
      unreadableImageNames: ReadonlyArray<string>;
    },
  ) => { attached: boolean; durable: boolean };
}

export const usePromptStashStore = create<PromptStashStoreState>()((set, get) => ({
  entries: [],
  restoreRequest: null,
  stashEntry: (entry) => {
    // Two windows can set the same interrupted edit aside, under the same id.
    const others = latestEntries(get().entries).filter((other) => other.id !== entry.id);
    const nextEntries = [entry, ...others];
    const evicted = nextEntries.length > MAX_STASH_ENTRIES ? (nextEntries.pop() ?? null) : null;
    const { written, durable } = persistEntries(nextEntries);
    // Failed writes must not duplicate the intact composer; eviction also commits only on success.
    if (!written) {
      return { evicted: null, written: false, durable: false };
    }
    if (entry.pendingImageCount) stashKeyByEntryId.set(entry.id, openStashKey());
    set(() => ({ entries: nextEntries }));
    return { evicted, written: true, durable };
  },
  takeEntry: (entryId) => {
    const entries = latestEntries(get().entries);
    const entry = entries.find((candidate) => candidate.id === entryId) ?? null;
    if (!entry) {
      set(() => ({ entries }));
      return { entry: null, written: true };
    }
    const nextEntries = entries.filter((candidate) => candidate.id !== entryId);
    if (!persistEntries(nextEntries).written) return { entry: null, written: false };
    unpersistedFinalizedEntryIds.delete(entryId);
    set(() => ({ entries: nextEntries }));
    return { entry, written: true };
  },
  finalizeEntryImages: (entryId, images) => {
    const key = stashKeyByEntryId.get(entryId) ?? openStashKey();
    stashKeyByEntryId.delete(entryId);
    // The user may have switched to another profile while the images were being encoded.
    const isOpen = key === openStashKey();
    const entries = latestEntries(isOpen ? get().entries : [], key);
    const index = entries.findIndex((candidate) => candidate.id === entryId);
    const existing = index === -1 ? undefined : entries[index];
    if (!existing) return { attached: false, durable: true };
    const nextEntries = [...entries];
    nextEntries[index] = {
      ...existing,
      attachments: images.attachments,
      droppedImageNames: images.droppedImageNames,
      unreadableImageNames: images.unreadableImageNames,
      pendingImageCount: 0,
    };
    const { written, durable } = persistEntries(nextEntries, key);
    if (!written) unpersistedFinalizedEntryIds.add(entryId);
    if (isOpen) set(() => ({ entries: nextEntries }));
    return { attached: true, durable };
  },
}));

{
  try {
    baseStashStorage.removeItem(LEGACY_PROMPT_STASH_STORAGE_KEY);
  } catch {}
  const persisted = readPersistedEntries();
  if (persisted) {
    usePromptStashStore.setState({ entries: persisted });
  }
}

appAtomRegistry.subscribe(furtherProfileAtom, () =>
  usePromptStashStore.setState({ entries: readPersistedEntries() ?? [] }),
);

export function writePromptStashStorageForTest(raw: string): void {
  baseStashStorage.setItem(PROMPT_STASH_STORAGE_KEY, raw);
  usePromptStashStore.setState({ entries: readPersistedEntries() ?? [] });
}
