import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  isListedThreadLineage,
  MAX_EVENT_FILTER_THREADS,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../../lib/providerOptions";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  useEnvironmentServerConfig,
  useProjects,
  useVisibleThreadShells,
} from "../../state/entities";
import { environmentPresentations, useEnvironmentPresentation } from "../../state/presentation";
import { useDebouncedValue, usePaginatedBranches, useThreadSearch } from "../../state/queries";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { BranchPickerScreen } from "../threads/NewTaskContextPickerScreens";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { SettingsScreen } from "./components/SettingsScreen";
import {
  NEW_THREAD_DESTINATION_LABEL,
  useScheduledTaskArchivedThreads,
  useScheduledTaskThread,
  useScheduledTaskEditor,
} from "./scheduled-task-editor";
import {
  moveDraftToThread,
  eventTriggerForRunProject,
  toggleEventTriggerThread,
  toggleReviewThread,
  unbindDraftFromThread,
  updateEventTrigger,
  updateReviewSettings,
  type ScheduledTaskDraft,
} from "./scheduledTaskDraft";

function MissingTaskDraft() {
  return (
    <SettingsScreen title="Scheduled task">
      <Text className="p-5 text-base text-foreground-muted">Open a scheduled task form first.</Text>
    </SettingsScreen>
  );
}

export function ScheduledTaskModelPickerRouteScreen() {
  const navigation = useNavigation();
  const { editor, setEditor } = useScheduledTaskEditor();
  const config = useEnvironmentServerConfig(editor?.environmentId ?? null);
  const selectedModel = editor?.draft.modelSelection ?? null;
  const projectId = editor?.draft.projectId ?? null;
  const models = useMemo(
    () => buildModelOptions(config, selectedModel, undefined, projectId),
    [config, selectedModel, projectId],
  );
  const providerGroups = useMemo(() => groupByProvider(models), [models]);
  const selectedOption = models.find(
    (option) =>
      option.selection.instanceId === selectedModel?.instanceId &&
      option.selection.model === selectedModel.model,
  );
  const optionDescriptors = useMemo(
    () =>
      resolveProviderOptionDescriptors({
        capabilities: selectedOption?.capabilities,
        selections: selectedModel?.options,
      }),
    [selectedOption?.capabilities, selectedModel?.options],
  );

  if (!editor) return <MissingTaskDraft />;

  return (
    <ThreadSettingsPickerScreen
      environmentId={editor.environmentId}
      projectId={projectId}
      cwd={null}
      providerGroups={providerGroups}
      selectedModel={selectedModel}
      prompt={editor.draft.prompt}
      onPromptChange={(prompt) =>
        setEditor((current) =>
          current ? { ...current, draft: { ...current.draft, prompt } } : current,
        )
      }
      onSelectModel={(option) =>
        setEditor((current) =>
          current
            ? {
                ...current,
                draft: {
                  ...current.draft,
                  modelSelection: option.selection,
                  modelSelectionIsExplicit: true,
                },
              }
            : current,
        )
      }
      optionDescriptors={optionDescriptors}
      onUpdateOptionSelections={(options) =>
        setEditor((current) =>
          current?.draft.modelSelection
            ? {
                ...current,
                draft: {
                  ...current.draft,
                  modelSelection: { ...current.draft.modelSelection, options },
                  modelSelectionIsExplicit: true,
                },
              }
            : current,
        )
      }
      runtimeMode={editor.draft.runtimeMode}
      onUpdateRuntimeMode={(runtimeMode) =>
        setEditor((current) =>
          current
            ? {
                ...current,
                draft: { ...current.draft, runtimeMode },
              }
            : current,
        )
      }
      onClose={() => navigation.goBack()}
    />
  );
}

export function ScheduledTaskBranchPickerRouteScreen() {
  const navigation = useNavigation();
  const { editor, setEditor } = useScheduledTaskEditor();
  const environmentId = editor?.environmentId ?? null;
  const boundThread = useScheduledTaskThread(environmentId, editor?.draft.threadId ?? null);
  const projectId = boundThread?.projectId ?? editor?.draft.projectId ?? null;
  const projects = useProjects();
  const project =
    projects.find((entry) => entry.environmentId === environmentId && entry.id === projectId) ??
    null;
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, 150);
  const branches = usePaginatedBranches({
    environmentId: editor?.environmentId ?? null,
    cwd: project?.workspaceRoot ?? null,
    query: debouncedQuery,
  });
  const visibleBranches = branches.refs.filter(
    (branch) => !branch.isRemote && branch.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  if (!editor) return <MissingTaskDraft />;

  return (
    <BranchPickerScreen
      title="Base branch"
      project={project}
      branches={visibleBranches}
      selectedBranchName={editor.draft.baseRef}
      query={query}
      onQueryChange={setQuery}
      loading={
        query.trim() !== debouncedQuery.trim() || (branches.isPending && branches.data === null)
      }
      error={project ? branches.error : "This project is no longer available."}
      refreshing={branches.isFetchingNextPage}
      hasMore={branches.data?.nextCursor != null}
      onRefresh={branches.refresh}
      onLoadMore={branches.loadNext}
      onSelect={(branch) => {
        void Haptics.selectionAsync();
        setEditor((current) =>
          current ? { ...current, draft: { ...current.draft, baseRef: branch.name } } : current,
        );
        navigation.goBack();
      }}
      worktree={{
        startFromOrigin: editor.draft.startFromOrigin,
        onChangeStartFromOrigin: (startFromOrigin) =>
          setEditor((current) =>
            current
              ? {
                  ...current,
                  draft: { ...current.draft, startFromOrigin },
                }
              : current,
          ),
      }}
    />
  );
}

const THREAD_SEARCH_PLACEHOLDER = "Search threads, including older ones";

export function ScheduledTaskThreadPickerRouteScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { editor, setEditor } = useScheduledTaskEditor();
  const environmentId = editor?.environmentId ?? null;
  const threadId = editor?.draft.threadId ?? null;
  const boundThread = useScheduledTaskThread(environmentId, threadId);
  const projectId = boundThread?.projectId ?? editor?.draft.projectId ?? null;
  const currentLabel = boundThread?.title.trim() || `Thread ${threadId}`;
  const shells = useVisibleThreadShells();
  const [query, setQuery] = useState("");
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: THREAD_SEARCH_PLACEHOLDER,
    accessibilityLabel: "Search threads",
    clearAccessibilityLabel: "Clear thread search",
    mode: "inline" as const,
    compactToolbar: true,
  };
  const searchToolbarInset = useSearchToolbarInset(search);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(
    environmentId !== null && projectId !== null ? [environmentId] : [],
    query,
    projectId === null ? { titlesOnly: true } : { titlesOnly: true, projectIds: [projectId] },
  );

  if (!editor) return <MissingTaskDraft />;

  const needle = query.trim().toLocaleLowerCase();
  const rows = [
    ...(needle ? [] : [{ key: "new-thread", title: NEW_THREAD_DESTINATION_LABEL, thread: null }]),
    ...(threadId !== null && currentLabel.toLocaleLowerCase().includes(needle)
      ? [{ key: threadId, title: currentLabel, thread: null }]
      : []),
    ...shells
      .filter(
        (thread) =>
          thread.environmentId === environmentId &&
          thread.projectId === projectId &&
          thread.id !== threadId &&
          thread.archivedAt === null &&
          isListedThreadLineage(thread.lineage) &&
          thread.title.toLocaleLowerCase().includes(needle),
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((thread) => ({
        key: thread.id,
        title: thread.title.trim() || "Untitled thread",
        thread,
      })),
  ];
  const selectedKey = threadId ?? (editor.draft.threadMode === "new_thread" ? "new-thread" : null);

  return (
    <SettingsScreen title="Destination" search={search}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={selectedKey}
        estimatedItemSize={56}
        recycleItems
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: searchToolbarInset
            ? searchToolbarInset + 16
            : Math.max(insets.bottom, 16) + 16,
        }}
        ListEmptyComponent={
          <Text className="p-5 text-center text-sm text-foreground-muted">No matching threads</Text>
        }
        renderItem={({ item, index }) => (
          <SelectionRow
            title={item.title}
            selected={item.key === selectedKey}
            isFirst={index === 0}
            isLast={index === rows.length - 1}
            onPress={() => {
              void Haptics.selectionAsync();
              if (item.key !== selectedKey) {
                setEditor((current) =>
                  current
                    ? {
                        ...current,
                        draft: item.thread
                          ? moveDraftToThread(current.draft, item.thread)
                          : {
                              ...unbindDraftFromThread(current.draft),
                              projectId:
                                boundThread?.id === current.draft.threadId
                                  ? boundThread.projectId
                                  : current.draft.projectId,
                              threadMode: "new_thread",
                            },
                      }
                    : current,
                );
              }
              navigation.goBack();
            }}
          />
        )}
      />
    </SettingsScreen>
  );
}

/** A watched thread with no loaded row still shows, so it can be removed. */
function SelectedThreadRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectTitles: ReadonlyMap<ProjectId, string>;
  readonly disabled: boolean;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly onPress: () => void;
}) {
  const thread = useScheduledTaskThread(props.environmentId, props.threadId);
  return (
    <SelectionRow
      role="checkbox"
      title={thread?.title.trim() || `Thread ${props.threadId}`}
      subtitle={thread === null ? undefined : props.projectTitles.get(thread.projectId)}
      selected
      disabled={props.disabled}
      isFirst={props.isFirst}
      isLast={props.isLast}
      onPress={props.onPress}
    />
  );
}

export function ScheduledTaskEventThreadPickerRouteScreen() {
  const { editor, setEditor } = useScheduledTaskEditor();
  const boundThread = useScheduledTaskThread(
    editor?.environmentId ?? null,
    editor?.draft.threadId ?? null,
  );
  const event =
    editor?.draft.schedule.mode === "event" && editor.draft.schedule.event
      ? eventTriggerForRunProject(
          editor.draft.schedule.event,
          boundThread?.projectId ?? editor.draft.projectId,
        )
      : undefined;
  const savedEvent = event?.saved.event;
  return (
    <ThreadFilterPicker
      title="Trigger threads"
      environmentId={editor?.environmentId ?? null}
      available={event !== undefined && savedEvent !== "status_transition"}
      projectIds={event?.projectIds ?? null}
      selected={event?.threadIds ?? []}
      max={MAX_EVENT_FILTER_THREADS}
      unreadableMessage="Reconnect to this environment to choose trigger threads."
      stillCurrent={(draft) =>
        draft.schedule.mode === "event" && draft.schedule.event?.saved.event === savedEvent
      }
      onToggle={(threadId) =>
        setEditor(
          (current) =>
            current && {
              ...current,
              draft: updateEventTrigger(current.draft, (trigger) =>
                toggleEventTriggerThread(trigger, threadId),
              ),
            },
        )
      }
    />
  );
}

/** Review targets only match threads in the task's own project. */
export function ScheduledTaskReviewThreadPickerRouteScreen() {
  const { editor, setEditor } = useScheduledTaskEditor();
  const review = editor?.draft.review;
  const projectId = editor?.draft.projectId ?? null;
  return (
    <ThreadFilterPicker
      title="Review threads"
      environmentId={editor?.environmentId ?? null}
      available={review !== undefined && projectId !== null}
      projectIds={projectId === null ? [] : [projectId]}
      selected={review?.threadIds ?? []}
      max={null}
      includeArchived
      unreadableMessage="Reconnect to this environment to choose review threads."
      stillCurrent={(draft) => draft.review !== undefined && draft.projectId === projectId}
      onToggle={(threadId) =>
        setEditor(
          (current) =>
            current && {
              ...current,
              draft: updateReviewSettings(current.draft, (settings) =>
                toggleReviewThread(settings, threadId),
              ),
            },
        )
      }
    />
  );
}

function ThreadFilterPicker(props: {
  readonly title: string;
  readonly environmentId: EnvironmentId | null;
  readonly available: boolean;
  /** `null` lists threads in every project. */
  readonly projectIds: ReadonlyArray<ProjectId> | null;
  readonly selected: ReadonlyArray<ThreadId>;
  readonly max: number | null;
  readonly includeArchived?: boolean;
  readonly unreadableMessage: string;
  /** Rechecked at tap time, so a tap queued before the form changed is dropped. */
  readonly stillCurrent: (draft: ScheduledTaskDraft) => boolean;
  readonly onToggle: (threadId: ThreadId) => void;
}) {
  const insets = useSafeAreaInsets();
  const { readEditor } = useScheduledTaskEditor();
  const { environmentId, projectIds, selected } = props;
  const shells = useVisibleThreadShells();
  const projects = useProjects();
  const { presentation } = useEnvironmentPresentation(environmentId);
  const connected =
    presentation?.connection.phase === "connected" && presentation.serverConfig !== null;
  const readAllowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const editAllowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canList = connected && readAllowed && props.available;
  const archive = useScheduledTaskArchivedThreads(
    canList && props.includeArchived ? environmentId : null,
  );
  const [query, setQuery] = useState("");
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: THREAD_SEARCH_PLACEHOLDER,
    accessibilityLabel: "Search threads",
    clearAccessibilityLabel: "Clear thread search",
    mode: "inline" as const,
    compactToolbar: true,
  };
  const searchToolbarInset = useSearchToolbarInset(search);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(
    canList && environmentId !== null ? [environmentId] : [],
    query,
    projectIds === null ? { titlesOnly: true } : { titlesOnly: true, projectIds },
  );

  if (environmentId === null || !props.available) return <MissingTaskDraft />;

  if (!connected || !readAllowed) {
    return (
      <SettingsScreen title={props.title}>
        <NativeStackScreenOptions
          options={{ headerSearchBarOptions: undefined, unstable_headerToolbarItems: () => [] }}
        />
        <ScreenScrollView className="flex-1" contentInsetAdjustmentBehavior="automatic">
          <Text className="p-5 text-base text-foreground-muted">
            {connected ? "This connection cannot read threads." : props.unreadableMessage}
          </Text>
        </ScreenScrollView>
      </SettingsScreen>
    );
  }
  const toggle = (threadId: ThreadId) => {
    const liveEditor = readEditor();
    const livePresentation = appAtomRegistry.get(
      environmentPresentations.presentationAtom(environmentId),
    );
    if (
      liveEditor?.environmentId !== environmentId ||
      !props.stillCurrent(liveEditor.draft) ||
      livePresentation?.connection.phase !== "connected" ||
      livePresentation.serverConfig === null ||
      !readEnvironmentScope(environmentId, AuthOrchestrationReadScope) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    void Haptics.selectionAsync();
    props.onToggle(threadId);
  };
  const needle = query.trim().toLocaleLowerCase();
  const atLimit = props.max !== null && selected.length >= props.max;
  const projectTitles = new Map(
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => [project.id, project.title]),
  );
  const threadsById = new Map(
    archive.threads
      .filter((thread) => thread.archivedAt !== null)
      .map((thread) => [thread.id, thread]),
  );
  for (const thread of shells) {
    if (thread.environmentId === environmentId && thread.archivedAt === null) {
      threadsById.set(thread.id, thread);
    }
  }
  const toRow = (thread: (typeof archive.threads)[number]) => {
    const projectTitle = projectTitles.get(thread.projectId);
    return {
      key: thread.id,
      threadId: thread.id,
      title: thread.title.trim() || "Untitled thread",
      subtitle:
        thread.archivedAt === null
          ? projectTitle
          : projectTitle
            ? `${projectTitle} · Archived`
            : "Archived",
    };
  };
  const selectedIds = new Set(selected);
  const rows = [
    ...selected.map((threadId) => {
      const thread = threadsById.get(threadId);
      return thread ? toRow(thread) : { key: threadId, threadId, title: null, subtitle: undefined };
    }),
    ...[...threadsById.values()]
      .filter(
        (thread) =>
          (projectIds === null || projectIds.includes(thread.projectId)) &&
          !selectedIds.has(thread.id) &&
          isListedThreadLineage(thread.lineage) &&
          thread.title.toLocaleLowerCase().includes(needle),
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map(toRow),
  ];

  return (
    <SettingsScreen title={props.title} search={search}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={{ selected, editAllowed, atLimit, toggle }}
        estimatedItemSize={56}
        recycleItems
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: searchToolbarInset
            ? searchToolbarInset + 16
            : Math.max(insets.bottom, 16) + 16,
        }}
        ListHeaderComponent={
          <>
            {!editAllowed || atLimit ? (
              <Text className="px-1 pb-3 text-sm text-foreground-muted">
                {editAllowed
                  ? `Watching the most threads allowed (${props.max}). Remove one to add another.`
                  : "This connection cannot edit scheduled tasks."}
              </Text>
            ) : null}
            {props.includeArchived && (archive.isLoading || archive.error !== null) ? (
              <Text className="px-1 pb-3 text-sm text-foreground-muted">
                {archive.isLoading ? "Loading archived threads…" : archive.error}
              </Text>
            ) : null}
          </>
        }
        ListEmptyComponent={
          <Text className="p-5 text-center text-sm text-foreground-muted">No matching threads</Text>
        }
        renderItem={({ item, index }) =>
          item.title === null ? (
            <SelectedThreadRow
              environmentId={environmentId}
              threadId={item.threadId}
              projectTitles={projectTitles}
              disabled={!editAllowed}
              isFirst={index === 0}
              isLast={index === rows.length - 1}
              onPress={() => toggle(item.threadId)}
            />
          ) : (
            <SelectionRow
              role="checkbox"
              title={item.title}
              subtitle={item.subtitle}
              selected={selectedIds.has(item.threadId)}
              disabled={!editAllowed || (atLimit && !selectedIds.has(item.threadId))}
              isFirst={index === 0}
              isLast={index === rows.length - 1}
              onPress={() => toggle(item.threadId)}
            />
          )
        }
      />
    </SettingsScreen>
  );
}
