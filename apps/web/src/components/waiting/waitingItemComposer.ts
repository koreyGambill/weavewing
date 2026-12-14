import { scopedThreadKey } from "@weave/client-runtime/environment";
import { discussesStillWaiting } from "@weave/client-runtime/state/waiting-item-references";
import type { ScopedThreadRef, ThreadWorkspace, WaitingItemContextRecord } from "@weave/contracts";

import {
  type ComposerThreadTarget,
  useComposerDraftStore,
  useComposerWaitingItems,
} from "../../composerDraftStore";

type ItemKind = WaitingItemContextRecord["itemKind"];

/** The keys of one kind's items this device's composer for the thread holds a Discuss for. */
export function useWaitingItemsInComposer(
  threadRef: ScopedThreadRef | null,
  itemKind: ItemKind,
): ReadonlySet<string> {
  const records = useComposerWaitingItems(threadRef);
  return new Set(records.flatMap((record) => (record.itemKind === itemKind ? [record.key] : [])));
}

function focusAtEnd(editor: HTMLElement) {
  editor.focus();
  // After the reference the store just appended, so the user's words follow it.
  const caret = document.createRange();
  caret.selectNodeContents(editor);
  caret.collapse(false);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(caret);
}

/** Focuses the composer in the same pane as `from`, so the user writes where the chip went. */
export function focusNearestComposer(from: HTMLElement | null) {
  requestAnimationFrame(() => {
    for (let node = from?.parentElement ?? null; node !== null; node = node.parentElement) {
      const editor = node.querySelector<HTMLElement>('[data-testid="composer-editor"]');
      if (editor) return focusAtEnd(editor);
    }
  });
}

/** Focuses `threadRef`'s own composer, whichever pane or tile shows it. */
export function focusThreadComposer(threadRef: ScopedThreadRef) {
  requestAnimationFrame(() => {
    const editor = document.querySelector<HTMLElement>(
      `[data-chat-composer-thread="${CSS.escape(scopedThreadKey(threadRef))}"] [data-testid="composer-editor"]`,
    );
    if (editor) focusAtEnd(editor);
  });
}

/** Adds an item's Discuss reference to the composer and focuses it, or takes it out again. */
export function toggleWaitingItemDiscuss(
  threadRef: ScopedThreadRef,
  record: WaitingItemContextRecord,
  from: HTMLElement | null,
) {
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(threadRef)?.waitingItems ?? [];
  const present = current.some((entry) => entry.contextId === record.contextId);
  store.setWaitingItems(
    threadRef,
    present
      ? current.filter((entry) => entry.contextId !== record.contextId)
      : [...current, record],
  );
  if (!present) focusNearestComposer(from);
}

/** Adds an item's Discuss reference to the composer unless it already holds one. */
export function addWaitingItemDiscuss(
  threadRef: ScopedThreadRef,
  record: WaitingItemContextRecord,
) {
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(threadRef)?.waitingItems ?? [];
  if (!current.some((entry) => entry.contextId === record.contextId))
    store.setWaitingItems(threadRef, [...current, record]);
}

/** Takes an item's Discuss reference out of the composer, if it holds one. */
export function removeWaitingItemDiscuss(
  threadRef: ComposerThreadTarget,
  itemKind: ItemKind,
  key: string,
) {
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(threadRef)?.waitingItems ?? [];
  const kept = current.filter((entry) => !(entry.itemKind === itemKind && entry.key === key));
  if (kept.length !== current.length) store.setWaitingItems(threadRef, kept);
}

/** Takes out the Discuss references of questions and tasks a workspace snapshot shows closed. */
export function syncWaitingItemDiscusses(
  threadRef: ScopedThreadRef,
  workspace: Pick<ThreadWorkspace, "questions" | "items">,
) {
  const store = useComposerDraftStore.getState();
  const next = discussesStillWaiting(
    store.getComposerDraft(threadRef)?.waitingItems ?? [],
    workspace,
  );
  if (next !== null) store.setWaitingItems(threadRef, next);
}

/** Takes every Discuss reference out of the composer, as when waiting cards are turned off. */
export function removeWaitingItemDiscusses(threadRef: ScopedThreadRef) {
  const store = useComposerDraftStore.getState();
  if ((store.getComposerDraft(threadRef)?.waitingItems ?? []).length > 0)
    store.setWaitingItems(threadRef, []);
}
