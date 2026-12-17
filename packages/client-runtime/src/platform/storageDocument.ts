import { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  type ConnectionRegistration,
  ConnectionCredential,
  ConnectionProfile,
} from "../connection/catalog.ts";
import { type ConnectionTarget, PersistedConnectionTarget } from "../connection/model.ts";
import { StoredPullRequestRoutingPermission } from "../connection/pullRequestRoutingPermissions.ts";

export const StoredConnectionCredential = Schema.Struct({
  connectionId: Schema.String,
  credential: ConnectionCredential,
});
export type StoredConnectionCredential = typeof StoredConnectionCredential.Type;

const ConnectionCatalogDocumentFields = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  targets: Schema.Array(PersistedConnectionTarget),
  profiles: Schema.Array(ConnectionProfile),
  credentials: Schema.Array(StoredConnectionCredential),
  // Pull request routing grants. The field name predates the rename and stays, so older and
  // newer clients sharing this document keep reading and revoking the same grants.
  githubRoutingPermissions: Schema.optionalKey(Schema.Array(StoredPullRequestRoutingPermission)),
  disabledEnvironmentIds: Schema.Array(EnvironmentId).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Drops routes saved for the retired T3 Connect: the relay route itself and
 * addresses learned through it, which carried no credential of their own.
 */
function withoutRetiredConnectRoutes(raw: Record<string, unknown>): Record<string, unknown> {
  const profiles = Array.isArray(raw.profiles) ? raw.profiles : [];
  const retired = new Set(
    profiles.flatMap((profile) =>
      isRecord(profile) && profile.authorization === "t3-connect" ? [profile.connectionId] : [],
    ),
  );
  return {
    ...raw,
    ...(Array.isArray(raw.targets)
      ? {
          targets: raw.targets.filter(
            (target) =>
              !isRecord(target) ||
              (target._tag !== "RelayConnectionTarget" && !retired.has(target.connectionId)),
          ),
        }
      : {}),
    ...(Array.isArray(raw.profiles)
      ? {
          profiles: profiles.filter(
            (profile) => !isRecord(profile) || !retired.has(profile.connectionId),
          ),
        }
      : {}),
  };
}

// Builds that predate tailcat reject a document whose targets or profiles hold a kind they do not
// know, and replace it with an empty one. Tailcat routes therefore live under their own key, which
// those builds ignore, so a downgrade keeps every other saved connection.
const TAILCAT_ROUTES_KEY = "tailcatRoutes";
const TAILCAT_TAGS = new Set(["TailcatConnectionTarget", "TailcatConnectionProfile"]);
const isTailcatRecord = (value: unknown) => isRecord(value) && TAILCAT_TAGS.has(String(value._tag));

/** Moves tailcat targets, with their place in the route order, and profiles under their own key. */
function separateTailcatRoutes(document: Record<string, unknown>): Record<string, unknown> {
  const targets = Array.isArray(document.targets) ? document.targets : [];
  const profiles = Array.isArray(document.profiles) ? document.profiles : [];
  const tailcatTargets = targets.flatMap((target, index) =>
    isTailcatRecord(target) ? [{ index, target }] : [],
  );
  const tailcatProfiles = profiles.filter(isTailcatRecord);
  if (tailcatTargets.length === 0 && tailcatProfiles.length === 0) return document;
  return {
    ...document,
    targets: targets.filter((target) => !isTailcatRecord(target)),
    profiles: profiles.filter((profile) => !isTailcatRecord(profile)),
    [TAILCAT_ROUTES_KEY]: { targets: tailcatTargets, profiles: tailcatProfiles },
  };
}

function restoreTailcatRoutes(raw: Record<string, unknown>): Record<string, unknown> {
  const { [TAILCAT_ROUTES_KEY]: stored, ...rest } = raw;
  if (!isRecord(stored)) return rest;
  const targets = Array.isArray(rest.targets) ? [...rest.targets] : [];
  const placed = (Array.isArray(stored.targets) ? stored.targets : [])
    .filter(isRecord)
    .toSorted((a, b) => Number(a.index) - Number(b.index));
  for (const { index, target } of placed) {
    const at = Number(index);
    targets.splice(
      Number.isInteger(at) && at >= 0 ? Math.min(at, targets.length) : targets.length,
      0,
      target,
    );
  }
  return {
    ...rest,
    targets,
    profiles: [
      ...(Array.isArray(rest.profiles) ? rest.profiles : []),
      ...(Array.isArray(stored.profiles) ? stored.profiles : []),
    ],
  };
}

export const ConnectionCatalogDocument = Schema.Record(Schema.String, Schema.Unknown).pipe(
  Schema.decodeTo(
    ConnectionCatalogDocumentFields,
    SchemaTransformation.transform<
      typeof ConnectionCatalogDocumentFields.Encoded,
      Record<string, unknown>
    >({
      decode: (raw) =>
        withoutRetiredConnectRoutes(
          restoreTailcatRoutes(raw),
        ) as typeof ConnectionCatalogDocumentFields.Encoded,
      encode: (document) => separateTailcatRoutes(document),
    }),
  ),
);
export type ConnectionCatalogDocument = typeof ConnectionCatalogDocument.Type;

export const EMPTY_CONNECTION_CATALOG_DOCUMENT: ConnectionCatalogDocument = Object.freeze({
  schemaVersion: 1,
  targets: [],
  profiles: [],
  credentials: [],
  disabledEnvironmentIds: [],
});

export function replaceCatalogValue<A>(
  values: ReadonlyArray<A>,
  key: (value: A) => string,
  next: A,
): ReadonlyArray<A> {
  const nextKey = key(next);
  return [...values.filter((value) => key(value) !== nextKey), next];
}

export function removeCatalogValue<A>(
  values: ReadonlyArray<A>,
  key: (value: A) => string,
  removedKey: string,
): ReadonlyArray<A> {
  return values.filter((value) => key(value) !== removedKey);
}

function connectionIdOf(target: ConnectionTarget): string | null {
  switch (target._tag) {
    case "PrimaryConnectionTarget":
      return null;
    case "BearerConnectionTarget":
    case "SshConnectionTarget":
    case "TailcatConnectionTarget":
      return target.connectionId;
  }
}

function routeKey(target: ConnectionTarget): string {
  return connectionIdOf(target) ?? target._tag;
}

function removeRouteMetadata(
  document: ConnectionCatalogDocument,
  removed: ReadonlyArray<ConnectionTarget>,
): ConnectionCatalogDocument {
  const connectionIds = new Set(removed.flatMap((target) => connectionIdOf(target) ?? []));
  return {
    ...document,
    profiles: document.profiles.filter((value) => !connectionIds.has(value.connectionId)),
    credentials: document.credentials.filter((value) => !connectionIds.has(value.connectionId)),
  };
}

export function catalogRoutes(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
): ReadonlyArray<PersistedConnectionTarget> {
  return document.targets.filter((target) => target.environmentId === environmentId);
}

/**
 * Records owned by a dropped route go with it; the environment keeps its
 * position in the catalog. An empty list leaves the environment's other records
 * in place; use `removeConnectionFromCatalog` to forget the environment.
 */
export function setRoutesInCatalog(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
  routes: ReadonlyArray<PersistedConnectionTarget>,
): ConnectionCatalogDocument {
  const kept = new Set(routes.map(routeKey));
  const dropped = catalogRoutes(document, environmentId).filter(
    (target) => !kept.has(routeKey(target)),
  );
  const firstIndex = document.targets.findIndex((target) => target.environmentId === environmentId);
  const others = document.targets.filter((target) => target.environmentId !== environmentId);
  const insertAt =
    firstIndex === -1
      ? others.length
      : document.targets.slice(0, firstIndex).filter((t) => t.environmentId !== environmentId)
          .length;
  return {
    ...removeRouteMetadata(document, dropped),
    targets: [...others.slice(0, insertAt), ...routes, ...others.slice(insertAt)],
  };
}

export function registerConnectionInCatalog(
  document: ConnectionCatalogDocument,
  registration: ConnectionRegistration,
  routes: ReadonlyArray<PersistedConnectionTarget> = [registration.target],
): ConnectionCatalogDocument {
  const next = setRoutesInCatalog(document, registration.target.environmentId, routes);

  return {
    ...next,
    profiles: replaceCatalogValue(
      next.profiles,
      (value) => value.connectionId,
      registration.profile,
    ),
    credentials: replaceCatalogValue(next.credentials, (value) => value.connectionId, {
      connectionId: registration.target.connectionId,
      credential: registration.credential,
    }),
  };
}

export function removeConnectionFromCatalog(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
): ConnectionCatalogDocument {
  const next = setRoutesInCatalog(document, environmentId, []);
  return {
    ...next,
    disabledEnvironmentIds: removeCatalogValue(
      next.disabledEnvironmentIds,
      (value) => value,
      environmentId,
    ),
    ...(next.githubRoutingPermissions === undefined
      ? {}
      : {
          githubRoutingPermissions: next.githubRoutingPermissions.filter(
            (permission) => permission.environmentId !== environmentId,
          ),
        }),
  };
}

export function setConnectionEnabledInCatalog(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
  enabled: boolean,
): ConnectionCatalogDocument {
  const registered = document.targets.some((target) => target.environmentId === environmentId);
  const without = removeCatalogValue(
    document.disabledEnvironmentIds,
    (value) => value,
    environmentId,
  );
  return {
    ...document,
    disabledEnvironmentIds: registered && !enabled ? [...without, environmentId] : without,
  };
}
