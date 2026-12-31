import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import {
  THREAD_NOTES_IMAGE_MAX_BYTES,
  type EnvironmentId,
  type ProfileId,
  type ThreadId,
} from "@weave/contracts";
import type { ThreadNote } from "@weave/contracts";
import { create } from "zustand";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import { fetchThreadNote, persistThreadNote, saveThreadNoteImage } from "../../state/threadNotes";

interface Draft {
  note: ThreadNote;
  text: string;
  includeThreadId: boolean;
  dirty: boolean;
  saving: boolean;
  error: string | null;
  /** The last save got no answer from the server, so it is sent again once the server answers. */
  unsent: boolean;
  /** The server refused the last save because of what the file holds now, so sending it again fails too. */
  conflict: boolean;
}
/** Where a cursor belongs after the text around it was replaced: beside the text it was beside. */
export function movedCursor(before: string, after: string, cursor: number) {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start += 1;
  if (cursor <= start) return cursor;
  let end = 0;
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;
  const fromEnd = before.length - cursor;
  return fromEnd <= end ? after.length - fromEnd : start;
}
/** A server that answered decided about the save; anything else means it was not reached. */
const answeredByServer = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  (error._tag === "ThreadNotesError" || error._tag === "EnvironmentAuthorizationError");
const isConflict = (error: unknown) =>
  answeredByServer(error) &&
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "conflict";
const useDrafts = create<{ entries: Record<string, Draft> }>(() => ({ entries: {} }));
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const pending = new Map<string, Promise<ThreadNote>>();
/** A thread's note, or the environment's own page: with null the first profile's. */
export type NoteOwner = ThreadId | null | { readonly profileId: ProfileId };
/** How the server is asked for an owner's note. */
export const noteInput = (owner: NoteOwner) =>
  owner === null || typeof owner === "string"
    ? { threadId: owner }
    : { threadId: null, profileId: owner.profileId };
/** Each page keeps its own unsaved text, so switching profiles never carries it to another. */
const keyFor = (environmentId: EnvironmentId, owner: NoteOwner) => {
  const { threadId, profileId } = { profileId: undefined, ...noteInput(owner) };
  return `${environmentId}:${profileId === undefined ? (threadId ?? "") : `profile:${profileId}`}`;
};
const set = (key: string, draft: Draft) =>
  useDrafts.setState((state) => ({ entries: { ...state.entries, [key]: draft } }));
export function useNoteDraft(environmentId: EnvironmentId, owner: NoteOwner) {
  return useDrafts((state) => state.entries[keyFor(environmentId, owner)]);
}
/** Returns whether the note was taken; unsaved text stays instead, unless it is discarded. */
export function receiveNote(environmentId: EnvironmentId, note: ThreadNote, discard = false) {
  const { threadId, profileId } = note;
  const key = keyFor(environmentId, profileId === undefined ? threadId : { profileId });
  const current = useDrafts.getState().entries[key];
  if (!discard && current && (current.dirty || current.saving)) return false;
  set(key, {
    note,
    text: note.text,
    includeThreadId: note.includeThreadId,
    dirty: false,
    saving: false,
    error: null,
    unsent: false,
    conflict: false,
  });
  return true;
}
export async function flushNote(
  environmentId: EnvironmentId,
  owner: NoteOwner,
): Promise<ThreadNote> {
  const key = keyFor(environmentId, owner);
  clearTimeout(timers.get(key));
  timers.delete(key);
  const active = pending.get(key);
  if (active) {
    await active;
    return flushNote(environmentId, owner);
  }
  const draft = useDrafts.getState().entries[key];
  if (!draft) throw new Error("The note is not loaded.");
  if (draft.error) throw new Error(draft.error);
  if (!draft.dirty) return draft.note;
  set(key, { ...draft, saving: true });
  const request = persistThreadNote(environmentId, {
    ...noteInput(owner),
    expectedRevision: draft.note.revision,
    text: draft.text,
    includeThreadId: draft.includeThreadId,
  });
  pending.set(key, request);
  try {
    const note = await request;
    const latest = useDrafts.getState().entries[key] ?? draft;
    const dirty = latest.text !== draft.text || latest.includeThreadId !== draft.includeThreadId;
    set(key, {
      ...latest,
      note,
      dirty,
      saving: false,
      error: null,
      unsent: false,
      conflict: false,
    });
    return note;
  } catch (error) {
    const latest = useDrafts.getState().entries[key] ?? draft;
    set(key, {
      ...latest,
      saving: false,
      unsent: !answeredByServer(error),
      conflict: isConflict(error),
      error: !answeredByServer(error)
        ? "This computer cannot be reached. Your text stays here and is saved once it is back."
        : error instanceof Error
          ? error.message
          : "Could not save the note.",
    });
    throw error;
  } finally {
    pending.delete(key);
  }
}
export function editNote(
  environmentId: EnvironmentId,
  owner: NoteOwner,
  update: { text?: string; includeThreadId?: boolean },
) {
  const key = keyFor(environmentId, owner);
  const current = useDrafts.getState().entries[key];
  if (!current) return;
  set(key, { ...current, ...update, dirty: true });
  clearTimeout(timers.get(key));
  if (!current.error)
    timers.set(
      key,
      setTimeout(() => {
        void flushNote(environmentId, owner).catch(() => {});
      }, 650),
    );
}

export async function retryNote(environmentId: EnvironmentId, owner: NoteOwner) {
  const key = keyFor(environmentId, owner);
  const draft = useDrafts.getState().entries[key];
  if (draft) set(key, { ...draft, error: null });
  return flushNote(environmentId, owner);
}

/**
 * Puts the unsaved text on the clipboard, then shows the note as it is saved. Without a copy, or
 * without an answer from the server, the unsaved text stays. Returns whether there was text to copy.
 */
export async function copyAndLoadNote(environmentId: EnvironmentId, owner: NoteOwner) {
  const draft = useDrafts.getState().entries[keyFor(environmentId, owner)];
  const copied = !!draft?.text && (await writeTextToClipboard(draft.text, "your unsaved text"));
  receiveNote(environmentId, await fetchThreadNote(environmentId, noteInput(owner)), true);
  return copied;
}

/** Sends a save again that never reached the server; call it when the server answers. */
export function resendNote(environmentId: EnvironmentId, owner: NoteOwner) {
  if (useDrafts.getState().entries[keyFor(environmentId, owner)]?.unsent)
    void retryNote(environmentId, owner).catch(() => {});
}

/**
 * Inserts on its own line where the cursor was when `prefix` preceded it, or at the end when the
 * text before the cursor changed meanwhile. Returns false when the draft now belongs to another file.
 */
export function insertNoteText(
  environmentId: EnvironmentId,
  owner: NoteOwner,
  anchor: { readonly notePath: string; readonly prefix: string },
  insertion: string,
): boolean {
  const current = useDrafts.getState().entries[keyFor(environmentId, owner)];
  if (!current || current.note.path !== anchor.notePath) return false;
  const index = current.text.startsWith(anchor.prefix) ? anchor.prefix.length : current.text.length;
  const before = current.text.slice(0, index);
  const after = current.text.slice(index);
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const trail = after.startsWith("\n") ? "" : "\n";
  editNote(environmentId, owner, { text: `${before}${lead}${insertion}${trail}${after}` });
  return true;
}

/** Appends a block to the thread's note, through the open draft when one is loaded. */
export async function appendToThreadNote(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  block: string,
): Promise<void> {
  const join = (text: string) =>
    text.trim() === "" ? `${block}\n` : `${text.trimEnd()}\n\n${block}\n`;
  const draft = useDrafts.getState().entries[keyFor(environmentId, threadId)];
  if (draft) {
    editNote(environmentId, threadId, { text: join(draft.text) });
    await flushNote(environmentId, threadId);
    return;
  }
  const note = await fetchThreadNote(environmentId, { threadId });
  const saved = await persistThreadNote(environmentId, {
    threadId,
    expectedRevision: note.revision,
    text: join(note.text),
    includeThreadId: note.includeThreadId,
  });
  receiveNote(environmentId, saved, true);
}

/** Saves one image for the note at `notePath` and returns its Markdown image link. */
export async function saveImageLink(
  environmentId: EnvironmentId,
  owner: NoteOwner,
  notePath: string,
  file: File,
): Promise<string> {
  if (file.size > THREAD_NOTES_IMAGE_MAX_BYTES)
    throw new Error("Images in notes must be 10 MB or smaller.");
  const saved = await saveThreadNoteImage(environmentId, {
    ...noteInput(owner),
    dataUrl: await readFileAsDataUrl(file),
  });
  if (saved.notePath !== notePath)
    throw new Error("The notes directory changed while the image was saving.");
  const alt = file.name.replace(/\.[^.]+$/, "").replace(/[[\]\\]/g, "") || "image";
  return `![${alt}](${saved.path})`;
}
