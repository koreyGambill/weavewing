import { createAuthEnvironmentAtoms } from "@t3tools/client-runtime/state/auth";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { revokeOtherClientsOnTransport } from "./revoke-other-clients-request";

export const authEnvironment = {
  ...createAuthEnvironmentAtoms(connectionAtomRuntime),
  revokeOtherClients: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:server:auth-revoke-other-clients",
    execute: revokeOtherClientsOnTransport,
  }),
};
