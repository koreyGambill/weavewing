import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "./atom-registry";
import { readEnvironmentScope } from "./session";
import { threadEnvironment } from "./threads";
import {
  releaseComposerDraftRuntimeMode,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

/** Saves an existing thread's access level at once, so every device shows it. */
export function selectThreadRuntimeMode(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  runtimeMode: RuntimeMode,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  updateComposerDraftSettings(threadKey, { runtimeMode });
  if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) return;
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setRuntimeMode,
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runtimeMode, createdAt: new Date().toISOString() },
    },
    { label: "change access level", reportFailure: true, reportDefect: true },
  ).then((result) => {
    // Released on any reply, so the thread's own mode shows and a later send cannot resend it.
    releaseComposerDraftRuntimeMode(threadKey, runtimeMode);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not change the access level",
        `The thread keeps its access level. ${error instanceof Error ? error.message : "Try again."}`,
      );
    }
  });
}
