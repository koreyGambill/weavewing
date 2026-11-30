import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId, type ThreadNotesSaveInput } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";

/** Mount only while the note is on screen; every open reads the file again. */
export const threadNoteGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-notes:get",
  tag: WS_METHODS.threadNotesGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

export const saveThreadNote = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-notes:save",
  tag: WS_METHODS.threadNotesSave,
});

export async function persistThreadNote(environmentId: EnvironmentId, input: ThreadNotesSaveInput) {
  const result = await runAtomCommand(
    appAtomRegistry,
    saveThreadNote,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  // The sheet may have reopened and read the old revision while this save was in flight.
  const query = threadNoteGet({ environmentId, input: { threadId: input.threadId } });
  if (appAtomRegistry.getNodes().has(query)) appAtomRegistry.refresh(query);
  return result.value;
}
