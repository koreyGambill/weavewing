import { isDropdownTerminalThreadId, type ScopedThreadRef } from "@weave/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { resolveThreadDetailRef, useQuietThreadShell } from "./entities";

/**
 * The thread, or null when the server has no such thread to answer for: while it is only a draft,
 * and for a drop-down tab, which keeps its tiles under an id of its own.
 */
export function useStartedThreadRef(ref: ScopedThreadRef | null): ScopedThreadRef | null {
  const shellExists = useQuietThreadShell(ref) !== null;
  const isDraft = useComposerDraftStore(
    (store) => ref !== null && store.getDraftThreadByRef(ref) !== null,
  );
  if (ref !== null && isDropdownTerminalThreadId(ref.threadId)) return null;
  return resolveThreadDetailRef(ref, { shellExists, waitForShell: isDraft });
}
