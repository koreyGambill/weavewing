import type { EnvironmentId } from "@weave/contracts";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { readProfiles } from "./profiles";
import { onlyInLabel, onlyProfileOn } from "./profiles.logic";

const onlyNow = (environmentId: EnvironmentId) =>
  onlyProfileOn(environmentId, appAtomRegistry.get(primaryEnvironmentIdAtom), readProfiles());

export const canUseComputer = (environmentId: EnvironmentId) => onlyNow(environmentId) === null;

/** Whether the open profile cannot start a thread on this computer, and tells the user so. */
export function refuseComputer(environmentId: EnvironmentId): boolean {
  const name = onlyNow(environmentId);
  if (name === null) return false;
  toastManager.add({
    type: "info",
    id: "other-computer",
    title: onlyInLabel(name),
    description: `Threads on other computers belong to ${name}. Choose this computer, or switch to ${name}.`,
  });
  return true;
}
