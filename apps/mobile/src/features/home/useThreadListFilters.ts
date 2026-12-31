import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentAccents } from "@weave/client-runtime/environment-accents";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type { SidebarFilterKindId } from "@weave/client-runtime/state/sidebar-filters";
import { sidebarThreadLabels } from "@weave/client-runtime/state/sidebar-grouping";
import { arcKey } from "@weave/client-runtime/state/thread-standings";
import { useState } from "react";
import { PROVIDER_DISPLAY_NAMES, type ProviderDriverKind } from "@weave/contracts";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentAccents } from "../../state/environment-accents";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useThreadLabelColors } from "../../state/thread-label-colors";
import { useArcsByThread } from "../../state/thread-standings";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  buildHomeListFilterMenuItems,
  type HomeListFilterMenuEnvironment,
  type HomeListFilterMenuProject,
} from "./home-list-filter-menu";
import type { HomeProjectScope } from "./homeThreadList";
import type { useHomeListOptions } from "./home-list-options";
import {
  NO_THREAD_FILTERS,
  threadFilterOf,
  threadProviderDriver,
  toggleThreadFilter,
} from "./threadFilters.logic";

export interface ThreadFilterValue {
  readonly kind: SidebarFilterKindId;
  readonly id: string;
  readonly name: string;
  readonly selected: boolean;
}

export const THREAD_FILTER_KIND: Record<
  SidebarFilterKindId,
  { readonly label: string; readonly icon: AppSymbolName }
> = {
  arc: { label: "Arc", icon: "target" },
  label: { label: "Label", icon: "tag.fill" },
  project: { label: "Project", icon: "folder" },
  provider: { label: "Provider", icon: "robot" },
  computer: { label: "Computer", icon: "desktopcomputer" },
};

const providerName = (driver: string) =>
  PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] ?? driver;
const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

/**
 * The thread list's filters: the values that are on, the menu to choose them in, and what a thread
 * can be filtered by. The home list, the sidebar and a thread's sheet all read this one.
 */
export function useThreadListFilters(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly environments: readonly HomeListFilterMenuEnvironment[];
  readonly projects: readonly HomeListFilterMenuProject[];
  /** Every project the list can file a thread under. */
  readonly scopes: readonly HomeProjectScope[];
  /** The chosen project, once it is known to exist. */
  readonly selectedProjectKey: string | null;
  readonly list: ReturnType<typeof useHomeListOptions>;
}) {
  const { threads, environments, projects, selectedProjectKey } = input;
  const { options, updateOptions } = input.list;
  const { providersByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const arcsByThread = useArcsByThread();
  const environmentAccents: EnvironmentAccents = useEnvironmentAccents();
  const labelColors = useThreadLabelColors();
  const { themeAppearance } = useAppearancePreferences();
  const selection = { ...options, selectedProjectKey };

  const scopeByProject = new Map(
    input.scopes.flatMap((scope) =>
      scope.projectRefs.map(
        ({ environmentId, projectId }) =>
          [scopedProjectKey(environmentId, projectId), scope] as const,
      ),
    ),
  );
  const scopeOf = ({ environmentId, projectId }: EnvironmentThreadShell) =>
    scopeByProject.get(scopedProjectKey(environmentId, projectId));
  const passes = threadFilterOf({
    selection: options,
    providers: providersByEnvironmentId,
    arcsByThread,
  });

  const arcNames = new Map<string, string>();
  const drivers = new Set<string>(options.selectedProviders);
  for (const thread of threads) {
    for (const arc of arcsByThread.get(scopedThreadKey(thread.environmentId, thread.id)) ?? [])
      if (arc.status !== "dropped") arcNames.set(arcKey(thread.environmentId, arc.id), arc.name);
    const driver = threadProviderDriver(thread, providersByEnvironmentId);
    if (driver !== undefined) drivers.add(driver);
  }
  const [changes, setChanges] = useState(0);
  const change = (patch: Parameters<typeof updateOptions>[0]) => {
    updateOptions(patch);
    setChanges((count) => count + 1);
  };
  const toggle = ({ kind, id }: Pick<ThreadFilterValue, "kind" | "id">) =>
    change(toggleThreadFilter(selection, kind, id));

  const value = (kind: SidebarFilterKindId, id: string, name: string, selected: boolean) => ({
    kind,
    id,
    name,
    selected,
  });
  const active: ThreadFilterValue[] = [
    // An arc whose server is away has no name here, but its filter must still be seen to be removed.
    ...options.selectedArcs.map((id) => value("arc", id, arcNames.get(id) ?? "Arc", true)),
    ...options.selectedLabels.map((label) => value("label", label, label, true)),
    ...projects
      .filter(({ key }) => key === selectedProjectKey)
      .map(({ key, label }) => value("project", key, label, true)),
    ...options.selectedProviders.map((id) => value("provider", id, providerName(id), true)),
    ...environments
      .filter(({ environmentId }) => environmentId === options.selectedEnvironmentId)
      .map(({ environmentId, label }) => value("computer", environmentId, label, true)),
  ];
  const isOn = (kind: SidebarFilterKindId, id: string) =>
    active.some((chosen) => chosen.kind === kind && chosen.id === id);

  const menu: AppBarMenuItem[] = buildHomeListFilterMenuItems({
    arcs: [...arcNames].map(([id, name]) => ({ id, name })).sort(byName),
    labels: [...new Set([...sidebarThreadLabels(threads), ...options.selectedLabels])],
    providers: [...drivers].map((id) => ({ id, name: providerName(id) })).sort(byName),
    projects,
    environments,
    isOn,
    toggle: (kind, id) => toggle({ kind, id }),
    appearance: themeAppearance,
    environmentAccents,
    labelColors,
  });

  return {
    active,
    menu,
    toggle,
    clear: () => change(NO_THREAD_FILTERS),
    /** How often the user changed them here, so that only their own change is spoken. */
    changes,
    /** Whether a thread passes the label, provider and arc filters; null while none is on. */
    passes,
    /** Whether a thread passes all of them. */
    isShown: (thread: EnvironmentThreadShell) =>
      (options.selectedEnvironmentId === null ||
        thread.environmentId === options.selectedEnvironmentId) &&
      (selectedProjectKey === null || scopeOf(thread)?.key === selectedProjectKey) &&
      passes?.(thread) !== false,
    /** What a thread can be filtered by. A computer only where there are several. */
    valuesOf: (thread: EnvironmentThreadShell): readonly ThreadFilterValue[] => {
      const project = scopeOf(thread);
      const driver = threadProviderDriver(thread, providersByEnvironmentId);
      const computer =
        environments.length > 1
          ? environments.find(({ environmentId }) => environmentId === thread.environmentId)
          : undefined;
      return [
        ...(arcsByThread.get(scopedThreadKey(thread.environmentId, thread.id)) ?? [])
          .filter(({ status }) => status !== "dropped")
          .map((arc) => ["arc", arcKey(thread.environmentId, arc.id), arc.name] as const),
        ...(thread.tags ?? []).map((label) => ["label", label, label] as const),
        ...(project ? [["project", project.key, project.title] as const] : []),
        ...(driver === undefined ? [] : [["provider", driver, providerName(driver)] as const]),
        ...(computer ? [["computer", computer.environmentId, computer.label] as const] : []),
      ].map(([kind, id, name]) => value(kind, id, name, isOn(kind, id)));
    },
  };
}

export type ThreadListFilterState = ReturnType<typeof useThreadListFilters>;
