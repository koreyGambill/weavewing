import { DesktopSshEnvironmentTargetSchema, EnvironmentId, TailcatAddress } from "@weave/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  SshConnectionTarget,
  TailcatConnectionTarget,
  type ConnectionTarget,
} from "./model.ts";

const ConnectionProfileBase = {
  connectionId: Schema.String,
  environmentId: EnvironmentId,
  label: Schema.String,
};

export class BearerConnectionProfile extends Schema.TaggedClass<BearerConnectionProfile>()(
  "BearerConnectionProfile",
  {
    ...ConnectionProfileBase,
    httpBaseUrl: Schema.String,
    wsBaseUrl: Schema.String,
    learned: Schema.optionalKey(Schema.Literal(true)),
    /**
     * "tailscale" on a learned route the server found on its Tailscale
     * interface. A bare 100.64.0.0/10 address could belong to any VPN.
     */
    network: Schema.optionalKey(Schema.Literal("tailscale")),
  },
) {}

export class SshConnectionProfile extends Schema.TaggedClass<SshConnectionProfile>()(
  "SshConnectionProfile",
  {
    ...ConnectionProfileBase,
    target: DesktopSshEnvironmentTargetSchema,
  },
) {}

export class TailcatConnectionProfile extends Schema.TaggedClass<TailcatConnectionProfile>()(
  "TailcatConnectionProfile",
  {
    ...ConnectionProfileBase,
    /** A bearer secret: whoever holds it reaches the environment's port. Never log or show it. */
    address: TailcatAddress,
    /** Learned from the server's config; borrows the credential of the route it was learned over. */
    learned: Schema.optionalKey(Schema.Literal(true)),
  },
) {}

export const ConnectionProfile = Schema.Union([
  BearerConnectionProfile,
  SshConnectionProfile,
  TailcatConnectionProfile,
]);
export type ConnectionProfile = typeof ConnectionProfile.Type;

export interface ConnectionRoute {
  readonly target: ConnectionTarget;
  readonly profile: Option.Option<ConnectionProfile>;
}

export interface ConnectionCatalogEntry {
  readonly target: ConnectionTarget;
  readonly profile: Option.Option<ConnectionProfile>;
  readonly alternateRoutes?: ReadonlyArray<ConnectionRoute>;
  readonly enabled: boolean;
  readonly unsupportedReason?: string;
  readonly serverUpdateRequired?: boolean;
  /** Known only from an earlier start. Its saved copy is shown, and nothing connects to it. */
  readonly starting?: true;
}

export class BearerConnectionCredential extends Schema.TaggedClass<BearerConnectionCredential>()(
  "BearerConnectionCredential",
  {
    token: Schema.String,
  },
) {}

export const ConnectionCredential = Schema.Union([BearerConnectionCredential]);
export type ConnectionCredential = typeof ConnectionCredential.Type;

export class PrimaryConnectionRegistration extends Schema.TaggedClass<PrimaryConnectionRegistration>()(
  "PrimaryConnectionRegistration",
  {
    target: PrimaryConnectionTarget,
  },
) {}

export class BearerConnectionRegistration extends Schema.TaggedClass<BearerConnectionRegistration>()(
  "BearerConnectionRegistration",
  {
    target: BearerConnectionTarget,
    profile: BearerConnectionProfile,
    credential: BearerConnectionCredential,
  },
) {}

export class SshConnectionRegistration extends Schema.TaggedClass<SshConnectionRegistration>()(
  "SshConnectionRegistration",
  {
    target: SshConnectionTarget,
    profile: SshConnectionProfile,
    /** The token from pairing over SSH, which later connects reuse. */
    credential: BearerConnectionCredential,
  },
) {}

export class TailcatConnectionRegistration extends Schema.TaggedClass<TailcatConnectionRegistration>()(
  "TailcatConnectionRegistration",
  {
    target: TailcatConnectionTarget,
    profile: TailcatConnectionProfile,
    /** The token from pairing over tailcat. */
    credential: BearerConnectionCredential,
  },
) {}

export const ConnectionRegistration = Schema.Union([
  BearerConnectionRegistration,
  SshConnectionRegistration,
  TailcatConnectionRegistration,
]);
export type ConnectionRegistration = typeof ConnectionRegistration.Type;

/**
 * A local backend whose server has not answered yet, named by the identity it had at an earlier
 * start. It finds what this device saved of it and proves nothing: it carries no address and no
 * credential, and the registration that follows the server's answer replaces it.
 */
export class StartingConnectionRegistration extends Schema.TaggedClass<StartingConnectionRegistration>()(
  "StartingConnectionRegistration",
  {
    target: BearerConnectionTarget,
  },
) {}

/**
 * The primary stays on same-origin cookie auth
 * (`PrimaryConnectionRegistration`); secondary local backends live on a
 * separate loopback origin and authenticate with a bearer token minted from
 * their bootstrap credential (`BearerConnectionRegistration`).
 */
export const PlatformConnectionRegistration = Schema.Union([
  PrimaryConnectionRegistration,
  BearerConnectionRegistration,
  StartingConnectionRegistration,
]);
export type PlatformConnectionRegistration = typeof PlatformConnectionRegistration.Type;

export function connectionRegistrationCatalogEntry(
  registration: ConnectionRegistration | PlatformConnectionRegistration,
): ConnectionCatalogEntry {
  switch (registration._tag) {
    case "StartingConnectionRegistration":
      return {
        target: registration.target,
        profile: Option.none(),
        enabled: true,
        starting: true,
      };
    case "PrimaryConnectionRegistration":
      return {
        target: registration.target,
        profile: Option.none(),
        enabled: true,
      };
    case "BearerConnectionRegistration":
    case "SshConnectionRegistration":
    case "TailcatConnectionRegistration":
      return {
        target: registration.target,
        profile: Option.some(registration.profile),
        enabled: true,
      };
  }
}
