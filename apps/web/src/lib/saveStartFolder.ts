import { scratchWorkspaceStatus } from "@weave/client-runtime/operations/projects";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { ScopedProjectRef } from "@weave/contracts";

import { updateClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { waitForAtomValue } from "../state/waitForAtomValue";
import { defaultPlaceUpdate } from "./defaultPlace.logic";

const ANSWER_WAIT_MS = 5_000;

/**
 * Makes a folder that exists the one for new threads. Its computer keeps it, so every device uses it.
 * Where the user may not change that, or the computer refuses the folder, such as a Git checkout, this
 * device alone keeps it. Says whether its computer keeps it.
 */
export async function saveStartFolder(input: {
  readonly projectRef: ScopedProjectRef;
  readonly folder: string;
  /** The user picked the computer too, rather than having only one. */
  readonly choseComputer: boolean;
}): Promise<boolean> {
  const { projectRef, folder } = input;
  const { environmentId } = projectRef;
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const save = (scratchStartDirectory: string) =>
    runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { scratchStartDirectory } } },
      { label: "default folder update", reportFailure: false },
    );
  const before = appAtomRegistry.get(configAtom)?.settings.scratchStartDirectory;
  const maySave = appAtomRegistry.get(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  if (before !== undefined && maySave) {
    const saved = await save(folder);
    // The computer says with its settings which folder it uses now, or that it refuses this one.
    const isUsed =
      saved._tag === "Success" &&
      (await waitForAtomValue({
        registry: appAtomRegistry,
        atom: configAtom,
        predicate: (config) =>
          config?.settings.scratchStartDirectory === folder &&
          ["in-use", "refused"].includes(scratchWorkspaceStatus(config) ?? ""),
        timeoutMs: ANSWER_WAIT_MS,
      })) &&
      scratchWorkspaceStatus(appAtomRegistry.get(configAtom)) === "in-use";
    if (isUsed) {
      if (input.choseComputer)
        await updateClientSettings({ preferredEnvironmentId: environmentId, defaultProject: null });
      return true;
    }
    if (saved._tag === "Success") await save(before);
  }
  await updateClientSettings(defaultPlaceUpdate({ projectRef, isScratch: false }));
  return false;
}
