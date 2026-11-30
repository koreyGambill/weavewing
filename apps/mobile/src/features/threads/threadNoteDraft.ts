import type { ThreadNote, ThreadNotesSaveInput } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export type NoteSaveError = {
  readonly kind: "conflict" | "denied" | "failed";
  readonly message: string;
};

/** An unsaved edit of one thread's note, kept in memory until saved or discarded. */
export interface NoteDraft {
  /** The note as loaded when editing began; its revision and metadata are what a save sends. */
  readonly base: ThreadNote;
  readonly text: string;
  readonly saving: boolean;
  readonly error: NoteSaveError | null;
}

// Keyed by environment and thread, so drafts outlive the sheet and thread navigation.
const drafts = new Map<string, NoteDraft>();
const listeners = new Set<() => void>();

function write(key: string, draft: NoteDraft | null) {
  if (draft === null) drafts.delete(key);
  else drafts.set(key, draft);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readNoteDraft(key: string): NoteDraft | null {
  return drafts.get(key) ?? null;
}

export function useNoteDraft(key: string): NoteDraft | null {
  return useSyncExternalStore(subscribe, () => readNoteDraft(key));
}

/** Starts editing from `note`; an existing draft for the thread is kept as is. */
export function startNoteDraft(key: string, note: ThreadNote) {
  if (drafts.has(key)) return;
  write(key, { base: note, text: note.text, saving: false, error: null });
}

export function editNoteDraft(key: string, text: string) {
  const draft = drafts.get(key);
  if (!draft || draft.saving) return;
  write(key, { ...draft, text });
}

export function discardNoteDraft(key: string) {
  if (drafts.has(key)) write(key, null);
}

export function noteDraftChanged(draft: NoteDraft): boolean {
  return draft.text !== draft.base.text;
}

/** True when the server holds a revision this draft was not based on, so saving must not proceed. */
export function noteDraftConflicts(draft: NoteDraft, latest: ThreadNote | null): boolean {
  if (draft.error?.kind === "conflict") return true;
  return (
    !draft.saving &&
    latest !== null &&
    (latest.revision !== draft.base.revision || latest.path !== draft.base.path)
  );
}

function classify(cause: unknown): NoteSaveError {
  const tag = typeof cause === "object" && cause !== null && "_tag" in cause ? cause._tag : null;
  const message =
    cause instanceof Error && cause.message.trim() !== ""
      ? cause.message
      : "Could not save the note.";
  if (tag === "ThreadNotesError" && (cause as { code?: unknown }).code === "conflict")
    return { kind: "conflict", message };
  if (tag === "EnvironmentAuthorizationError") return { kind: "denied", message };
  return { kind: "failed", message };
}

/**
 * Saves the draft against the revision it started from, keeping its `includeThreadId`. A conflict,
 * denial or failure keeps the draft; an outcome that arrives after the draft was discarded or
 * restarted changes nothing.
 */
export async function saveNoteDraft(
  key: string,
  persist: (input: ThreadNotesSaveInput) => Promise<ThreadNote>,
): Promise<ThreadNote | null> {
  const draft = drafts.get(key);
  if (!draft || draft.saving || draft.error?.kind === "conflict") return null;
  const saving: NoteDraft = { ...draft, saving: true, error: null };
  write(key, saving);
  try {
    const note = await persist({
      threadId: draft.base.threadId,
      expectedRevision: draft.base.revision,
      text: draft.text,
      includeThreadId: draft.base.includeThreadId,
    });
    if (drafts.get(key) !== saving) return null;
    write(key, null);
    return note;
  } catch (cause) {
    if (drafts.get(key) === saving) write(key, { ...draft, saving: false, error: classify(cause) });
    return null;
  }
}
