import type { ServerDataCounts } from "@weave/client-runtime/connection";
import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";

import {
  clearUnsentReviews,
  unsentReviewKeys,
} from "~/components/pullRequest/pullRequestReviewStore";
import { countUnsentDrafts } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentShell } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { remembersEnvironmentUse } from "./forgetEnvironment";

export interface SavedServerData extends ServerDataCounts {
  /** Whether this device keeps anything of the server, unsent or not. */
  readonly any: boolean;
}

/** Review comments live only in memory and name a project, not its server. */
function reviewKeys(environmentId: EnvironmentId): ReadonlyArray<string> {
  const { snapshot } = appAtomRegistry.get(environmentShell.stateValueAtom(environmentId));
  if (Option.isNone(snapshot)) return [];
  return unsentReviewKeys(new Set(snapshot.value.projects.map(({ id }) => id)));
}

/** Reads how much this device keeps of a server, as it is now. */
export function useSavedServerData() {
  const readSavedCopy = useAtomCommand(environmentCatalog.readSavedCopy, { reportFailure: false });
  const readSaved = async (environmentId: EnvironmentId): Promise<SavedServerData> => {
    const result = await readSavedCopy(environmentId);
    // A copy that cannot be read may still be there.
    const copy = result._tag === "Success" ? result.value : { threads: 0, any: true };
    const drafts = countUnsentDrafts(environmentId);
    const reviews = reviewKeys(environmentId).length;
    return {
      threads: copy.threads,
      unsent: { drafts, queued: 0, reviews },
      any: copy.any || drafts + reviews > 0 || remembersEnvironmentUse(environmentId),
    };
  };
  /** Call it before the deletion, which takes away what tells whose the reviews are. */
  const reviewsToClear = (environmentId: EnvironmentId) => {
    const keys = reviewKeys(environmentId);
    return () => clearUnsentReviews(keys);
  };
  return { readSaved, reviewsToClear };
}
