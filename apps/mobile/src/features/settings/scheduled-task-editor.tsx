import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { useMemo, useCallback, type Dispatch, type SetStateAction } from "react";

import { useProjects, useServerConfigs, useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadShells, threadFamilies } from "../../state/threads";
import { useArchivedThreadSnapshots } from "../archive/useArchivedThreadSnapshots";
import { createDraft, scheduledTaskDefaultModel } from "./scheduledTaskDraft";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { settingsTargetsForProject } from "./settings-environment-filter.logic";

import {
  scheduledTaskEditorHasChanges,
  scheduledTaskEditorSessionAtom,
  startScheduledTaskEditor,
  updateScheduledTaskEditor,
  readScheduledTaskEditor,
  type ScheduledTaskEditor,
} from "./scheduled-task-editor-state";

export const NEW_THREAD_DESTINATION_LABEL = "New thread each run";

export function useScheduledTaskThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
) {
  const ref =
    environmentId === null || threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shell = useThreadShell(ref);
  // The shell can omit older settled threads; their family read still carries the row.
  const family = useEnvironmentQuery(
    ref !== null && shell === null
      ? threadFamilies.familyAtom(ref.environmentId, ref.threadId)
      : null,
  );
  return shell ?? family.data?.threads.find((row) => row.id === threadId) ?? null;
}

export function useScheduledTaskDestinationLabel(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): string {
  const thread = useScheduledTaskThread(environmentId, threadId);
  if (environmentId === null || threadId === null) return NEW_THREAD_DESTINATION_LABEL;
  return thread?.title.trim() || `Thread ${threadId}`;
}

export function useWatchedEventThreads(
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId> | undefined,
) {
  const watched = useMemo(
    () =>
      Atom.make((get) =>
        (threadIds ?? []).flatMap((threadId) => {
          const thread = get(
            environmentThreadShells.quietThreadShellAtom(scopeThreadRef(environmentId, threadId)),
          );
          return thread === null ? [] : [thread];
        }),
      ),
    [environmentId, threadIds],
  );
  // Use shell data only. Old watched threads keep their IDs without one family read per row.
  return useAtomValue(watched);
}

export function useScheduledTaskArchivedThreads(environmentId: EnvironmentId | null) {
  const { snapshots, ...status } = useArchivedThreadSnapshots(
    environmentId === null ? [] : [environmentId],
  );
  const snapshot = snapshots.find((entry) => entry.environmentId === environmentId)?.snapshot;
  const threads = useMemo(
    () =>
      (snapshot?.threads ?? []).map((thread) => ({
        id: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        lineage: thread.lineage,
        archivedAt: thread.archivedAt === null ? null : DateTime.formatIso(thread.archivedAt),
        updatedAt: DateTime.formatIso(thread.updatedAt),
      })),
    [snapshot],
  );
  return { threads, ...status };
}

/** The form draft lives in an atom, so it survives while its native picker routes are on top. */
export function useScheduledTaskEditor() {
  const { selectedTargets, selectedProjectKey, projectGroups } = useSettingsEnvironmentFilter();
  const selectedGroup = projectGroups.find((group) => group.key === selectedProjectKey);
  const configs = useServerConfigs();
  const projects = useProjects();
  const defaultTarget = settingsTargetsForProject(
    selectedTargets,
    selectedProjectKey === null ? null : selectedGroup,
  )[0];
  const draftForEnvironment = useCallback(
    (environmentId: EnvironmentId) => {
      const environmentProjects = projects.filter(
        (project) => project.environmentId === environmentId,
      );
      const project =
        environmentProjects.find((project) =>
          selectedGroup?.members.some(
            (member) =>
              member.project.environmentId === environmentId && member.project.id === project.id,
          ),
        ) ??
        environmentProjects.find(
          (project) => project.pinnedAt != null && project.archivedAt == null,
        ) ??
        environmentProjects.find((project) => project.archivedAt == null);
      return createDraft(
        project?.id ?? null,
        scheduledTaskDefaultModel(configs.get(environmentId) ?? null, project ?? null),
      );
    },
    [configs, projects, selectedGroup],
  );
  // Direct links can open the new-task form before environments have connected.
  const defaultEditor = useMemo(
    () =>
      defaultTarget
        ? {
            environmentId: defaultTarget.environmentId,
            environmentLabel: defaultTarget.label,
            draft: draftForEnvironment(defaultTarget.environmentId),
          }
        : null,
    [defaultTarget, draftForEnvironment],
  );
  const session = useAtomValue(scheduledTaskEditorSessionAtom);
  const voiceOwnerKey = `scheduled-task:${session?.id ?? 0}`;
  const editor = session ? session.current : defaultEditor;
  const initial = session ? session.initial : defaultEditor;
  const hasChanges = scheduledTaskEditorHasChanges(initial, editor);
  const setEditor: Dispatch<SetStateAction<ScheduledTaskEditor | null>> = (update) => {
    updateScheduledTaskEditor(update, defaultEditor);
  };
  const startEditor = startScheduledTaskEditor;
  const resetEditor = () => startEditor(defaultEditor);
  const readEditor = () => readScheduledTaskEditor(voiceOwnerKey, defaultEditor);
  return {
    editor,
    voiceOwnerKey,
    readEditor,
    setEditor,
    startEditor,
    hasChanges,
    resetEditor,
    draftForEnvironment,
  };
}
