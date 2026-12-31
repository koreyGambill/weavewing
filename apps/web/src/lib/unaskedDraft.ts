import { create } from "zustand";

import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "../composerDraftStore";

interface UnaskedDraft {
  readonly draftId: DraftId | null;
}

/**
 * The draft the app opened by itself, while nothing is in it. The thread list leaves it out, as its
 * row would push the others down under the pointer a moment after a start.
 */
export const useUnaskedDraft = create<UnaskedDraft>(() => ({ draftId: null }));

let stopWatching = () => {};

/** Once the draft has something in it, it is listed for good, so deleting the text hides no row. */
export function setUnaskedDraft(draftId: DraftId | null) {
  stopWatching();
  stopWatching = () => {};
  useUnaskedDraft.setState({ draftId });
  if (draftId === null) return;
  stopWatching = useComposerDraftStore.subscribe((store) => {
    if (
      store.draftThreadsByThreadKey[draftId]?.terminalUsed ||
      composerDraftHasUserContent(store.draftsByThreadKey[draftId])
    )
      setUnaskedDraft(null);
  });
}
