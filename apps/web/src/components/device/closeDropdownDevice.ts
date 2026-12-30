import {
  AuthOrchestrationOperateScope,
  isDropdownTerminalThreadId,
  type DeviceCloseInput,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@weave/contracts";

import type { RightPanelSurface } from "~/rightPanelStore";
import { readEnvironmentScope } from "~/state/session";

/**
 * Lets go of a drop-down tile's device and leaves it running. A chat keeps its device for its
 * agent; a drop-down tab has none, so its device goes with the tile.
 */
export function closeDropdownDevice(
  closeDevice: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: DeviceCloseInput;
  }) => Promise<unknown>,
  { environmentId, threadId }: ScopedThreadRef,
  surface: RightPanelSurface,
) {
  if (
    surface.kind !== "device" ||
    !surface.target ||
    !isDropdownTerminalThreadId(threadId) ||
    !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
  )
    return;
  const { hostId, deviceId } = surface.target;
  void closeDevice({ environmentId, input: { threadId, hostId, deviceId } });
}
