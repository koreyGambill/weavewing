import { createAuthEnvironmentAtoms } from "@weave/client-runtime/state/auth";
import { createEnvironmentCommand } from "@weave/client-runtime/state/runtime";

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
