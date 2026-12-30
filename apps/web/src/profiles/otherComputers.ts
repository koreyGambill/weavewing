import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@weave/contracts";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { readProfiles, useProfiles } from "./profiles";
import { onlyInLabel, onlyProfileOn } from "./profiles.logic";

const onlyNow = (environmentId: EnvironmentId) =>
  onlyProfileOn(environmentId, appAtomRegistry.get(primaryEnvironmentIdAtom), readProfiles());

/** `onlyProfileOn` for the open profile: chats, arcs and automations all ask this one rule. */
export function useOnlyProfileOn() {
  const primary = useAtomValue(primaryEnvironmentIdAtom);
  const view = useProfiles();
  return (environmentId: EnvironmentId) => onlyProfileOn(environmentId, primary, view);
}

export const canUseComputer = (environmentId: EnvironmentId) => onlyNow(environmentId) === null;

/** Whether the open profile cannot start anything on this computer, and tells the user so. */
export function refuseComputer(environmentId: EnvironmentId): boolean {
  const name = onlyNow(environmentId);
  if (name === null) return false;
  toastManager.add({
    type: "info",
    id: "other-computer",
    title: onlyInLabel(name),
    description: `What starts on other computers belongs to ${name}. Choose this computer, or switch to ${name}.`,
  });
  return true;
}
