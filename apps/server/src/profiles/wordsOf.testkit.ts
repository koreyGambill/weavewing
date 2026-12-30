import type { OrchestrationV2ServerCommand } from "@weave/contracts";

import type { DispatchedCommand } from "./wordsOf.ts";

/**
 * For tests that send any command, also in the server's name, without saying whose words it holds.
 * Such a message is only refused once there is a second profile.
 */
export const unattributed = (command: OrchestrationV2ServerCommand) => command as DispatchedCommand;
