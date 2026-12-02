import { createAuthEnvironmentAtoms } from "@t3tools/client-runtime/state/auth";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { issuePairingCode } from "./pairing-code-request";
import { revokeOtherClientsOnTransport } from "./revoke-other-clients-request";

export const authEnvironment = {
  ...createAuthEnvironmentAtoms(connectionAtomRuntime),
  revokeOtherClients: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:server:auth-revoke-other-clients",
    execute: revokeOtherClientsOnTransport,
  }),
  createPairingCredential: createEnvironmentCommand(connectionAtomRuntime, {
    label: "environment-data:server:auth-create-pairing-credential",
    execute: issuePairingCode,
  }),
};
