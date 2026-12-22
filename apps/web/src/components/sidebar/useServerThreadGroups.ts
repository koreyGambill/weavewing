import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@weave/client-runtime/state/models";
import {
  CommandId,
  GroupId,
  GroupImportInput,
  type EnvironmentId,
  type GroupCommand,
  type Group,
} from "@weave/contracts";
import { SidebarThreadGroups } from "@weave/contracts/settings";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef } from "react";

import { randomUUID } from "~/lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { LEGACY_THREAD_GROUPS_KEY } from "../../hooks/carryOverSidebar";
import { useClientSettings } from "../../hooks/useSettings";
import { updateSidebarSetting } from "../../hooks/useSidebarList";
import {
  groupEnvironment,
  groupProjectionsAtom,
  importableGroupEnvironmentsAtom,
  writableGroupEnvironmentsAtom,
} from "../../state/groups";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportGroupMutation, useGroupMutation } from "./useGroupMutation";
import {
  EMPTY_SIDEBAR_THREAD_GROUPS,
  sidebarThreadGroupsForOrder,
} from "./sidebarThreadGroups.logic";

const importPayload = Schema.fromJsonString(GroupImportInput);
const importInFlight = new Set<EnvironmentId>();

function threadKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function isSidebarGroupVisible(
  group: Pick<Group, "kind" | "status">,
  initiativesEnabled: boolean,
) {
  return group.kind !== "goal" && (!initiativesEnabled || group.status !== "done");
}

/** With initiatives on, an initiative is a chip on its threads' rows, not a section of the list. */
export function isSidebarGroupSection(
  group: Pick<Group, "kind" | "status">,
  initiativesEnabled: boolean,
) {
  return (
    isSidebarGroupVisible(group, initiativesEnabled) &&
    (!initiativesEnabled || group.kind !== "initiative")
  );
}

export function visibleSidebarGroupTree(records: readonly Group[], initiativesEnabled: boolean) {
  const visible = records
    .filter((group) => isSidebarGroupSection(group, initiativesEnabled))
    .toSorted((left, right) => left.order - right.order);
  const ids = new Set(visible.map((group) => group.id));
  const children = new Map<Group["parentId"], Group[]>();
  for (const group of visible) {
    const parentId = group.parentId && ids.has(group.parentId) ? group.parentId : null;
    const siblings = children.get(parentId) ?? [];
    siblings.push(parentId === group.parentId ? group : { ...group, parentId });
    children.set(parentId, siblings);
  }
  const branch = (parentId: Group["parentId"]): Group[] =>
    (children.get(parentId) ?? []).flatMap((group) => [group, ...branch(group.id)]);
  return branch(null);
}

export function planLegacyGroupImport(
  groups: SidebarThreadGroups["groups"],
  projects: ReadonlyArray<Pick<EnvironmentProject, "id" | "environmentId">>,
  environmentId: EnvironmentId,
  receipt: string | null,
) {
  if (receipt === "done") return null;
  const fallback = projects.find((project) => project.environmentId === environmentId);
  if (!fallback) return null;
  const ownsEmptyGroups = projects[0]?.environmentId === environmentId;
  const eligible = groups.flatMap((group) => {
    const threadIds = group.threadKeys.flatMap((key) => {
      const ref = parseScopedThreadKey(key);
      return ref?.environmentId === environmentId ? [ref.threadId] : [];
    });
    const name = group.name.trim();
    if (!name || (threadIds.length === 0 && (!ownsEmptyGroups || group.threadKeys.length > 0))) {
      return [];
    }
    return [{ name, threadIds, fallbackProjectId: fallback.id, collapsed: group.collapsed }];
  });
  if (eligible.length === 0 && receipt === null) return null;

  const stored = receipt === null ? null : Schema.decodeOption(importPayload)(receipt);
  const input =
    stored?._tag === "Some"
      ? stored.value
      : {
          commandId: CommandId.make(randomUUID()),
          groups: eligible.map(({ name, threadIds, fallbackProjectId }) => ({
            groupId: GroupId.make(randomUUID()),
            name,
            threadIds,
            fallbackProjectId,
          })),
        };
  const collapsed = input.groups.flatMap((group, index) =>
    eligible[index]?.collapsed
      ? [{ id: group.groupId, name: "", collapsed: true, threadKeys: [] }]
      : [],
  );
  return { input, collapsed };
}

export function diffSidebarGroupCommands(
  current: SidebarThreadGroups,
  next: SidebarThreadGroups,
  records: readonly Group[],
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "id" | "environmentId" | "projectId">>,
  projects: ReadonlyArray<Pick<EnvironmentProject, "id" | "environmentId">>,
  writable: ReadonlySet<EnvironmentId>,
) {
  const commands = new Map<EnvironmentId, GroupCommand[]>();
  function queue(environmentId: EnvironmentId, command: GroupCommand) {
    const batch = commands.get(environmentId) ?? [];
    batch.push(command);
    commands.set(environmentId, batch);
  }
  const byKey = new Map(threads.map((thread) => [threadKey(thread), thread]));
  const previousById = new Map(current.groups.map((group) => [group.id, group]));
  for (const group of next.groups) {
    const previous = previousById.get(group.id);
    const record = records.find(({ id }) => id === group.id);
    const firstMember = byKey.get(group.threadKeys[0] ?? "");
    const project =
      record?.homeProject ??
      projects.find((candidate) =>
        firstMember
          ? candidate.id === firstMember.projectId &&
            candidate.environmentId === firstMember.environmentId
          : writable.has(candidate.environmentId),
      );
    if (!project) continue;
    const environmentId = project.environmentId;
    const groupId = GroupId.make(group.id);
    if (!previous) {
      if (!("id" in project)) continue;
      queue(environmentId, {
        type: "group.create",
        groupId,
        homeProjectId: project.id,
        name: group.name,
      });
    } else if (previous.name !== group.name) {
      queue(environmentId, { type: "group.rename", groupId, name: group.name });
    }
    for (const key of previous?.threadKeys ?? []) {
      const thread = byKey.get(key);
      if (thread?.environmentId === environmentId && !group.threadKeys.includes(key)) {
        queue(environmentId, { type: "membership.remove", groupId, threadId: thread.id });
      }
    }
    for (const [order, key] of group.threadKeys.entries()) {
      const thread = byKey.get(key);
      if (thread?.environmentId !== environmentId) continue;
      const formerOrder = previous?.threadKeys.indexOf(key) ?? -1;
      if (formerOrder === -1) {
        queue(environmentId, { type: "membership.add", groupId, threadId: thread.id, order });
      } else if (formerOrder !== order) {
        queue(environmentId, { type: "membership.reorder", groupId, threadId: thread.id, order });
      }
    }
    previousById.delete(group.id);
  }

  for (const id of previousById.keys()) {
    const record = records.find((group) => group.id === id);
    if (record)
      queue(record.homeProject.environmentId, { type: "group.delete", groupId: record.id });
  }
  return commands;
}

export function useServerThreadGroups(
  threads: readonly EnvironmentThreadShell[],
  projects: readonly EnvironmentProject[],
  initiativesEnabled: boolean,
) {
  const [legacy] = useLocalStorage(
    LEGACY_THREAD_GROUPS_KEY,
    EMPTY_SIDEBAR_THREAD_GROUPS,
    SidebarThreadGroups,
  );
  const presentation =
    useClientSettings((settings) => settings.sidebarThreadGroups) ?? EMPTY_SIDEBAR_THREAD_GROUPS;
  const projections = useAtomValue(groupProjectionsAtom);
  const writable = useAtomValue(writableGroupEnvironmentsAtom);
  const importable = useAtomValue(importableGroupEnvironmentsAtom);
  const dispatch = useGroupMutation();
  const runImport = useAtomCommand(groupEnvironment.importGroups);
  const attemptedImports = useRef(new Set<EnvironmentId>());

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- imports browser storage after the destination project and its authenticated group stream load
  useEffect(() => {
    if (legacy.groups.length === 0) return;
    for (const environmentId of importable) {
      if (!projections.has(environmentId)) continue;
      const key = `weave:sidebar:groups-import:v1:${environmentId}`;
      const receipt = localStorage.getItem(key);
      if (receipt === "done" || importInFlight.has(environmentId)) continue;
      if (attemptedImports.current.has(environmentId)) continue;

      const planned = planLegacyGroupImport(legacy.groups, projects, environmentId, receipt);
      if (!planned) continue;
      const { input, collapsed } = planned;
      localStorage.setItem(key, Schema.encodeSync(importPayload)(input));
      attemptedImports.current.add(environmentId);
      importInFlight.add(environmentId);
      void runImport({ environmentId, input }).then((result) => {
        importInFlight.delete(environmentId);
        if (!AsyncResult.isSuccess(result)) {
          reportGroupMutation(result, "Could not import groups");
          return;
        }
        localStorage.setItem(key, "done");
        if (collapsed.length > 0) {
          updateSidebarSetting("sidebarThreadGroups", (current = EMPTY_SIDEBAR_THREAD_GROUPS) => ({
            ...current,
            groups: [...current.groups, ...collapsed],
          }));
        }
      });
    }
  }, [importable, legacy.groups, projects, projections, runImport]);

  const records = Array.from(projections.values()).flatMap((projection) => projection.groups);
  const ordered = visibleSidebarGroupTree(records, initiativesEnabled);
  const groups = ordered.map((group) => ({
    id: group.id,
    name: group.name,
    collapsed:
      presentation.groups.find(({ id }) => id === group.id)?.collapsed ??
      (initiativesEnabled && group.status === "paused"),
    threadKeys: (projections.get(group.homeProject.environmentId)?.memberships ?? [])
      .filter((member) => member.groupId === group.id && member.relation === "member")
      .toSorted((left, right) => left.order - right.order)
      .map((member) => scopedThreadKey(member.thread)),
  }));
  const value = {
    ...presentation,
    groups,
  };

  function send(environmentId: EnvironmentId, commands: readonly GroupCommand[]) {
    if (commands.length === 0 || !writable.has(environmentId)) return;
    return dispatch({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), commands },
    });
  }

  function update(
    current: SidebarThreadGroups,
    next: SidebarThreadGroups,
    threadOrder: "recency" | "fixed",
  ) {
    const commands = diffSidebarGroupCommands(current, next, records, threads, projects, writable);
    for (const [environmentId, batch] of commands) void send(environmentId, batch);

    const previousCollapse = new Map(current.groups.map((group) => [group.id, group.collapsed]));
    const changedCollapse = next.groups.filter(
      (group) => previousCollapse.get(group.id) !== group.collapsed,
    );
    updateSidebarSetting("sidebarThreadGroups", (stored = EMPTY_SIDEBAR_THREAD_GROUPS) => {
      const collapse = new Map(stored.groups.map((group) => [group.id, group]));
      for (const group of changedCollapse) {
        collapse.set(group.id, {
          id: group.id,
          collapsed: group.collapsed,
          name: "",
          threadKeys: [],
        });
      }
      return { ...sidebarThreadGroupsForOrder(next, threadOrder), groups: [...collapse.values()] };
    });
  }

  return { value, update, projections, writable, send, visibleRecords: ordered };
}
