import { discussesStillWaiting } from "@t3tools/client-runtime/state/waiting-item-references";
import type {
  ComposerContextRecord,
  OrchestrationMessageContext,
  ThreadWorkspace,
  WaitingItemContextRecord,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";

import {
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  setComposerDraftText,
  useComposerDraft,
} from "../../../state/use-composer-drafts";
import { withoutContextReferences } from "../questions/questionComposerDraft";

type ItemKind = WaitingItemContextRecord["itemKind"];

const isWaitingItem = (record: ComposerContextRecord): record is WaitingItemContextRecord =>
  record.kind === "waiting-item" && "itemKind" in record;

/** The Discuss references a draft's text cites, in context order. */
export function draftWaitingItemDiscusses(draft: {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}): ReadonlyArray<WaitingItemContextRecord> {
  if (draft.context === undefined) return [];
  const cited = new Set(collectComposerContextReferences(draft.text).map((r) => r.contextId));
  return draft.context.records.filter(
    (record): record is WaitingItemContextRecord =>
      isWaitingItem(record) && cited.has(record.contextId),
  );
}

/** The keys of one kind's items whose Discuss reference the composer draft holds. */
export function useWaitingItemKeysInComposer(
  draftKey: string | null,
  itemKind: ItemKind,
): ReadonlySet<string> {
  const draft = useComposerDraft(draftKey);
  return new Set(
    draftWaitingItemDiscusses(draft).flatMap((record) =>
      record.itemKind === itemKind ? [record.key] : [],
    ),
  );
}

/**
 * Appends the item's Discuss reference to the draft, or leaves a draft that already cites it
 * alone; false when the draft has no room for another reference.
 */
export function addWaitingItemDiscuss(draftKey: string, record: WaitingItemContextRecord): boolean {
  const draft = getComposerDraftSnapshot(draftKey);
  if (draftWaitingItemDiscusses(draft).some((entry) => entry.contextId === record.contextId))
    return true;
  return insertComposerDraftContext(
    draftKey,
    { text: formatComposerContextReference(record), context: { version: 1, records: [record] } },
    { text: draft.text, start: draft.text.length, end: draft.text.length },
  );
}

/** Takes the matching Discuss references out of the draft's text, which drops their records. */
function dropDiscusses(draftKey: string, drop: (record: WaitingItemContextRecord) => boolean) {
  const draft = getComposerDraftSnapshot(draftKey);
  const dropped = new Set(
    draftWaitingItemDiscusses(draft).flatMap((record) => (drop(record) ? [record.contextId] : [])),
  );
  if (dropped.size > 0)
    setComposerDraftText(draftKey, withoutContextReferences(draft.text, dropped));
}

/** Takes the item's Discuss reference out of the draft, if it holds one. */
export function removeWaitingItemDiscuss(draftKey: string, itemKind: ItemKind, key: string) {
  dropDiscusses(draftKey, (record) => record.itemKind === itemKind && record.key === key);
}

/** Takes out the Discuss references of questions and tasks a workspace snapshot shows closed. */
export function syncWaitingItemDiscusses(
  draftKey: string,
  workspace: Pick<ThreadWorkspace, "questions" | "items">,
) {
  const cited = draftWaitingItemDiscusses(getComposerDraftSnapshot(draftKey));
  const kept = discussesStillWaiting(cited, workspace);
  if (kept === null) return;
  const keptIds = new Set(kept.map((record) => record.contextId));
  dropDiscusses(draftKey, (record) => !keptIds.has(record.contextId));
}

/** Takes every Discuss reference of one kind out of the draft. */
export function removeWaitingItemDiscusses(draftKey: string, itemKind: ItemKind) {
  dropDiscusses(draftKey, (record) => record.itemKind === itemKind);
}
