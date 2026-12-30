import { AuthOrchestrationReadScope, WS_METHODS, type EnvironmentId } from "@weave/contracts";
import type {
  ThreadNotesGetInput,
  ThreadNotesSaveImageInput,
  ThreadNotesSaveInput,
} from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { environmentSession, sessionHasScope } from "./session";

/** Whether the environment has a page of its own that this connection may read. */
export const environmentNotesOfferedAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .environmentNotes === true &&
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationReadScope,
      ),
  ),
);

export const threadNoteGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadNotes:get",
  tag: WS_METHODS.threadNotesGet,
  staleTimeMs: 5_000,
  refreshIntervalMs: 5_000,
  idleTtlMs: 0,
});
export const threadNotesSettings = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadNotes:settings",
  tag: WS_METHODS.threadNotesSettings,
  staleTimeMs: 30_000,
  idleTtlMs: 0,
});
const get = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "threadNotes:getOnce",
  tag: WS_METHODS.threadNotesGet,
});
export async function fetchThreadNote(environmentId: EnvironmentId, input: ThreadNotesGetInput) {
  const result = await runAtomCommand(appAtomRegistry, get, { environmentId, input });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}
const save = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "threadNotes:save",
  tag: WS_METHODS.threadNotesSave,
});
export const updateThreadNotesSettings = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "threadNotes:updateSettings",
  tag: WS_METHODS.threadNotesUpdateSettings,
});
export async function persistThreadNote(environmentId: EnvironmentId, input: ThreadNotesSaveInput) {
  const result = await runAtomCommand(appAtomRegistry, save, { environmentId, input });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}
const saveImage = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "threadNotes:saveImage",
  tag: WS_METHODS.threadNotesSaveImage,
});
export async function saveThreadNoteImage(
  environmentId: EnvironmentId,
  input: ThreadNotesSaveImageInput,
) {
  const result = await runAtomCommand(appAtomRegistry, saveImage, { environmentId, input });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}
