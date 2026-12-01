import type { ListItem, ThreadListUpdateInput } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import {
  checklistDraftBlocked,
  checklistDraftChange,
  classifyChecklistError,
  type ChecklistDraftFields,
  type ChecklistDraftTarget,
  type ChecklistSaveError,
} from "./checklist.logic";

/** An unsaved new or edited checklist item, kept in memory until saved or discarded. */
export interface ChecklistDraft extends ChecklistDraftFields {
  readonly target: ChecklistDraftTarget;
  readonly saving: boolean;
  readonly error: ChecklistSaveError | null;
}

// Keyed by environment and thread, so a draft outlives the sheet and thread navigation.
const drafts = new Map<string, ChecklistDraft>();
const listeners = new Set<() => void>();

function write(key: string, draft: ChecklistDraft | null) {
  if (draft === null) drafts.delete(key);
  else drafts.set(key, draft);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readChecklistDraft(key: string): ChecklistDraft | null {
  return drafts.get(key) ?? null;
}

export function useChecklistDraft(key: string): ChecklistDraft | null {
  return useSyncExternalStore(subscribe, () => readChecklistDraft(key));
}

/** Starts a draft for `target`; a thread holds one draft, and an existing one is kept as is. */
export function startChecklistDraft(key: string, target: ChecklistDraftTarget) {
  if (drafts.has(key)) return;
  const fields: ChecklistDraftFields =
    target.kind === "edit"
      ? { text: target.item.text, details: target.item.details, owner: target.item.owner }
      : { text: "", details: "", owner: target.parent?.owner ?? "you" };
  write(key, { target, ...fields, saving: false, error: null });
}

export function editChecklistDraft(key: string, fields: Partial<ChecklistDraftFields>) {
  const draft = drafts.get(key);
  if (!draft || draft.saving) return;
  write(key, { ...draft, ...fields });
}

export function discardChecklistDraft(key: string) {
  if (drafts.has(key)) write(key, null);
}

export function checklistDraftChanged(draft: ChecklistDraft): boolean {
  if (draft.target.kind === "add") return draft.text.trim() !== "" || draft.details.trim() !== "";
  return checklistDraftChange(draft.target, draft) !== null;
}

/** True when the draft holds a change the server would accept as item text. */
export function checklistDraftSavable(draft: ChecklistDraft): boolean {
  return draft.text.trim() !== "" && checklistDraftChange(draft.target, draft) !== null;
}

/**
 * Saves the draft against the latest checklist the sheet holds. A draft whose item changed
 * elsewhere is refused without a request; a refusal or failure keeps the draft with its reason,
 * and an outcome that arrives after the draft was discarded or restarted changes nothing.
 */
export async function saveChecklistDraft<A>(
  key: string,
  latest: { readonly revision: number; readonly items: ReadonlyArray<ListItem> },
  persist: (input: Omit<ThreadListUpdateInput, "threadId">) => Promise<A>,
): Promise<A | null> {
  const draft = drafts.get(key);
  if (!draft || draft.saving || latest.revision < (draft.error?.retryAtRevision ?? 0)) return null;
  const blocked = checklistDraftBlocked(draft.target, latest.items);
  if (blocked !== null) {
    write(key, { ...draft, error: { kind: "conflict", message: blocked } });
    return null;
  }
  const change = draft.text.trim() === "" ? null : checklistDraftChange(draft.target, draft);
  if (change === null) return null;
  const saving: ChecklistDraft = { ...draft, saving: true, error: null };
  write(key, saving);
  try {
    const result = await persist({ expectedRevision: latest.revision, changes: [change] });
    if (drafts.get(key) === saving) write(key, null);
    return result;
  } catch (cause) {
    if (drafts.get(key) === saving)
      write(key, {
        ...draft,
        saving: false,
        error: classifyChecklistError(cause, latest.revision),
      });
    return null;
  }
}
