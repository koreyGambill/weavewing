import {
  type AuthClientPresentationMetadata,
  type AuthSessionState,
  type DesktopSshEnvironmentBootstrap,
  type DesktopSshEnvironmentTarget,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import type { ConnectionAttemptError } from "../connection/model.ts";

export interface PreparedSshEnvironment {
  readonly bootstrap: DesktopSshEnvironmentBootstrap;
  readonly bearerToken: string;
}

export interface ProvisionedSshEnvironment extends PreparedSshEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/**
 * A random id this client keeps across launches. Environments it connects to
 * record its hash, so two environments opened from one device share an owner
 * in analytics.
 */
export class AnalyticsDevice extends Context.Reference<{
  readonly id: Effect.Effect<Option.Option<string>>;
}>("@weave/client-runtime/platform/capabilities/AnalyticsDevice", {
  defaultValue: () => ({ id: Effect.succeedNone }),
}) {}

export class ClientPresentation extends Context.Service<
  ClientPresentation,
  {
    readonly metadata: AuthClientPresentationMetadata;
  }
>()("@weave/client-runtime/platform/capabilities/ClientPresentation") {}

export class PrimaryEnvironmentAuth extends Context.Service<
  PrimaryEnvironmentAuth,
  {
    readonly bearerToken: Effect.Effect<Option.Option<string>, ConnectionAttemptError>;
  }
>()("@weave/client-runtime/platform/capabilities/PrimaryEnvironmentAuth") {}

/**
 * Opens a loopback forward to an environment's tailcat address. The desktop and iOS apps can; other
 * clients fail with an "unsupported" error, and the connection driver moves past the route.
 */
export class TailcatForwarder extends Context.Service<
  TailcatForwarder,
  {
    /** Whether this client can run tailcat; one that cannot learns no tailcat routes. */
    readonly available: boolean;
    /** A loopback base URL that reaches the environment until the scope closes. */
    readonly forward: (
      address: string,
    ) => Effect.Effect<{ readonly httpBaseUrl: string }, ConnectionAttemptError, Scope.Scope>;
  }
>()("@weave/client-runtime/platform/capabilities/TailcatForwarder") {}

export class SshEnvironmentGateway extends Context.Service<
  SshEnvironmentGateway,
  {
    /**
     * With `expectedEnvironmentId`, a server that is a different machine fails
     * before its one-time pairing credential is spent.
     */
    readonly provision: (
      target: DesktopSshEnvironmentTarget,
      expectedEnvironmentId?: EnvironmentId,
    ) => Effect.Effect<ProvisionedSshEnvironment, ConnectionAttemptError>;
    /**
     * Starts or reuses the remote server for a saved connection. Returns
     * `bearerToken`, the token this client saved from an earlier pairing, while
     * the host still accepts it with the standard scopes, and pairs again only
     * when it does not, so a reconnect adds no session on the host.
     */
    readonly prepare: (input: {
      readonly connectionId: string;
      readonly expectedEnvironmentId: EnvironmentId;
      readonly target: DesktopSshEnvironmentTarget;
      readonly bearerToken?: string;
      /**
       * Called with the expected server's address and descriptor before `bearerToken` is sent. Gives
       * that token's session where the server proved itself, so the token need not be sent for it.
       */
      readonly onReached?: (
        httpBaseUrl: string,
        descriptor: ExecutionEnvironmentDescriptor,
      ) => Effect.Effect<Option.Option<AuthSessionState>>;
    }) => Effect.Effect<PreparedSshEnvironment, ConnectionAttemptError>;
    readonly disconnect: (
      target: DesktopSshEnvironmentTarget,
    ) => Effect.Effect<void, ConnectionAttemptError>;
  }
>()("@weave/client-runtime/platform/capabilities/SshEnvironmentGateway") {}
