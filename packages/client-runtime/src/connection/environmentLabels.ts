import type { EnvironmentId } from "@weave/contracts";

import type { ConnectionCatalogEntry } from "./catalog.ts";
import { connectionCatalogDisplayPort } from "./presentation.ts";

/** What a server is told apart by from others of the same name. */
export interface NamedEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl: string | null;
  readonly entry?: ConnectionCatalogEntry | undefined;
  readonly serverConfig?:
    | { readonly keybindingsConfigPath?: string | undefined }
    | null
    | undefined;
}

export function environmentAddress(environment: NamedEnvironment) {
  if (!environment.displayUrl) return environment.environmentId;
  try {
    return new URL(environment.displayUrl).host || environment.displayUrl;
  } catch {
    return environment.displayUrl;
  }
}

/**
 * Where a server keeps its data, with the home folder as `~`. It tells a test copy from the real
 * server on one computer, and is known while the server is stopped.
 */
function environmentDataFolder({ serverConfig }: NamedEnvironment) {
  const file = serverConfig?.keybindingsConfigPath;
  if (!file) return null;
  return file
    .replace(/[\\/][^\\/]+$/, "")
    .replace(/^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/, "~");
}

const segments = (path: string) => path.split(/[\\/]/);

/** The shortest run of folders in a path that none of the others has, the last one where several do. */
function shortestDifference(path: string, others: readonly string[]) {
  const own = segments(path);
  const theirs = others.map((other) => `/${segments(other).join("/")}/`);
  for (let length = 1; length <= own.length; length += 1)
    for (let start = own.length - length; start >= 0; start -= 1) {
      const run = own.slice(start, start + length).join("/");
      if (theirs.every((other) => !other.includes(`/${run}/`))) return run;
    }
  return path;
}

/** Ever fuller identities, so same-named machines get the shortest one that differs. */
function environmentIdentities(environment: NamedEnvironment) {
  const port = environment.entry ? connectionCatalogDisplayPort(environment.entry) : null;
  const full = environment.displayUrl
    ? port === null
      ? environment.displayUrl
      : `${environment.displayUrl}:${port}`
    : environment.environmentId;
  return [
    environmentDataFolder(environment) ?? environmentAddress(environment),
    environmentAddress(environment),
    full,
    `${full} · ${environment.environmentId.slice(-8)}`,
    `${full} · ${environment.environmentId}`,
  ];
}

/** What a name adds in brackets to another server's name, such as "test copy"; empty otherwise. */
function addedToAnotherName(
  { label }: NamedEnvironment,
  environments: readonly NamedEnvironment[],
) {
  const base = environments.find((other) => label.startsWith(`${other.label} (`));
  return base === undefined ? "" : label.slice(base.label.length + 2).replace(/\)$/, "");
}

export function distinctEnvironmentLabels(
  environment: NamedEnvironment,
  environments: readonly NamedEnvironment[],
) {
  const duplicates = environments.filter(
    (other) =>
      other.environmentId !== environment.environmentId && other.label === environment.label,
  );
  const identities = environmentIdentities(environment);
  const others = duplicates.map(environmentIdentities);
  const tier = identities.findIndex((identity, index) =>
    others.every((other) => other[index] !== identity),
  );
  const secondary = duplicates.length
    ? identities[tier === -1 ? identities.length - 1 : tier]!
    : "";
  const folder = environmentDataFolder(environment);
  return {
    primary: environment.label,
    secondary,
    /** What tells it apart in as few letters as will do, for a row; empty while its name is its own. */
    short:
      secondary === ""
        ? addedToAnotherName(environment, environments)
        : secondary === folder
          ? shortestDifference(
              folder,
              duplicates.flatMap((other) => environmentDataFolder(other) ?? []),
            )
          : secondary,
  };
}

export function distinctEnvironmentLabel(
  environment: NamedEnvironment,
  environments: readonly NamedEnvironment[],
) {
  const { primary, secondary } = distinctEnvironmentLabels(environment, environments);
  return secondary ? `${primary} · ${secondary}` : primary;
}

/**
 * Each server's name for a list with little room. What tells it apart comes first, so a name that is
 * cut at its end still shows it: "test copy · Workstation".
 */
export function compactEnvironmentLabels(
  environments: readonly NamedEnvironment[],
): ReadonlyMap<EnvironmentId, string> {
  return new Map(
    environments.map((environment) => {
      const { primary, secondary, short } = distinctEnvironmentLabels(environment, environments);
      const name = secondary === "" ? primary.slice(0, -` (${short})`.length) : primary;
      return [environment.environmentId, short === "" ? primary : `${short} · ${name}`];
    }),
  );
}
