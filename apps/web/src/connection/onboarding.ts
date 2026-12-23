import { ConnectionOnboarding } from "@weave/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@weave/client-runtime/state/runtime";
import type { DesktopSshEnvironmentTarget } from "@weave/contracts";
import * as Effect from "effect/Effect";

import { explainUnreachablePairing } from "./pairingFailure";
import { connectionAtomRuntime } from "./runtime";

const onboardingScheduler = createAtomCommandScheduler();

export const connectPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-pairing",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "singleFlight",
    key: (input: ConnectionOnboarding.PairingConnectionInput) => JSON.stringify(input),
  },
  execute: (input: ConnectionOnboarding.PairingConnectionInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerPairing(input)),
      Effect.catchIf(
        (error) => "reason" in error && error.reason === "network",
        (error) => Effect.flatMap(explainUnreachablePairing(input, error), Effect.fail),
      ),
    ),
});

export const connectSshEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-ssh",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "serial",
    key: (input: { readonly target: DesktopSshEnvironmentTarget }) => JSON.stringify(input.target),
  },
  execute: (input: ConnectionOnboarding.SshConnectionInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerSsh(input)),
    ),
});
