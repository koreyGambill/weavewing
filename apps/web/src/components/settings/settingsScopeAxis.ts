import { connectionCatalogDisplayPort } from "@weave/client-runtime/connection";
import { fileBasename } from "@weave/shared/path";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { EnvironmentPresentation } from "../../state/environments";
import type { ResolvedSettingsScope, SettingsScopeSearch } from "./settingsScope";

type ScopeCheckout = SidebarProjectSnapshot["memberProjects"][number];
type ScopeEnvironment = Pick<EnvironmentPresentation, "environmentId" | "label" | "displayUrl"> &
  Partial<Pick<EnvironmentPresentation, "entry">> & {
    readonly serverConfig?: {
      readonly keybindingsConfigPath?: string | undefined;
    } | null;
  };

export function settingsScopeEnvironmentAddress(environment: ScopeEnvironment) {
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
function environmentDataFolder({ serverConfig }: ScopeEnvironment) {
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
function environmentIdentities(environment: ScopeEnvironment) {
  const port = environment.entry ? connectionCatalogDisplayPort(environment.entry) : null;
  const full = environment.displayUrl
    ? port === null
      ? environment.displayUrl
      : `${environment.displayUrl}:${port}`
    : environment.environmentId;
  return [
    environmentDataFolder(environment) ?? settingsScopeEnvironmentAddress(environment),
    settingsScopeEnvironmentAddress(environment),
    full,
    `${full} · ${environment.environmentId.slice(-8)}`,
    `${full} · ${environment.environmentId}`,
  ];
}

/** What a name adds in brackets to another server's name, such as "test copy"; empty otherwise. */
function addedToAnotherName(
  { label }: ScopeEnvironment,
  environments: readonly ScopeEnvironment[],
) {
  const base = environments.find((other) => label.startsWith(`${other.label} (`));
  return base === undefined ? "" : label.slice(base.label.length + 2).replace(/\)$/, "");
}

export function settingsScopeEnvironmentLabels(
  environment: ScopeEnvironment,
  environments: readonly ScopeEnvironment[],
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

export function settingsScopeEnvironmentLabel(
  environment: ScopeEnvironment,
  environments: readonly ScopeEnvironment[],
) {
  const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
  return secondary ? `${primary} · ${secondary}` : primary;
}

export function settingsScopeProjectMachines(
  group: SidebarProjectSnapshot,
  environments: readonly ScopeEnvironment[],
  includeAddresses = false,
) {
  const machines = group.memberProjects.map((member) => {
    const environment = environments.find((entry) => entry.environmentId === member.environmentId);
    if (!environment) return member.environmentLabel ?? member.environmentId;
    const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
    const address =
      secondary || (includeAddresses ? settingsScopeEnvironmentAddress(environment) : "");
    return includeAddresses || address ? `${primary} · ${address}` : primary;
  });
  return Array.from(new Set(machines));
}

export const ALL_ENVIRONMENTS_VALUE = "all";
export const ALL_PROJECTS_VALUE = "all";
export const ALL_CHECKOUTS_VALUE = "all";

export function environmentAxisValue(
  search: SettingsScopeSearch,
  resolvedEnvironmentId?: string | null,
): string {
  return search.machine ?? resolvedEnvironmentId ?? ALL_ENVIRONMENTS_VALUE;
}

export function projectAxisValue(search: SettingsScopeSearch): string {
  return search.project ?? ALL_PROJECTS_VALUE;
}

export function projectScopeMenuGroups(
  groups: readonly SidebarProjectSnapshot[],
  search: Pick<SettingsScopeSearch, "machine">,
) {
  const { machine } = search;
  if (machine === undefined) return groups;
  return groups.filter((group) =>
    group.memberProjects.some((member) => member.environmentId === machine),
  );
}

export function selectEnvironmentAxis(
  search: SettingsScopeSearch,
  value: string,
): SettingsScopeSearch {
  const next: SettingsScopeSearch = {};
  if (search.project) next.project = search.project;
  if (value !== ALL_ENVIRONMENTS_VALUE) next.machine = value;
  return next;
}

export function selectProjectAxis(search: SettingsScopeSearch, value: string): SettingsScopeSearch {
  const next: SettingsScopeSearch = {};
  if (value !== ALL_PROJECTS_VALUE) next.project = value;
  if (search.machine) next.machine = search.machine;
  return next;
}

/** Empty unless the selection spans several checkouts of one environment, which only this axis can split. */
export function settingsScopeCheckoutChoices(
  group: SidebarProjectSnapshot,
  search: Pick<SettingsScopeSearch, "machine" | "checkout">,
): readonly ScopeCheckout[] {
  const selected = group.memberProjects.find(
    (member) => member.physicalProjectKey === search.checkout,
  );
  const environmentId = search.machine ?? selected?.environmentId;
  const members =
    environmentId === undefined
      ? group.memberProjects
      : group.memberProjects.filter((member) => member.environmentId === environmentId);
  return members.length > 1 &&
    members.every((member) => member.environmentId === members[0]!.environmentId)
    ? members
    : [];
}

export function selectCheckoutAxis(
  search: SettingsScopeSearch,
  checkout: ScopeCheckout | null,
): SettingsScopeSearch {
  const { checkout: _previous, ...rest } = search;
  return checkout
    ? { ...rest, machine: checkout.environmentId, checkout: checkout.physicalProjectKey }
    : rest;
}

/** Repeated folder names fall back to the full path so the closed menu still identifies the checkout. */
export function settingsScopeCheckoutLabel(
  checkout: ScopeCheckout,
  checkouts: readonly ScopeCheckout[],
) {
  const name = fileBasename(checkout.workspaceRoot);
  return checkouts.filter((other) => fileBasename(other.workspaceRoot) === name).length > 1
    ? checkout.workspaceRoot
    : name;
}

export function selectSingleEnvironmentScope(
  search: SettingsScopeSearch,
  scope: ResolvedSettingsScope,
  environments: readonly {
    readonly environmentId: EnvironmentPresentation["environmentId"];
    readonly connection: Pick<EnvironmentPresentation["connection"], "phase">;
  }[],
  defaultEnvironmentId: string | null,
): SettingsScopeSearch {
  if (search.machine || scope.kind === "unavailable") return search;
  const selectedIds = new Set(scope.environmentIds);
  const candidates = environments.filter((environment) =>
    selectedIds.has(environment.environmentId),
  );
  const selected =
    candidates.find((environment) => environment.environmentId === defaultEnvironmentId) ??
    candidates.find((environment) => environment.connection.phase === "connected") ??
    candidates[0];
  return selected ? { ...search, machine: selected.environmentId } : search;
}
