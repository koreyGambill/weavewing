import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { WS_METHODS, type ScopedThreadRef } from "@weave/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useReadScopedQuery } from "./read-scoped-query";

const readFlagSource = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:flag:source",
  tag: WS_METHODS.threadFlagSource,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

/** Where a flag points now, read only while its card is open. */
export function useThreadFlagSource(ref: ScopedThreadRef, id: string) {
  return useReadScopedQuery(ref.environmentId, () =>
    readFlagSource({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, id, acceptCopy: true },
    }),
  );
}

/** Got it, undo, dismiss and restore: they change only the flag, so no turn starts. */
export const threadUpdateFlag = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:flag:update",
  tag: WS_METHODS.threadUpdateFlag,
});
