import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { resolveModelShortName } from "@weave/client-runtime/provider-clients";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@weave/contracts";
import {
  SidebarGroupBy,
  SidebarThreadOrder,
  SIDEBAR_GROUP_BY_LABEL,
  SIDEBAR_THREAD_ORDER_LABEL,
  sidebarThreadLabels,
} from "@weave/client-runtime/state/sidebar-grouping";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../state/preferences";
import { environmentServerConfigsAtom } from "../../state/server";
import type { ThreadListProvider } from "../../state/thread-list-environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useKeepThreadLabelColors } from "../../state/thread-label-colors";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { HomeProjectScope } from "../home/homeThreadList";
import type { HomeListFilterMenuEnvironment } from "../home/home-list-filter-menu";

const NO_HEADINGS: readonly string[] = [];

export function useSidebarThreadGrouping(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopes: readonly HomeProjectScope[];
  readonly environments: readonly HomeListFilterMenuEnvironment[];
  readonly providers: ReadonlyMap<string, readonly ThreadListProvider[]>;
  readonly sidebarGroupEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly showEmptyGroups: boolean;
}) {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const update = useAtomSet(updateMobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value : null;
  const groupBy = preferences?.sidebarGroupBy ?? "named";
  const order = preferences?.sidebarThreadOrder ?? "fixed";
  const collapsed = preferences?.sidebarCollapsedSections;
  const namedOrder = preferences?.sidebarNamedOrder;
  const localGroups = preferences?.sidebarNamedGroups;
  const labelHeadings = preferences?.sidebarLabelHeadings ?? NO_HEADINGS;
  const ungroupedHeader = preferences?.sidebarUngroupedHeader === true;
  const { scopes, environments, providers, threads, showEmptyGroups } = input;
  const labels = useMemo(() => sidebarThreadLabels(threads), [threads]);
  useKeepThreadLabelColors(labels);
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const canOperate = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const setGroup = useAtomCommand(threadEnvironment.setSidebarGroup);
  const groupNames = useMemo(
    () =>
      [
        ...new Set([
          ...(localGroups ?? []),
          ...threads.flatMap((thread) => (thread.sidebarGroup ? [thread.sidebarGroup] : [])),
        ]),
      ].sort((left, right) => left.localeCompare(right)),
    [localGroups, threads],
  );
  const grouping = useMemo(() => {
    const byProject = new Map(
      scopes.flatMap((scope) =>
        scope.projectRefs.map(
          (ref) => [scopedProjectKey(ref.environmentId, ref.projectId), scope] as const,
        ),
      ),
    );
    const byEnvironment = new Map(
      environments.map(({ environmentId, label }) => [environmentId, label]),
    );
    return {
      collapsed,
      labelHeadings: groupBy === "label" ? labelHeadings : undefined,
      namedOrder: groupBy === "named" ? namedOrder : undefined,
      emptyNamedGroups: groupBy === "named" && showEmptyGroups ? localGroups : undefined,
      sectionOf: (thread: EnvironmentThreadShell) => {
        switch (groupBy) {
          case "label":
          case "none":
            return { key: "none", label: null };
          case "named":
            return thread.sidebarGroup
              ? { key: `named:${thread.sidebarGroup}`, label: thread.sidebarGroup }
              : { key: "named:", label: ungroupedHeader ? "Ungrouped" : null };
          case "project": {
            const scopedKey = scopedProjectKey(thread.environmentId, thread.projectId);
            const project = byProject.get(scopedKey);
            return {
              key: `project:${project?.key ?? scopedKey}`,
              label: project?.title ?? "Project",
            };
          }
          case "computer": {
            const label =
              serverConfigs.get(thread.environmentId)?.hostname ??
              byEnvironment.get(thread.environmentId) ??
              thread.environmentId;
            return { key: `computer:${label}`, label };
          }
          case "provider": {
            const instanceId =
              thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
            const provider = providers
              .get(thread.environmentId)
              ?.find((entry) => entry.instanceId === instanceId);
            const label = provider?.displayName ?? instanceId;
            return { key: `provider:${label}`, label };
          }
          case "model": {
            const instanceId =
              thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
            const provider = serverConfigs
              .get(thread.environmentId)
              ?.providers.find((entry) => entry.instanceId === instanceId);
            const model = provider?.models?.find(
              (entry) => entry.slug === thread.modelSelection.model,
            );
            const label = model
              ? resolveModelShortName(model, provider?.driver) || model.name
              : thread.modelSelection.model;
            return { key: `model:${label}`, label };
          }
        }
      },
    };
  }, [
    collapsed,
    groupBy,
    labelHeadings,
    localGroups,
    namedOrder,
    scopes,
    environments,
    providers,
    serverConfigs,
    showEmptyGroups,
    ungroupedHeader,
  ]);
  const toggleSection = (key: string) =>
    update({
      transform: (current) => {
        const keys = current.sidebarCollapsedSections ?? [];
        return {
          sidebarCollapsedSections: keys.includes(key)
            ? keys.filter((entry) => entry !== key)
            : [...keys, key],
        };
      },
    });
  const rememberGroup = (name: string) =>
    update({
      transform: (current) => ({
        sidebarNamedGroups: [...new Set([...(current.sidebarNamedGroups ?? []), name])],
      }),
    });
  const setHeadings = (change: (current: readonly string[]) => readonly string[]) =>
    update({
      transform: (current) => ({
        sidebarLabelHeadings: change(current.sidebarLabelHeadings ?? NO_HEADINGS),
      }),
    });
  const menu: AppBarMenuItem[] = [
    {
      id: "group-by",
      title: "Group by",
      items: SidebarGroupBy.literals.map((value) => ({
        id: `group-by:${value}`,
        title: SIDEBAR_GROUP_BY_LABEL[value],
        selected: value === groupBy,
        onPress: () => update({ sidebarGroupBy: value }),
      })),
    },
    {
      id: "thread-order",
      title: "Order",
      items: SidebarThreadOrder.literals.map((value) => ({
        id: `thread-order:${value}`,
        title: SIDEBAR_THREAD_ORDER_LABEL[value],
        selected: value === order,
        onPress: () => update({ sidebarThreadOrder: value }),
      })),
    },
    ...(groupBy === "label" && labels.length > 0
      ? [
          {
            id: "label-headings",
            title: "Headings",
            items: [
              {
                id: "label-headings:all",
                title: "All labels, A to Z",
                selected: labelHeadings.length === 0,
                onPress: () => setHeadings(() => NO_HEADINGS),
              },
              // In the headings' order first, so the menu shows the order they apply in.
              ...[...new Set([...labelHeadings, ...labels])].map((label) => ({
                id: `label-headings:name:${label}`,
                title: label,
                selected: labelHeadings.includes(label),
                onPress: () =>
                  setHeadings((current) =>
                    current.includes(label)
                      ? current.filter((entry) => entry !== label)
                      : [...current, label],
                  ),
              })),
            ],
          },
        ]
      : []),
    ...(groupBy === "named"
      ? [
          {
            id: "new-group",
            title: "New folder",
            onPress: () =>
              Dialog.prompt({
                title: "New folder",
                initialValue: "",
                confirmText: "Create",
                onConfirm: (value) => {
                  const name = value.trim();
                  if (!name || groupNames.includes(name)) return;
                  rememberGroup(name);
                },
              }),
          },
          {
            id: "ungrouped-header",
            title: "Show Ungrouped header",
            selected: ungroupedHeader,
            onPress: () => update({ sidebarUngroupedHeader: !ungroupedHeader }),
          },
        ]
      : []),
  ];
  const headingActions = (key: string, displayedKeys: readonly string[]): AppBarMenuItem[] => {
    const shown = displayedKeys.filter((entry) => entry.startsWith("label:"));
    const nameOf = (entry: string) => entry.slice("label:".length);
    const name = nameOf(key);
    const index = shown.indexOf(key);
    // Moves past the neighbor on screen, over headings without a thread.
    const move = (neighbor: string, after: boolean) =>
      setHeadings((current) => {
        const names = (current.length > 0 ? current : labels).filter((entry) => entry !== name);
        names.splice(names.indexOf(nameOf(neighbor)) + (after ? 1 : 0), 0, name);
        return names;
      });
    const [above, below] = [shown[index - 1], shown[index + 1]];
    return [
      ...(above
        ? [{ id: "heading-up", title: "Move heading up", onPress: () => move(above, false) }]
        : []),
      ...(below
        ? [{ id: "heading-down", title: "Move heading down", onPress: () => move(below, true) }]
        : []),
      ...(labelHeadings.includes(name)
        ? [
            {
              id: "heading-remove",
              title: "Remove heading",
              onPress: () => setHeadings((current) => current.filter((entry) => entry !== name)),
            },
          ]
        : []),
    ];
  };
  const groupActions = (key: string, displayedKeys: readonly string[]): AppBarMenuItem[] => {
    if (key.startsWith("label:")) return headingActions(key, displayedKeys);
    if (!key.startsWith("named:")) return [];
    const name = key.slice("named:".length);
    const index = displayedKeys.indexOf(key);
    const move = (offset: number) => {
      const names = displayedKeys.map((entry) => entry.slice("named:".length));
      names.splice(index, 1);
      names.splice(index + offset, 0, name);
      update({
        transform: (current) => ({
          sidebarNamedOrder: [
            ...names,
            ...(current.sidebarNamedOrder ?? []).filter((entry) => !names.includes(entry)),
          ],
        }),
      });
    };
    const members = threads.filter((thread) => thread.sidebarGroup === name);
    const editable =
      name.length > 0 &&
      (members.length > 0 || localGroups?.includes(name) === true) &&
      members.every(
        (thread) =>
          canOperate.has(thread.environmentId) &&
          input.sidebarGroupEnvironmentIds.has(thread.environmentId),
      );
    const assign = async (group: string | null) => {
      let complete = true;
      for (const thread of members) {
        const result = await setGroup({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, group },
        });
        if (result._tag !== "Success") complete = false;
      }
      if (!complete) return;
      update({
        transform: (current) => ({
          sidebarNamedOrder: (current.sidebarNamedOrder ?? []).flatMap((entry) =>
            entry !== name ? [entry] : group === null ? [] : [group],
          ),
          sidebarNamedGroups: (current.sidebarNamedGroups ?? []).flatMap((entry) =>
            entry !== name ? [entry] : group === null ? [] : [group],
          ),
          sidebarCollapsedSections: (current.sidebarCollapsedSections ?? []).flatMap((entry) =>
            entry !== key ? [entry] : group === null ? [] : [`named:${group}`],
          ),
        }),
      });
    };
    return [
      ...(index > 0 ? [{ id: "group-up", title: "Move folder up", onPress: () => move(-1) }] : []),
      ...(index >= 0 && index < displayedKeys.length - 1
        ? [{ id: "group-down", title: "Move folder down", onPress: () => move(1) }]
        : []),
      ...(editable
        ? [
            {
              id: "group-rename",
              title: "Rename folder",
              onPress: () =>
                Dialog.prompt({
                  title: "Rename folder",
                  initialValue: name,
                  confirmText: "Rename",
                  onConfirm: (value) => {
                    const next = value.trim();
                    if (!next || next === name) return;
                    if (groupNames.includes(next)) {
                      Dialog.alert("Folder name already used", "Choose another name.");
                      return;
                    }
                    void assign(next);
                  },
                }),
            },
            {
              id: "group-remove",
              title: "Remove folder",
              destructive: true,
              onPress: () =>
                Dialog.confirm({
                  title: "Remove folder",
                  message: "The chats move to Ungrouped.",
                  confirmText: "Remove",
                  destructive: true,
                  onConfirm: () => void assign(null),
                }),
            },
          ]
        : []),
    ];
  };
  return { grouping, order, menu, toggleSection, groupNames, groupActions, rememberGroup };
}
