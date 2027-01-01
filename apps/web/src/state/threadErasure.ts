import type { EnvironmentId } from "@weave/contracts";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "./server";

/** Whether this computer erases the messages of a deleted thread; an older one only hides them. */
export const erasesThreads = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
    .threadErasure === true;
