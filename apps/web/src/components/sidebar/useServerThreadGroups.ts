import { useProfiles } from "../../profiles/profiles";
import { groupsIn } from "../../profiles/profiles.logic";
import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import { isLastKnown } from "@weave/client-runtime/goals";
import type { EnvironmentProject } from "@weave/client-runtime/state/models";
import {
  CommandId,
  GroupId,
  GroupImportInput,
  type EnvironmentId,
  type GroupCommand,
  type Group,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef } from "react";

import { randomUUID } from "~/lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { LEGACY_THREAD_GROUPS_KEY } from "../../hooks/carryOverSidebar";
import { updateSidebarSetting } from "../../hooks/useSidebarList";
import {
  groupEnvironment,
  groupProjectionsAtom,
  sidebarGroupProjectionsAtom,
  importableGroupEnvironmentsAtom,
  writableGroupEnvironmentsAtom,
} from "../../state/groups";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportGroupMutation, useGroupMutation } from "./useGroupMutation";
import { EMPTY_SIDEBAR_THREAD_GROUPS, SidebarThreadGroups } from "./sidebarThreadGroups.logic";

const importPayload = Schema.fromJsonString(GroupImportInput);
const importInFlight = new Set<EnvironmentId>();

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
    return [{ name, threadIds, fallbackProjectId: fallback.id }];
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
  return input;
}

export function useServerThreadGroups(projects: readonly EnvironmentProject[]) {
  const [legacy] = useLocalStorage(
    LEGACY_THREAD_GROUPS_KEY,
    EMPTY_SIDEBAR_THREAD_GROUPS,
    SidebarThreadGroups,
  );
  const answers = useAtomValue(groupProjectionsAtom);
  // The arcs of a computer that answers go first, before those of a copy with the same ids.
  const projections = new Map(
    [...useAtomValue(sidebarGroupProjectionsAtom)].toSorted(
      ([, a], [, b]) => Number(a.groups.some(isLastKnown)) - Number(b.groups.some(isLastKnown)),
    ),
  );
  const { profiles, open } = useProfiles();
  const writable = useAtomValue(writableGroupEnvironmentsAtom);
  const importable = useAtomValue(importableGroupEnvironmentsAtom);
  const dispatch = useGroupMutation();
  const runImport = useAtomCommand(groupEnvironment.importGroups);
  const attemptedImports = useRef(new Set<EnvironmentId>());

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- imports browser storage after the destination project and its authenticated group stream load
  useEffect(() => {
    if (legacy.groups.length === 0) return;
    for (const environmentId of importable) {
      const groups = projections.get(environmentId)?.groups;
      if (!groups || !answers.has(environmentId) || groups.some(isLastKnown)) continue;
      const key = `weave:sidebar:groups-import:v1:${environmentId}`;
      const receipt = localStorage.getItem(key);
      if (receipt === "done" || importInFlight.has(environmentId)) continue;
      if (attemptedImports.current.has(environmentId)) continue;

      const input = planLegacyGroupImport(legacy.groups, projects, environmentId, receipt);
      if (!input) continue;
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
        // An imported folder has a new id, so a closed one is closed again under it.
        const closed = new Set(
          legacy.groups.filter(({ collapsed }) => collapsed).map(({ name }) => name.trim()),
        );
        const closedIds = input.groups.flatMap(({ groupId, name }) =>
          closed.has(name) ? [groupId] : [],
        );
        if (closedIds.length > 0) {
          updateSidebarSetting("sidebarClosedArcs", (current = []) => [...current, ...closedIds]);
        }
      });
    }
  }, [answers, importable, legacy.groups, projects, projections, runImport]);

  function send(environmentId: EnvironmentId, commands: readonly GroupCommand[]) {
    if (commands.length === 0 || !writable.has(environmentId)) return;
    return dispatch({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), commands },
    });
  }

  return { projections: groupsIn(projections, open, profiles), writable, send };
}
