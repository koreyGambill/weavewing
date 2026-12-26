import type { ScopedThreadRef } from "@weave/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { resolveThreadDetailRef, useQuietThreadShell } from "./entities";

/** The thread, or null while it is only a draft: the server has no such thread to answer for. */
export function useStartedThreadRef(ref: ScopedThreadRef | null): ScopedThreadRef | null {
  const shellExists = useQuietThreadShell(ref) !== null;
  const isDraft = useComposerDraftStore(
    (store) => ref !== null && store.getDraftThreadByRef(ref) !== null,
  );
  return resolveThreadDetailRef(ref, { shellExists, waitForShell: isDraft });
}
