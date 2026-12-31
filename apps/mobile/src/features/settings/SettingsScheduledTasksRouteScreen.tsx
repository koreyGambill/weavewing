import {
  DEFAULT_EVENT_MAX_RUNS_PER_HOUR,
  DEFAULT_RUN_ENDED_COOLDOWN_SECONDS,
  MAX_EVENT_FILTER_THREADS,
  MAX_EVENT_TOOL_NAME_LENGTH,
  MAX_GRANT_SUBAGENTS,
  costLimitNotice,
  MAX_REVIEW_RULES,
  scheduledTaskEventLabel,
  ScheduledTaskEventKind,
  scriptAutomationOf,
} from "@weave/contracts";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  clampManagedRuntimeMode,
  managedCapabilityDenial,
  resolveProjectProviderInstanceEnabled,
} from "@weave/contracts";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { AsyncResult } from "effect/reactivity";
import type {
  EnvironmentId,
  ProjectId,
  ScheduledTask,
  ScheduledTaskModelRef,
  ScheduledTaskReviewAgent,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertInput,
  ThreadId,
} from "@weave/contracts";
import {
  MAX_WEBHOOK_FILTERS,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
} from "@weave/contracts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import type { MenuAction } from "@react-native-menu/menu";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { resolvePastedPath } from "@weave/shared/path";
import {
  DEFAULT_WEBHOOK_PROMPT,
  emptyWebhookFilterDraft,
  parseWebhookFilterDrafts,
  removeWebhookFilterDraft,
  WEBHOOK_FILTER_OPS,
  type WebhookFilterDraft,
} from "@weave/client-runtime/scheduled-task-webhook";
import { listsAsAutomation } from "@weave/client-runtime/automations";
import { scheduleTimeZoneLabel } from "@weave/client-runtime/scheduled-task-time-zone";
import { useRef, useState, type ReactNode } from "react";
import { useFocusEffect, useNavigation, usePreventRemove } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { AppState, Platform, Pressable, TextInput as RNTextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import {
  EnvironmentMachineSymbol,
  ENVIRONMENT_MACHINE_SYMBOLS,
} from "../../components/EnvironmentMachineSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { webhookAddress } from "@weave/client-runtime/webhook-address";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { usePreparedConnection } from "../../state/session";
import { buildModelOptions } from "../../lib/modelOptions";
import { withImplicitFastModeSelection } from "../../lib/providerOptions";
import { useProjects, useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { orchestrationEnvironment } from "../../state/orchestration";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveNewTaskBranchLabel } from "../threads/new-task-context-presentation";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { ScheduledTaskHistorySheet } from "./components/ScheduledTaskHistorySheet";
import { ScheduledTaskPromptField } from "./components/ScheduledTaskPromptField";
import { ScheduledTaskWebhookDeliveriesSheet } from "./components/ScheduledTaskWebhookDeliveriesSheet";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import {
  changeDraftAgent,
  changeDraftEventKind,
  changeDraftProject,
  changeNewReviewKind,
  draftOffersLimits,
  draftConfiguresRunThread,
  draftDestinationError,
  draftWithResolvedEventTrigger,
  draftWorkspace,
  editDraft,
  editedLimitFields,
  eventTriggerErrors,
  eventTriggerForNewEnvironment,
  eventTriggerForRunProject,
  eventTriggerNeedsMultipleProjects,
  eventTriggerThreadScopeChanged,
  grantUpdateFromDraft,
  limitsDraftErrors,
  newEventTriggerDraft,
  newReviewAgentFromDraft,
  parseIntervalMinutes,
  reviewAgentUpdateFromDraft,
  reviewForNewEnvironment,
  reviewSettingsEdited,
  reviewSettingsErrors,
  scheduledTaskDefaultModel,
  scheduleFromDraft,
  toggleEventTriggerProject,
  toggleEventTriggerThread,
  toggleReviewThread,
  unbindDraftFromThread,
  updateEventTrigger,
  updateReviewSettings,
  type EventTriggerDraft,
  type LimitField,
  type LimitsDraft,
  type ReviewSettingsDraft,
  type ScheduledTaskDraft as Draft,
} from "./scheduledTaskDraft";
import { settingsTargetsForProject } from "./settings-environment-filter.logic";
import {
  useScheduledTaskArchivedThreads,
  useScheduledTaskDestinationLabel,
  useScheduledTaskEditor,
  useScheduledTaskThread,
  useWatchedEventThreads,
} from "./scheduled-task-editor";
import {
  discardScheduledTaskEditor,
  markScheduledTaskEditorSaved,
} from "./scheduled-task-editor-state";
import {
  formatNextScheduledTaskRun,
  formatScheduledTaskInterval,
} from "./scheduledTaskPresentation";
import { APP_BASE_NAME } from "../../lib/mobileBranding";
import { uuidv4 } from "../../lib/uuid";

type ScheduledTaskRoutes = {
  SettingsScheduledTaskNew: undefined;
  SettingsScheduledTaskEdit: undefined;
  SettingsScheduledTaskModel: undefined;
  SettingsScheduledTaskBranch: undefined;
  SettingsScheduledTaskThread: undefined;
  SettingsScheduledTaskEventThreads: undefined;
  SettingsScheduledTaskReviewThreads: undefined;
};

const DAYS = [
  { index: 1, label: "Mon" },
  { index: 2, label: "Tue" },
  { index: 3, label: "Wed" },
  { index: 4, label: "Thu" },
  { index: 5, label: "Fri" },
  { index: 6, label: "Sat" },
  { index: 0, label: "Sun" },
] as const;

// Reviews never read the prompt, but every stored task needs one.
const REVIEW_PROMPT = "Read-only review";

const AGENT_LABELS = { turn: "Runs an agent", review: "Reviews threads" } as const;

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: "New thread each run",
  continue: "One thread, same conversation",
  fresh_session: "One thread, fresh session",
  triggering_thread: "The thread that triggered the run",
};

function describeSchedule(task: ScheduledTask, timeZone?: string): string {
  if (task.schedule.type === "webhook") return "On webhook";
  if (task.schedule.type === "event") return scheduledTaskEventLabel(task.schedule);
  if (task.schedule.type === "once") {
    const runAt = new Date(task.schedule.runAt);
    return `Once, ${formatRunAtDate(runAt)} at ${formatRunAtTime(runAt)}`;
  }
  if (task.schedule.type === "cron") return `Cron ${task.schedule.expression}`;
  if (task.schedule.type === "interval") return formatScheduledTaskInterval(task.schedule.everyMs);
  const days = task.schedule.weekdays?.length ? repeatLabel(task.schedule.weekdays) : "Every day";
  const zone = scheduleTimeZoneLabel(timeZone, task.nextRunAt);
  return `${days} at ${formatTime(task.schedule.timeOfDay)}${zone === undefined ? "" : ` ${zone}`}`;
}

function formatTime(value: string): string {
  const [hours, minutes] = value.split(":").map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return value;
  const time = new Date();
  time.setHours(hours ?? 9, minutes ?? 0, 0, 0);
  return time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatRunAtDate(value: Date): string {
  return value.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function formatRunAtTime(value: Date): string {
  return value.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function timePickerValue(value: string): Date {
  const [hours, minutes] = value.split(":").map(Number);
  const time = new Date();
  time.setHours(
    Number.isInteger(hours) ? (hours ?? 9) : 9,
    Number.isInteger(minutes) ? (minutes ?? 0) : 0,
    0,
    0,
  );
  return time;
}

function repeatLabel(weekdays: ReadonlyArray<number>): string {
  const days = new Set(weekdays);
  if (days.size === 7) return "Every day";
  if (days.size === 5 && [1, 2, 3, 4, 5].every((day) => days.has(day))) return "Weekdays";
  return (
    DAYS.filter((day) => days.has(day.index))
      .map((day) => day.label)
      .join(", ") || "Choose days"
  );
}

function FormField(props: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly keyboardType?: "decimal-pad" | "number-pad";
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  readonly maxLength?: number;
  readonly borderTop?: boolean;
}) {
  return (
    <View
      className={
        props.borderTop ? "gap-2 border-t border-border-subtle px-4 py-3" : "gap-2 px-4 py-3"
      }
    >
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      <RNTextInput
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        value={props.value}
        readOnly={props.disabled}
        onChangeText={props.onChange}
        multiline={props.multiline}
        textAlignVertical={props.multiline ? "top" : "center"}
        keyboardType={props.keyboardType}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
        placeholderTextColorClassName="accent-foreground-muted"
        className="min-h-8 font-sans text-base text-foreground"
      />
    </View>
  );
}

function SelectRow(props: {
  readonly label: string;
  readonly value: string;
  readonly valueIcon?: ReactNode;
  readonly actions: MenuAction[];
  readonly onSelect: (id: string) => void;
  readonly borderTop?: boolean;
}) {
  const value = (
    <View className="min-w-0 flex-1 flex-row items-center justify-end gap-2">
      {props.valueIcon}
      <Text
        textRole="footnote"
        className="shrink text-right text-foreground-muted"
        numberOfLines={1}
      >
        {props.value}
      </Text>
    </View>
  );
  if (props.actions.length === 0) {
    return (
      <View
        className={
          props.borderTop
            ? "min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3"
            : "min-h-14 flex-row items-center gap-3 px-4 py-3"
        }
      >
        <Text textRole="body" className="text-foreground">
          {props.label}
        </Text>
        {value}
      </View>
    );
  }
  return (
    <Menu
      actions={props.actions}
      onPressAction={({ nativeEvent }) => props.onSelect(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.label}, ${props.value}`}
        className={
          props.borderTop
            ? "min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
            : "min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
        }
      >
        <Text textRole="body" className="text-foreground">
          {props.label}
        </Text>
        {value}
        <SymbolView
          name="chevron.down"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
    </Menu>
  );
}

function WebhookFilterRows(props: {
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  readonly disabled: boolean;
  readonly onChange: (
    update: (filters: ReadonlyArray<WebhookFilterDraft>) => ReadonlyArray<WebhookFilterDraft>,
  ) => void;
}) {
  const update = (id: WebhookFilterDraft["id"], patch: Partial<WebhookFilterDraft>) =>
    props.onChange((filters) =>
      filters.map((filter) => (filter.id === id ? { ...filter, ...patch } : filter)),
    );
  return (
    <>
      {props.filters.map((filter, index) => (
        <View key={filter.id}>
          <View className="flex-row items-center gap-3 border-t border-border-subtle px-4 pt-3">
            <Text className="min-w-0 flex-1 text-sm text-foreground-muted">Filter {index + 1}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove filter ${index + 1}`}
              disabled={props.disabled}
              hitSlop={8}
              onPress={() =>
                props.onChange((filters) => removeWebhookFilterDraft(filters, filter.id))
              }
              className="active:opacity-70"
            >
              <SymbolView name="trash" size={16} tintColorClassName="accent-danger-foreground" />
            </Pressable>
          </View>
          <FormField
            label="Path"
            value={filter.path}
            placeholder="body.action"
            disabled={props.disabled}
            onChange={(path) => update(filter.id, { path })}
          />
          <SelectRow
            label="Test"
            value={WEBHOOK_FILTER_OPS.find((option) => option.op === filter.op)?.label ?? ""}
            actions={WEBHOOK_FILTER_OPS.map((option) => ({
              id: option.op,
              title: option.label,
              state: option.op === filter.op ? ("on" as const) : undefined,
            }))}
            onSelect={(id) => {
              const known = WEBHOOK_FILTER_OPS.find((option) => option.op === id);
              if (known) update(filter.id, { op: known.op });
            }}
          />
          {filter.op === "exists" ? null : (
            <FormField
              label={filter.op === "in" ? "Values, comma-separated" : "Value"}
              value={filter.value}
              placeholder={filter.op === "in" ? "opened, reopened" : "opened"}
              disabled={props.disabled}
              onChange={(value) => update(filter.id, { value })}
            />
          )}
        </View>
      ))}
      {props.filters.length < MAX_WEBHOOK_FILTERS ? (
        <Pressable
          accessibilityRole="button"
          disabled={props.disabled}
          onPress={() =>
            props.onChange((filters) =>
              filters.length < MAX_WEBHOOK_FILTERS
                ? [...filters, emptyWebhookFilterDraft()]
                : filters,
            )
          }
          className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
        >
          <Text textRole="body" className="min-w-0 flex-1 text-foreground">
            Add filter
          </Text>
          <SymbolView name="plus" size={16} tintColorClassName="accent-icon" />
        </Pressable>
      ) : null}
      {props.filters.length > 0 ? (
        <Text className="px-4 pb-3 text-sm text-foreground-muted">
          Runs only when every filter matches. Other requests are logged as filtered. Separate “is
          one of” values with commas; a value can't contain a comma.
        </Text>
      ) : null}
    </>
  );
}

// Not a valid project id, so it cannot collide with one.
const ANY_OPTION = " any";

function EventThreadRow(props: {
  readonly title: string;
  readonly projectWarning: string | undefined;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  return (
    <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text textRole="body" className="text-foreground" numberOfLines={2}>
          {props.title}
        </Text>
        {props.projectWarning ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {props.projectWarning}
          </Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${props.title}`}
        disabled={props.disabled}
        hitSlop={8}
        onPress={props.onRemove}
        className="active:opacity-70 disabled:opacity-50"
      >
        <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
      </Pressable>
    </View>
  );
}

/** `onChangeKind` is set only for a trigger not saved yet; a saved one keeps its kind. */
function EventTriggerFields(props: {
  readonly environmentId: EnvironmentId;
  /** Resolved against the run project, for display. */
  readonly event: EventTriggerDraft;
  readonly watchedThreads: ReturnType<typeof useWatchedEventThreads>;
  readonly supportsMultipleProjects: boolean;
  readonly disabled: boolean;
  readonly onChange: (
    update: (event: EventTriggerDraft, runProjectId: ProjectId | null) => EventTriggerDraft,
  ) => void;
  readonly onChangeKind: ((kind: ScheduledTaskEventKind) => void) | undefined;
  readonly onAddThreads: () => void;
}) {
  const { environmentId, event, disabled, onChange } = props;
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      (project.archivedAt == null || event.projectIds?.includes(project.id)),
  );
  const projectTitles = new Map<string, string>(
    projects.map((project) => [project.id, project.title]),
  );
  // Selected projects this environment no longer lists stay selected until removed.
  for (const id of event.projectIds ?? []) {
    if (!projectTitles.has(id)) projectTitles.set(id, `${id} (unavailable)`);
  }
  const [onlyProject] = event.projectIds ?? [];
  const projectLabel =
    event.projectIds === null
      ? "All projects"
      : event.projectIds.length === 0
        ? "Choose projects"
        : event.projectIds.length === 1 && onlyProject !== undefined
          ? (projectTitles.get(onlyProject) ?? onlyProject)
          : `${event.projectIds.length} projects`;
  const errors = eventTriggerErrors(event);
  const atThreadLimit = event.threadIds.length >= MAX_EVENT_FILTER_THREADS;
  return (
    <>
      <SelectRow
        label="Runs when"
        value={scheduledTaskEventLabel(event.saved)}
        actions={
          disabled || props.onChangeKind === undefined
            ? []
            : // Mobile has no channel picker, so a channel post trigger is set up on the web.
              ScheduledTaskEventKind.literals
                .filter((kind) => kind !== "channel_post")
                .map((kind) => ({
                  id: kind,
                  title: scheduledTaskEventLabel({ type: "event", event: kind }),
                  state: kind === event.saved.event ? ("on" as const) : undefined,
                }))
        }
        onSelect={(id) => {
          const kind = ScheduledTaskEventKind.literals.find((entry) => entry === id);
          if (kind !== undefined) props.onChangeKind?.(kind);
        }}
        borderTop
      />
      <SelectRow
        label="Trigger projects"
        value={projectLabel}
        borderTop
        actions={
          disabled
            ? []
            : [
                {
                  id: ANY_OPTION,
                  title: "All projects",
                  state: event.projectIds === null ? ("on" as const) : undefined,
                },
                ...[...projectTitles].map(([id, title]) => ({
                  id,
                  title,
                  ...(props.supportsMultipleProjects
                    ? { attributes: { keepsMenuPresented: true } }
                    : {}),
                  state: event.projectIds?.includes(id as ProjectId) ? ("on" as const) : undefined,
                })),
              ]
        }
        onSelect={(id) =>
          onChange((current, runProjectId) =>
            toggleEventTriggerProject(
              eventTriggerForRunProject(current, runProjectId),
              id === ANY_OPTION ? null : (id as ProjectId),
              props.supportsMultipleProjects,
            ),
          )
        }
      />
      {event.threadIds.map((threadId) => {
        const thread = props.watchedThreads.find((row) => row.id === threadId);
        const projectWarning =
          event.projectIds === null
            ? undefined
            : !thread
              ? "Project unavailable"
              : event.projectIds.includes(thread.projectId)
                ? undefined
                : "Outside the selected projects";
        return (
          <EventThreadRow
            key={threadId}
            title={thread?.title.trim() || `Thread ${threadId}`}
            projectWarning={projectWarning}
            disabled={disabled}
            onRemove={() => onChange((current) => toggleEventTriggerThread(current, threadId))}
          />
        );
      })}
      <PickerRow
        label={event.threadIds.length === 0 ? "Threads" : "Add thread"}
        value={
          event.threadIds.length === 0
            ? "Any thread"
            : atThreadLimit
              ? `${MAX_EVENT_FILTER_THREADS} max`
              : ""
        }
        borderTop
        disabled={disabled || event.projectIds?.length === 0 || atThreadLimit}
        onPress={props.onAddThreads}
      />
      {event.threadIds.length > 0 ? (
        <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
          <Text textRole="body" className="min-w-0 flex-1 text-foreground">
            Include forks and delegated threads
          </Text>
          <ThemedSwitch
            accessibilityLabel="Include forks and delegated threads"
            value={event.includeDescendants}
            disabled={disabled}
            onValueChange={(includeDescendants) =>
              onChange((current) => ({ ...current, includeDescendants }))
            }
          />
        </View>
      ) : null}
      {event.includeDescendants && event.threadIds.length > 0 && event.projectIds !== null ? (
        <Text className="px-4 pb-3 text-sm text-foreground-muted">
          Descendants must also belong to a selected trigger project.
        </Text>
      ) : null}
      {event.saved.event === "run_ended" ? (
        <FormField
          label="Every (turns)"
          value={event.everyTurns}
          placeholder="1"
          keyboardType="number-pad"
          disabled={disabled}
          borderTop
          onChange={(everyTurns) => onChange((current) => ({ ...current, everyTurns }))}
        />
      ) : null}
      {event.saved.event === "run_ended" ? (
        <>
          <FormField
            label="At context (% used)"
            value={event.contextPercent}
            placeholder="Off"
            keyboardType="number-pad"
            disabled={disabled}
            borderTop
            onChange={(contextPercent) => onChange((current) => ({ ...current, contextPercent }))}
          />
          <Text className="px-4 pb-3 text-sm text-foreground-muted">
            Runs when a turn ends with the thread's context window at least this full, once until
            usage drops below it again. Providers that don't report a window size never trigger it.
          </Text>
          <FormField
            label="Skip if this tool was used"
            value={event.unlessToolUsed}
            placeholder="question_ask"
            maxLength={MAX_EVENT_TOOL_NAME_LENGTH}
            disabled={disabled}
            borderTop
            onChange={(unlessToolUsed) => onChange((current) => ({ ...current, unlessToolUsed }))}
          />
          <Text className="px-4 pb-3 text-sm text-foreground-muted">
            Skips a run when the thread called this tool since the rule last fired or skipped there.
            The bare name matches any server prefix, such as mcp__weave__question_ask.
          </Text>
        </>
      ) : null}
      <FormField
        label="Cooldown (seconds)"
        value={event.cooldownSeconds}
        placeholder={String(
          event.saved.event === "run_ended" ? DEFAULT_RUN_ENDED_COOLDOWN_SECONDS : 0,
        )}
        keyboardType="number-pad"
        disabled={disabled}
        borderTop
        onChange={(cooldownSeconds) => onChange((current) => ({ ...current, cooldownSeconds }))}
      />
      <FormField
        label="Coalesce (seconds)"
        value={event.coalesceSeconds}
        placeholder="0"
        keyboardType="number-pad"
        disabled={disabled}
        borderTop
        onChange={(coalesceSeconds) => onChange((current) => ({ ...current, coalesceSeconds }))}
      />
      <Text className="px-4 pb-3 text-sm text-foreground-muted">
        {event.saved.event === "run_ended"
          ? "Every counts turn ends across all the threads above; leave it blank to run after every turn. "
          : ""}
        Cooldown and coalescing apply per thread. Threads this automation starts never trigger it.
        Events over the hourly run limit wait. The run's prompt ends with what happened.
      </Text>
      {errors.map((error) => (
        <Text key={error} className="px-4 pb-3 text-sm text-danger-foreground">
          {error}
        </Text>
      ))}
    </>
  );
}

function LimitFields(props: {
  readonly limits: LimitsDraft;
  readonly costNotice: string | null;
  readonly eventTrigger: boolean;
  readonly subagentModels: ReadonlyArray<ScheduledTaskModelRef>;
  readonly disabled: boolean;
  readonly onChange: (field: LimitField, value: string) => void;
}) {
  const { limits, disabled, onChange } = props;
  const errors = limitsDraftErrors(limits);
  const field = (
    key: LimitField,
    label: string,
    placeholder: string,
    keyboardType: "decimal-pad" | "number-pad",
  ) => (
    <FormField
      label={label}
      value={limits[key]}
      placeholder={placeholder}
      keyboardType={keyboardType}
      disabled={disabled}
      borderTop={key !== "maxCostUsd"}
      onChange={(value) => onChange(key, value)}
    />
  );
  return (
    <SettingsSection title="Limits">
      {field("maxCostUsd", "Cost (USD per run, 0.01–50)", "No limit", "decimal-pad")}
      {field("maxTokens", "Tokens per run", "No limit", "number-pad")}
      {field(
        "maxSubagents",
        `Subagents per run (0–${MAX_GRANT_SUBAGENTS}, Claude and Codex)`,
        "No limit",
        "number-pad",
      )}
      {field(
        "maxRunsPerHour",
        "Runs per hour (1–120)",
        props.eventTrigger ? String(DEFAULT_EVENT_MAX_RUNS_PER_HOUR) : "No limit",
        "number-pad",
      )}
      <Text className="px-4 pb-3 text-sm text-foreground-muted">
        Per run. In threads this automation starts, your own turns count as runs too. A run over
        budget stops mid-turn. Blank means no limit
        {props.eventTrigger
          ? `, except runs per hour, which stays at ${DEFAULT_EVENT_MAX_RUNS_PER_HOUR} for event triggers.`
          : "."}
      </Text>
      {props.costNotice !== null && limits.maxCostUsd.trim() ? (
        <Text className="px-4 pb-3 text-sm text-foreground-muted">{props.costNotice}</Text>
      ) : null}
      {limits.maxSubagents.trim() ? (
        <Text className="px-4 pb-3 text-sm text-foreground-muted">
          Subagents may use{" "}
          {props.subagentModels.length === 0
            ? "this automation's model only"
            : props.subagentModels.map((model) => `${model.instanceId}/${model.model}`).join(", ")}
          . The agent's own subagent tools are off.
        </Text>
      ) : null}
      {errors.map((error) => (
        <Text key={error.field} className="px-4 pb-3 text-sm text-danger-foreground">
          {error.message}
        </Text>
      ))}
    </SettingsSection>
  );
}

const REVIEW_KIND_LABELS: Record<ReviewSettingsDraft["saved"]["kind"], string> = {
  standards: "Standards",
  "context-review": "Context use",
};
const REVIEW_TARGET_LABELS: Record<ReviewSettingsDraft["targetState"], string> = {
  active: "Active threads",
  closed: "Closed threads",
  all: "All threads",
};

/** Context reviews propose Workspace decisions instead of telling the thread. */
function reviewDeliveryLabel(
  kind: ReviewSettingsDraft["saved"]["kind"],
  delivery: ReviewSettingsDraft["delivery"],
): string {
  if (delivery === "alerts") return "Store findings only";
  return kind === "context-review" ? "Propose in Workspace" : "Tell the thread";
}

/** A saved review keeps its kind; its rules, sources, targets and delivery are edited here. */
function ReviewSettingsFields(props: {
  readonly review: ReviewSettingsDraft;
  /** Set while the review is not saved yet, so its kind can still change. */
  readonly onChangeKind?: (kind: ReviewSettingsDraft["saved"]["kind"]) => void;
  readonly taskProjectId: ProjectId | null;
  readonly threadEventTrigger: boolean;
  readonly targetThreads: ReadonlyMap<
    ThreadId,
    { readonly projectId: ProjectId; readonly title: string }
  >;
  readonly disabled: boolean;
  readonly unavailableMessage: string | null;
  readonly onChange: (update: (review: ReviewSettingsDraft) => ReviewSettingsDraft) => void;
  readonly onAddThreads: () => void;
}) {
  const { review, disabled, onChange } = props;
  const kind = review.saved.kind;
  const errors = reviewSettingsErrors(review);
  const setRule = (id: string, field: "title" | "instructions", value: string) =>
    onChange((current) => ({
      ...current,
      rules: current.rules.map((rule) => (rule.id === id ? { ...rule, [field]: value } : rule)),
    }));
  const errorRows = (field: "rules" | "instructionFiles") =>
    errors
      .filter((error) => error.field === field)
      .map((error) => (
        <Text key={error.message} className="px-4 pb-3 text-sm text-danger-foreground">
          {error.message}
        </Text>
      ));
  return (
    <>
      <SettingsSection title="Review">
        <SelectRow
          label="Reviews"
          value={REVIEW_KIND_LABELS[kind]}
          actions={
            disabled || props.onChangeKind === undefined
              ? []
              : (["standards", "context-review"] as const).map((option) => ({
                  id: option,
                  title: REVIEW_KIND_LABELS[option],
                  state: option === kind ? ("on" as const) : undefined,
                }))
          }
          onSelect={(id) => {
            if (id === "standards" || id === "context-review") props.onChangeKind?.(id);
          }}
        />
        <SelectRow
          label="Findings go to"
          value={reviewDeliveryLabel(kind, review.delivery)}
          borderTop
          actions={
            disabled
              ? []
              : (["thread-or-alert", "alerts"] as const).map((delivery) => ({
                  id: delivery,
                  title: reviewDeliveryLabel(kind, delivery),
                  state: delivery === review.delivery ? ("on" as const) : undefined,
                }))
          }
          onSelect={(id) => {
            if (id === "thread-or-alert" || id === "alerts")
              onChange((current) => ({ ...current, delivery: id }));
          }}
        />
        {props.unavailableMessage ? (
          <Text className="px-4 pb-3 text-sm text-foreground-muted">
            {props.unavailableMessage}
          </Text>
        ) : null}
      </SettingsSection>
      <SettingsSection title="Rules">
        {review.rules.map((rule, index) => (
          <View key={rule.id}>
            <View
              className={
                index === 0
                  ? "flex-row items-center gap-3 px-4 pt-3"
                  : "flex-row items-center gap-3 border-t border-border-subtle px-4 pt-3"
              }
            >
              <Text className="min-w-0 flex-1 text-sm text-foreground-muted">Rule {index + 1}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove rule ${index + 1}`}
                disabled={disabled || review.rules.length === 1}
                hitSlop={8}
                onPress={() =>
                  onChange((current) =>
                    current.rules.length > 1
                      ? { ...current, rules: current.rules.filter((item) => item.id !== rule.id) }
                      : current,
                  )
                }
                className="active:opacity-70 disabled:opacity-50"
              >
                <SymbolView name="trash" size={16} tintColorClassName="accent-danger-foreground" />
              </Pressable>
            </View>
            <FormField
              label="Title"
              accessibilityLabel={`Rule ${index + 1} title`}
              value={rule.title}
              placeholder="Rule title"
              disabled={disabled}
              onChange={(title) => setRule(rule.id, "title", title)}
            />
            <FormField
              label="Instructions"
              accessibilityLabel={`Rule ${index + 1} instructions`}
              value={rule.instructions}
              placeholder="What the reviewer checks, and what counts as evidence"
              multiline
              disabled={disabled}
              onChange={(instructions) => setRule(rule.id, "instructions", instructions)}
            />
          </View>
        ))}
        {review.rules.length < MAX_REVIEW_RULES ? (
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={() =>
              onChange((current) =>
                current.rules.length < MAX_REVIEW_RULES
                  ? {
                      ...current,
                      rules: [...current.rules, { id: uuidv4(), title: "", instructions: "" }],
                    }
                  : current,
              )
            }
            className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70 disabled:opacity-50"
          >
            <Text textRole="body" className="min-w-0 flex-1 text-foreground">
              Add rule
            </Text>
            <SymbolView name="plus" size={16} tintColorClassName="accent-icon" />
          </Pressable>
        ) : null}
        {kind === "context-review" && review.rules.length > 8 ? (
          <Text className="px-4 pb-3 text-sm text-foreground-muted">
            Context reviews use the first 8 rules.
          </Text>
        ) : null}
        {errorRows("rules")}
      </SettingsSection>
      <SettingsSection title="Instructions">
        <FormField
          label="Instruction files"
          value={review.instructionFiles}
          placeholder="~/standards.md"
          multiline
          disabled={disabled}
          onChange={(instructionFiles) => onChange((current) => ({ ...current, instructionFiles }))}
        />
        <Text className="px-4 pb-3 text-sm text-foreground-muted">
          One absolute or ~/ path per line, on this environment's machine.
        </Text>
        <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
          <Text textRole="body" className="min-w-0 flex-1 text-foreground">
            Include the project's AGENTS.md
          </Text>
          <ThemedSwitch
            accessibilityLabel="Include the project's AGENTS.md"
            value={review.includeProjectAgents}
            disabled={disabled}
            onValueChange={(includeProjectAgents) =>
              onChange((current) => ({ ...current, includeProjectAgents }))
            }
          />
        </View>
        {errorRows("instructionFiles")}
      </SettingsSection>
      <SettingsSection title="Targets">
        <SelectRow
          label="Threads"
          value={REVIEW_TARGET_LABELS[review.targetState]}
          actions={
            disabled
              ? []
              : (["active", "closed", "all"] as const).map((state) => ({
                  id: state,
                  title: REVIEW_TARGET_LABELS[state],
                  state: state === review.targetState ? ("on" as const) : undefined,
                }))
          }
          onSelect={(id) => {
            if (id === "active" || id === "closed" || id === "all")
              onChange((current) => ({ ...current, targetState: id }));
          }}
        />
        {review.threadIds.map((threadId) => {
          const thread = props.targetThreads.get(threadId);
          return (
            <EventThreadRow
              key={threadId}
              title={thread?.title.trim() || `Thread ${threadId}`}
              projectWarning={
                thread !== undefined && thread.projectId !== props.taskProjectId
                  ? "Outside this automation's project"
                  : undefined
              }
              disabled={disabled}
              onRemove={() => onChange((current) => toggleReviewThread(current, threadId))}
            />
          );
        })}
        <PickerRow
          label={review.threadIds.length === 0 ? "Only these threads" : "Add thread"}
          value={review.threadIds.length === 0 ? "Any in the project" : ""}
          borderTop
          disabled={disabled || props.taskProjectId === null}
          onPress={props.onAddThreads}
        />
        <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
          <Text textRole="body" className="min-w-0 flex-1 text-foreground">
            Include subagents and delegated threads
          </Text>
          <ThemedSwitch
            accessibilityLabel="Include subagents and delegated threads"
            value={review.includeChildren}
            disabled={disabled}
            onValueChange={(includeChildren) =>
              onChange((current) => ({ ...current, includeChildren }))
            }
          />
        </View>
        {props.threadEventTrigger ? (
          <Text className="px-4 pb-3 text-sm text-foreground-muted">
            Each triggered run reviews the thread that fired it. Run now uses these targets. When
            the trigger watches only this task's project, selected threads can also limit where
            findings go.
          </Text>
        ) : null}
      </SettingsSection>
    </>
  );
}

function PickerRow(props: {
  readonly label: string;
  readonly value: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly borderTop?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.label}, ${props.value}`}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={
        props.borderTop
          ? "min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70 disabled:opacity-50"
          : "min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70 disabled:opacity-50"
      }
    >
      <Text textRole="body" className="text-foreground">
        {props.label}
      </Text>
      <Text
        textRole="footnote"
        className="min-w-0 flex-1 text-right text-foreground-muted"
        numberOfLines={1}
      >
        {props.value}
      </Text>
      <SymbolView
        name="chevron.right"
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

export function SettingsScheduledTasksRouteScreen() {
  const [now, setNow] = useState(Date.now);
  useFocusEffect(() => {
    const updateNow = () => setNow(Date.now());
    updateNow();
    const timer = setInterval(updateNow, 60_000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") updateNow();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  });
  const { availableTargets, selectedTargets, selectedProjectKey, projectGroups } =
    useSettingsEnvironmentFilter();
  const selectedGroup = projectGroups.find((group) => group.key === selectedProjectKey);
  const visibleEnvironments = settingsTargetsForProject(
    selectedTargets,
    selectedProjectKey === null ? null : selectedGroup,
  );
  const { startEditor, resetEditor } = useScheduledTaskEditor();
  const navigation = useNavigation<NativeStackNavigationProp<ScheduledTaskRoutes>>();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const newTask = () => {
    if (visibleEnvironments.length === 0) return;
    resetEditor();
    navigation.navigate("SettingsScheduledTaskNew");
  };

  return (
    <SettingsScreen
      title="Automations"
      actions={[
        {
          accessibilityLabel: "New automation",
          icon: "plus",
          disabled: visibleEnvironments.length === 0,
          onPress: newTask,
        },
      ]}
      menus={[environmentMenu]}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {visibleEnvironments.length > 0 ? (
          visibleEnvironments.map((environment) => (
            <EnvironmentTasks
              key={environment.environmentId}
              environment={environment}
              now={now}
              projectIds={
                selectedProjectKey === null
                  ? null
                  : (selectedGroup?.members
                      .filter(
                        (member) => member.project.environmentId === environment.environmentId,
                      )
                      .map((member) => member.project.id) ?? [])
              }
              onEdit={(task) => {
                startEditor({
                  environmentId: environment.environmentId,
                  environmentLabel: environment.label,
                  draft: editDraft(task),
                });
                navigation.navigate("SettingsScheduledTaskEdit");
              }}
            />
          ))
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            {availableTargets.length === 0
              ? "Connect an environment to view and create automations."
              : "No environments match these filters. Change the filter above."}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

// The "New automation" action and takeScheduledTaskNewLink clear the editor before
// this screen opens, so it starts from the default target.
export function SettingsScheduledTaskNewRouteScreen() {
  return <SettingsScheduledTaskEditorScreen title="New automation" />;
}

export function SettingsScheduledTaskEditRouteScreen() {
  return <SettingsScheduledTaskEditorScreen title="Edit automation" />;
}

function SettingsScheduledTaskEditorScreen({ title }: { readonly title: string }) {
  const { editor, voiceOwnerKey, readEditor, setEditor, hasChanges, draftForEnvironment } =
    useScheduledTaskEditor();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [saving, setSaving] = useState(false);
  // Set once the save lands, so the removal guard lets the editor close.
  const saved = useRef(false);
  const ownerKey = editor ? `${voiceOwnerKey}:${editor.environmentId}` : null;
  const prompt = editor?.draft.prompt ?? "";
  const [selectionState, setSelectionState] = useState<{
    readonly ownerKey: string | null;
    readonly selection: ComposerEditorSelection;
  } | null>(null);
  const selection =
    selectionState?.ownerKey === ownerKey
      ? selectionState.selection
      : { start: prompt.length, end: prompt.length };
  const setSelection = (next: ComposerEditorSelection) =>
    setSelectionState({ ownerKey, selection: next });
  const setPrompt = (next: string) =>
    setEditor((current) =>
      current
        ? {
            ...current,
            draft: { ...current.draft, prompt: next },
          }
        : current,
    );
  const voiceInput = useVoiceInputController({
    ownerKey,
    label: editor?.draft.title.trim() || title,
    selection,
    readDraftMessage: () => {
      const current = readEditor();
      if (current?.environmentId !== editor?.environmentId) return null;
      return current?.draft.prompt ?? null;
    },
    onChangeSelection: setSelection,
    onChangeDraftMessage: (text) => {
      if (readEditor()?.environmentId === editor?.environmentId) setPrompt(text);
    },
    disabled: saving,
  });
  const preventRemove = hasChanges || saving;
  usePreventRemove(preventRemove, ({ data }) => {
    if (saved.current) {
      navigation.dispatch(data.action);
      return;
    }
    if (saving) {
      Dialog.alert("Saving automation", "Wait for it to finish saving before leaving.");
      return;
    }
    Dialog.alert("Discard changes?", "Your unsaved changes will be lost.", [
      { text: "Keep editing", style: "cancel" },
      {
        text: "Discard changes",
        style: "destructive",
        onPress: () => {
          if (voiceInput.isBusy) voiceInput.cancel();
          discardScheduledTaskEditor();
          navigation.dispatch(data.action);
        },
      },
    ]);
  });
  return (
    <SettingsScreen
      title={title}
      // Native Back pops before removal guards; a bar action lets the guard run first.
      guardBack={preventRemove}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {editor ? (
          <TaskForm
            key={editor.environmentId}
            environmentId={editor.environmentId}
            environmentLabel={
              availableTargets.find((target) => target.environmentId === editor.environmentId)
                ?.label ?? editor.environmentLabel
            }
            availableTargets={availableTargets}
            draft={editor.draft}
            saving={saving}
            setSaving={setSaving}
            dictationPending={voiceInput.blocksSubmission}
            promptField={
              <ScheduledTaskPromptField
                value={prompt}
                onChange={setPrompt}
                selection={selection}
                onChangeSelection={setSelection}
                disabled={saving}
                voiceInput={voiceInput}
              />
            }
            setDraft={(update) => {
              if (!saving)
                setEditor((current) =>
                  current ? { ...current, draft: update(current.draft) } : current,
                );
            }}
            setEnvironmentDraft={(update) => {
              if (!saving)
                setEditor((current) =>
                  current && current.environmentId === editor.environmentId
                    ? { ...current, draft: update(current.draft) }
                    : current,
                );
            }}
            onSaved={() => {
              saved.current = true;
              markScheduledTaskEditorSaved();
              if (navigation.isFocused()) navigation.goBack();
            }}
            onChangeEnvironment={(target) => {
              setEditor((current) =>
                !current || target.environmentId === current.environmentId
                  ? current
                  : {
                      environmentId: target.environmentId,
                      environmentLabel: target.label,
                      draft: {
                        ...draftForEnvironment(target.environmentId),
                        title: current.draft.title,
                        prompt: current.draft.prompt,
                        schedule: current.draft.schedule.event
                          ? {
                              ...current.draft.schedule,
                              event: eventTriggerForNewEnvironment(current.draft.schedule.event),
                            }
                          : current.draft.schedule,
                        enabled: current.draft.enabled,
                        limits: current.draft.limits,
                        ...(current.draft.review
                          ? {
                              workspace: "root" as const,
                              review: reviewForNewEnvironment(current.draft.review),
                            }
                          : {}),
                      },
                    },
              );
            }}
          />
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            {availableTargets.length === 0
              ? "Connect an environment to create an automation."
              : "No environments match the current filters. Change the filters to create an automation."}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function TaskForm({
  environmentId,
  environmentLabel,
  availableTargets,
  draft: storedDraft,
  saving,
  setSaving,
  dictationPending,
  promptField,
  setDraft: updateDraft,
  setEnvironmentDraft: updateEnvironmentDraft,
  onSaved,
  onChangeEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly availableTargets: readonly SettingsTarget[];
  readonly draft: Draft;
  readonly saving: boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly dictationPending: boolean;
  readonly promptField: ReactNode;
  readonly setDraft: (update: (current: Draft) => Draft) => void;
  readonly setEnvironmentDraft: (update: (current: Draft) => Draft) => void;
  readonly onSaved: () => void;
  readonly onChangeEnvironment: (target: SettingsTarget) => void;
}) {
  const { readEditor } = useScheduledTaskEditor();
  const navigation = useNavigation<NativeStackNavigationProp<ScheduledTaskRoutes>>();
  const tasksAtom = serverEnvironment.scheduledTasksLive({ environmentId, input: {} });
  const tasks = useEnvironmentQuery(tasksAtom);
  const boundThread = useScheduledTaskThread(environmentId, storedDraft.threadId);
  const withLiveProject = (current: Draft) =>
    boundThread !== null && boundThread.id === current.threadId
      ? { ...current, projectId: boundThread.projectId }
      : current;
  const draft = withLiveProject(storedDraft);
  const watchedThreads = useWatchedEventThreads(
    environmentId,
    draft.schedule.mode === "event" ? draft.schedule.event?.threadIds : undefined,
  );
  const setDraft = (update: (current: Draft) => Draft) =>
    updateDraft((current) => update(withLiveProject(current)));
  const setEnvironmentDraft = (update: (current: Draft) => Draft) =>
    updateEnvironmentDraft((current) => update(withLiveProject(current)));
  // Pinned first. The chosen project stays listed after it is archived.
  const projects = useProjects()
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        (project.archivedAt == null ||
          project.id === draft.projectId ||
          project.id === draft.task?.projectId),
    )
    .sort((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const config = useEnvironmentServerConfig(environmentId);
  const destinationLabel = useScheduledTaskDestinationLabel(environmentId, draft.threadId);
  // Bound runs use the thread's current model, so the locked row shows that one.
  const shownSelection =
    draft.threadId === null ? draft.modelSelection : (boundThread?.modelSelection ?? null);
  const modelOptions = buildModelOptions(config, null, undefined, draft.projectId);
  // Existing webhook tasks keep the option so they can still switch to a timer.
  const webhookDenial = managedCapabilityDenial(config?.managedPolicy, "webhookTasks");
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
    reportFailure: false,
  });
  const submissionPending = useRef(false);
  const [timePickerOpen, setTimePickerOpen] = useState(false);
  const [runAtPicker, setRunAtPicker] = useState<"date" | "time" | null>(null);
  const taskMissing =
    draft.task !== null &&
    tasks.data !== null &&
    !tasks.data.tasks.some((task) => task.id === draft.task?.id);
  const runAtZone = scheduleTimeZoneLabel(tasks.data?.timeZone);
  const environmentUnavailable = !availableTargets.some(
    (target) => target.environmentId === environmentId,
  );
  const canReadThreads = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const reviewThreadShells = useWatchedEventThreads(environmentId, draft.review?.threadIds);
  const archivedReviewThreads = useScheduledTaskArchivedThreads(
    !environmentUnavailable &&
      canReadThreads &&
      draft.review &&
      reviewThreadShells.length < draft.review.threadIds.length
      ? environmentId
      : null,
  );
  const reviewTargetThreads = new Map<
    ThreadId,
    { readonly projectId: ProjectId; readonly title: string }
  >(archivedReviewThreads.threads.map((thread) => [thread.id, thread]));
  for (const thread of reviewThreadShells) reviewTargetThreads.set(thread.id, thread);
  const missingReviewTargets =
    draft.task === null && !environmentUnavailable && canReadThreads
      ? (draft.review?.threadIds ?? []).filter((id) => !reviewTargetThreads.has(id))
      : [];
  // Search results may leave the shell when the picker closes.
  const reviewTargetMetadata = useEnvironmentQuery(
    missingReviewTargets.length > 0
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: missingReviewTargets },
        })
      : null,
  );
  for (const id of missingReviewTargets) {
    const thread = reviewTargetMetadata.data?.[id];
    if (thread?.projectId != null)
      reviewTargetThreads.set(id, { title: thread.title, projectId: thread.projectId });
  }

  const failure = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(title, String(squashAtomCommandFailure(result)));
    }
  };

  const offersOnce =
    config?.environment.capabilities.oneTimeSchedules === true ||
    draft.task?.schedule.type === "once";
  const offersThreadModes = config?.environment.capabilities.scheduledTaskThreadModes === true;
  const supportsMultipleTriggerProjects =
    config?.environment.capabilities.automationTriggerProjects === true;
  const offersLimits = config?.environment.capabilities.automations === true;
  // Only new tasks become event tasks here; a saved event task keeps the option.
  const createsEventTrigger = draft.task?.schedule.type !== "event";
  const offersEvent =
    draft.schedule.mode === "event" ||
    !createsEventTrigger ||
    (draft.task === null && config?.environment.capabilities.eventTriggers === true);
  const scheduleOptions = [
    { value: "fixed_time" as const, label: "At a time" },
    // Older servers reject one-time schedules on save.
    ...(offersOnce || draft.schedule.mode === "once"
      ? [{ value: "once" as const, label: "Once" }]
      : []),
    { value: "interval" as const, label: "Interval" },
    ...(config?.environment.capabilities.cronSchedules === true || draft.schedule.mode === "cron"
      ? [{ value: "cron" as const, label: "Cron" }]
      : []),
    ...(webhookDenial === undefined || draft.schedule.mode === "webhook"
      ? [{ value: "webhook" as const, label: "On webhook" }]
      : []),
    ...(offersEvent ? [{ value: "event" as const, label: "Event" }] : []),
  ];
  const selectScheduleMode = (mode: Draft["schedule"]["mode"]) => {
    setTimePickerOpen(false);
    setRunAtPicker(null);
    setDraft((current) => ({
      ...current,
      prompt:
        mode === "webhook" && !current.prompt.trim() ? DEFAULT_WEBHOOK_PROMPT : current.prompt,
      schedule: {
        ...current.schedule,
        mode,
        ...(mode === "event" && current.schedule.event === undefined
          ? { event: newEventTriggerDraft() }
          : {}),
        runAt:
          mode === "once" && !current.schedule.runAt
            ? new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000).toISOString()
            : current.schedule.runAt,
      },
    }));
  };
  // No review runner without automations, but edits made before it went away stay undoable.
  const offersReviewSettings = offersLimits || reviewSettingsEdited(draft);
  const offersAgentChoice = draft.task === null && (offersLimits || draft.review !== undefined);
  const newContextReview = draft.task === null && draft.review?.saved.kind === "context-review";
  const grantTask = tasks.data?.tasks.find((task) => task.id === draft.task?.id) ?? draft.task;
  const subagentModels = grantTask?.grant?.subagents?.models ?? [];
  const worktreeProvider = config?.settings?.worktreeProvider ?? "weave";
  const workspace = draftWorkspace(draft, worktreeProvider);
  const allowsNewWorktree = worktreeProvider === "weave";
  const retainsWorktree = draft.task?.workspaceStrategy.type === "worktree";
  const worktreeLabel = allowsNewWorktree ? "New worktree" : "Keep scheduled worktree";
  const configuresRunThread = draftConfiguresRunThread(draft);
  const save = async () => {
    const current = readEditor();
    if (!current || current.environmentId !== environmentId) return;
    const draft = draftWithResolvedEventTrigger(withLiveProject(current.draft));
    const savedWorkspace = draft.task?.workspaceStrategy;
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      submissionPending.current ||
      saving ||
      dictationPending ||
      taskMissing ||
      environmentUnavailable
    )
      return;
    // A task update can be delivered before React commits the matching render.
    const taskResult = appAtomRegistry.get(tasksAtom);
    const liveTasks = AsyncResult.getOrElse(taskResult, () => null);
    const liveTask = liveTasks?.tasks.find((task) => task.id === draft.task?.id);
    const schedule = scheduleFromDraft(
      draft.schedule.mode === "webhook" && liveTask?.schedule.type === "webhook"
        ? { ...draft.schedule, signature: liveTask.schedule.signature }
        : draft.schedule,
    );
    if (draft.schedule.mode === "once" && !offersOnce) {
      Dialog.alert(
        "Once is not available here",
        `This environment runs an older version of ${APP_BASE_NAME}. Update it to schedule a one-time task, or pick another schedule.`,
      );
      return;
    }
    const parsedFilters = parseWebhookFilterDrafts(draft.schedule.filters);
    if (draft.schedule.mode === "webhook" && "error" in parsedFilters) {
      Dialog.alert("Invalid filter", parsedFilters.error);
      return;
    }
    const event = draft.schedule.mode === "event" ? draft.schedule.event : undefined;
    const eventPresentation =
      event === undefined
        ? null
        : appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId));
    const liveEventCapabilities = eventPresentation?.serverConfig?.environment.capabilities;
    if (
      event !== undefined &&
      createsEventTrigger &&
      (eventPresentation?.connection.phase !== "connected" ||
        liveEventCapabilities?.eventTriggers !== true)
    ) {
      Dialog.alert(
        "Event triggers are not available here",
        `Reconnect this environment, or update it if it runs an older version of ${APP_BASE_NAME}. You can also pick another schedule.`,
      );
      return;
    }
    if (event !== undefined && eventTriggerErrors(event).length > 0) {
      Dialog.alert("Invalid event trigger", eventTriggerErrors(event).join("\n"));
      return;
    }
    const triggerProjects = event?.projectIds;
    if (
      event &&
      triggerProjects &&
      !event.includeDescendants &&
      event.threadIds.length > 0 &&
      event.threadIds.every((id) =>
        watchedThreads.some(
          (thread) => thread.id === id && !triggerProjects.includes(thread.projectId),
        ),
      ) &&
      eventTriggerThreadScopeChanged(event)
    ) {
      Dialog.alert(
        "No matching watched threads",
        "Choose a trigger project that contains a watched thread, or update the watched threads.",
      );
      return;
    }
    if (
      event !== undefined &&
      liveEventCapabilities?.automationTriggerProjects !== true &&
      eventTriggerNeedsMultipleProjects(event)
    ) {
      Dialog.alert(
        "One trigger project only",
        `This environment runs an older version of ${APP_BASE_NAME} that watches one trigger project. Update it, or choose one project.`,
      );
      return;
    }
    const limitsEdited = draftOffersLimits(draft) && editedLimitFields(draft).length > 0;
    if (limitsEdited) {
      // The subscription remains open after delivering a successful task list.
      if (draft.task !== null && (!AsyncResult.isSuccess(taskResult) || liveTask === undefined)) {
        Dialog.alert(
          "Current limits unavailable",
          "Wait for this automation's settings to load, then try saving again.",
        );
        return;
      }
      if (!draftOffersLimits({ task: liveTask ?? null })) {
        Dialog.alert("Now a review automation", "Reopen it to see its current settings.");
        return;
      }
      const livePresentation = appAtomRegistry.get(
        environmentPresentations.presentationAtom(environmentId),
      );
      if (
        livePresentation?.connection.phase !== "connected" ||
        livePresentation.serverConfig?.environment.capabilities.automations !== true
      ) {
        Dialog.alert(
          "Limits are not available here",
          `Reconnect this environment, or update it if it runs an older version of ${APP_BASE_NAME}. You can also undo your limit changes.`,
        );
        return;
      }
      const limitErrors = limitsDraftErrors(draft.limits);
      if (limitErrors.length > 0) {
        Dialog.alert("Invalid limits", limitErrors.map((error) => error.message).join("\n"));
        return;
      }
    }
    let reviewAgent: ScheduledTaskReviewAgent | undefined;
    if (draft.task === null && draft.review) {
      const livePresentation = appAtomRegistry.get(
        environmentPresentations.presentationAtom(environmentId),
      );
      if (
        livePresentation?.connection.phase !== "connected" ||
        livePresentation.serverConfig?.environment.capabilities.automations !== true
      ) {
        Dialog.alert(
          "Review automations are not available here",
          `Reconnect this environment, or update it if it runs an older version of ${APP_BASE_NAME}. You can also make the task run an agent.`,
        );
        return;
      }
      const reviewErrors = reviewSettingsErrors(draft.review);
      const agent = newReviewAgentFromDraft(draft.review);
      if (reviewErrors.length > 0 || !agent) {
        Dialog.alert(
          "Invalid review settings",
          reviewErrors.length > 0
            ? reviewErrors.map((error) => error.message).join("\n")
            : "Check the rules and instruction files, then try again.",
        );
        return;
      }
      if (
        draft.projectId !== null &&
        agent.targets.threadIds.some(
          (id) => reviewTargetThreads.get(id)?.projectId !== draft.projectId,
        )
      ) {
        Dialog.alert(
          "Review targets unavailable",
          reviewTargetMetadata.isPending
            ? "Wait for the selected threads to load, then try again."
            : "Choose target threads in this automation's project, or remove the unavailable selections.",
        );
        return;
      }
      reviewAgent = agent;
    } else if (reviewSettingsEdited(draft)) {
      // The subscription remains open after delivering a successful task list.
      if (!AsyncResult.isSuccess(taskResult)) {
        Dialog.alert(
          "Current review settings unavailable",
          "Wait for this automation's settings to load, then try saving again.",
        );
        return;
      }
      if (liveTask === undefined) {
        Dialog.alert("Automation no longer exists", "It was deleted after this form opened.");
        return;
      }
      if (liveTask.agent?.type !== "review") {
        Dialog.alert("No longer a review automation", "Reopen it to see its current settings.");
        return;
      }
      if (liveTask.agent.kind !== draft.review?.saved.kind) {
        Dialog.alert("Review type changed", "Reopen it to edit its current review settings.");
        return;
      }
      const livePresentation = appAtomRegistry.get(
        environmentPresentations.presentationAtom(environmentId),
      );
      if (
        livePresentation?.connection.phase !== "connected" ||
        livePresentation.serverConfig?.environment.capabilities.automations !== true
      ) {
        Dialog.alert(
          "Review settings are not available here",
          `Reconnect this environment, or update it if it runs an older version of ${APP_BASE_NAME}. You can also undo your review changes.`,
        );
        return;
      }
      const reviewErrors = draft.review ? reviewSettingsErrors(draft.review) : [];
      const update = reviewAgentUpdateFromDraft(draft, liveTask.agent);
      if (reviewErrors.length > 0 || !update) {
        Dialog.alert(
          "Invalid review settings",
          reviewErrors.length > 0
            ? reviewErrors.map((error) => error.message).join("\n")
            : "Check the rules and instruction files, then try again.",
        );
        return;
      }
      reviewAgent = update;
    }
    if (draft.schedule.mode === "cron" && schedule === null) {
      Dialog.alert("Invalid cron expression", "Enter five fields, such as */5 * * * *.");
      return;
    }
    if (draft.schedule.mode === "webhook" && schedule === null) {
      Dialog.alert(
        "Invalid webhook settings",
        "Each dedupe key must contain a valid request placeholder. The coalesce window must be whole seconds from 10 to 3600, or blank.",
      );
      return;
    }
    const destinationError = draftDestinationError(draft);
    if (destinationError !== null) {
      Dialog.alert("Choose another destination", destinationError);
      return;
    }
    const missingCheckout =
      draftWorkspace(draft, worktreeProvider) === "existing_worktree" && !draft.checkoutPath.trim();
    if (
      !draft.title.trim() ||
      (!draft.prompt.trim() && !draft.review) ||
      !draft.projectId ||
      !draft.modelSelection ||
      !schedule ||
      (missingCheckout && draftConfiguresRunThread(draft))
    ) {
      Dialog.alert(
        "Incomplete automation",
        draft.review
          ? "Add a name, project, model, and valid schedule."
          : "Add a name, prompt, project, model, valid schedule, and checkout path if needed.",
      );
      return;
    }
    if (!projects.some((project) => project.id === draft.projectId)) {
      Dialog.alert("Project unavailable", "Choose a project in this environment.");
      return;
    }
    // Edited limits apply over the live grant, so fields changed elsewhere since opening stay.
    const grant = grantUpdateFromDraft(draft, liveTask?.grant);
    const input: ScheduledTaskUpsertInput = {
      ...(draft.task ? { id: draft.task.id, requireExisting: true } : {}),
      title: draft.title.trim(),
      prompt:
        draft.task === null && draft.review ? REVIEW_PROMPT : draft.prompt.trim() || REVIEW_PROMPT,
      projectId: draft.projectId,
      modelSelection: withImplicitFastModeSelection(draft.modelSelection, config?.providers ?? []),
      schedule,
      enabled: draft.enabled && !(draft.task === null && reviewAgent?.kind === "context-review"),
      threadId: draft.threadId,
      ...(draft.task !== null && draft.detachFromThread ? { detachFromThread: true } : {}),
      ...(offersThreadModes ? { threadMode: draft.threadMode } : {}),
      // The triggering thread ignores the workspace, so a hidden, unfinished checkout saves as root.
      workspaceStrategy:
        draftWorkspace(draft, worktreeProvider) === "root" || missingCheckout
          ? { type: "root" }
          : draftWorkspace(draft, worktreeProvider) === "existing_worktree"
            ? { type: "existing_worktree", worktreePath: draft.checkoutPath.trim() }
            : !allowsNewWorktree && savedWorkspace?.type === "worktree"
              ? savedWorkspace
              : {
                  type: "worktree",
                  baseRef: draft.baseRef.trim() || "main",
                  startFromOrigin: draft.startFromOrigin,
                },
      // Tasks have no mode picker; a mode above the administrator's ceiling is refused.
      runtimeMode:
        clampManagedRuntimeMode(config?.managedPolicy, draft.runtimeMode) ?? draft.runtimeMode,
      interactionMode: draft.task?.interactionMode ?? "default",
      ...(grant === undefined ? {} : { grant }),
      // Omitted, the server keeps the stored agent, including review edits made elsewhere.
      ...(reviewAgent === undefined ? {} : { agent: reviewAgent }),
      creationSource: draft.task?.creationSource ?? "mobile",
    };
    submissionPending.current = true;
    setSaving(true);
    const result = await upsert({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      submissionPending.current = false;
      failure("Could not save automation", result);
      return;
    }
    onSaved();
  };

  return (
    <View className="gap-5">
      <View
        className="gap-5"
        pointerEvents={saving ? "none" : "auto"}
        accessibilityElementsHidden={saving}
        importantForAccessibility={saving ? "no-hide-descendants" : "auto"}
      >
        {taskMissing ? (
          <Text className="px-1 text-base text-danger-foreground">This task no longer exists.</Text>
        ) : null}

        {environmentUnavailable ? (
          <Text className="px-1 text-base text-danger-foreground">
            This environment is disconnected. Reconnect before saving.
          </Text>
        ) : null}
        <SettingsSection>
          <SelectRow
            label="Runs on"
            value={environmentLabel}
            valueIcon={
              <EnvironmentMachineSymbol
                kind={resolveEnvironmentMachineKind(config)}
                size={18}
                tintColorClassName="accent-foreground-muted"
              />
            }
            actions={
              draft.task || saving || dictationPending
                ? []
                : availableTargets.map((target) => ({
                    id: target.environmentId,
                    title: target.label,
                    image:
                      ENVIRONMENT_MACHINE_SYMBOLS[
                        resolveEnvironmentMachineKind(target.serverConfig)
                      ],
                    state: target.environmentId === environmentId ? "on" : undefined,
                  }))
            }
            onSelect={(id) => {
              const target = availableTargets.find((entry) => entry.environmentId === id);
              if (target) onChangeEnvironment(target);
            }}
          />
        </SettingsSection>
        <SettingsSection title="Automation">
          <FormField
            label="Name"
            disabled={saving}
            value={draft.title}
            placeholder="Check for issues"
            onChange={(title) => setDraft((current) => ({ ...current, title }))}
          />
          {offersAgentChoice ? (
            <SelectRow
              label="Each run"
              value={AGENT_LABELS[draft.review ? "review" : "turn"]}
              borderTop
              actions={
                saving || dictationPending
                  ? []
                  : (["turn", "review"] as const).map((agent) => ({
                      id: agent,
                      title: AGENT_LABELS[agent],
                      state:
                        (agent === "review") === Boolean(draft.review)
                          ? ("on" as const)
                          : undefined,
                    }))
              }
              onSelect={(id) => {
                if (id === "turn" || id === "review")
                  setEnvironmentDraft((current) => changeDraftAgent(current, id, uuidv4()));
              }}
            />
          ) : null}
          {draft.review ? null : promptField}
        </SettingsSection>

        {configuresRunThread ? (
          <SettingsSection
            title="Context"
            footer={
              draft.review?.saved.kind === "context-review"
                ? "Context use reviews need a Claude Haiku model."
                : undefined
            }
          >
            <SelectRow
              label="Project"
              value={
                projects.find((project) => project.id === draft.projectId)?.title ??
                (projects.length ? "Choose project" : "No projects available")
              }
              actions={projects.map((project) => ({
                id: project.id,
                title: project.title,
                state: project.id === draft.projectId ? "on" : undefined,
              }))}
              onSelect={(id) => {
                const project = projects.find((item) => item.id === id);
                if (!project) return;
                setEnvironmentDraft((current) => {
                  const keepsExplicitModel =
                    current.modelSelectionIsExplicit &&
                    (current.modelSelection === null ||
                      !config?.settings ||
                      resolveProjectProviderInstanceEnabled(
                        config.settings,
                        project.id,
                        current.modelSelection.instanceId,
                      ));
                  return {
                    ...changeDraftProject(current, project.id),
                    modelSelection: keepsExplicitModel
                      ? current.modelSelection
                      : scheduledTaskDefaultModel(config, project),
                    modelSelectionIsExplicit: keepsExplicitModel,
                  };
                });
              }}
            />
            <PickerRow
              label="Model"
              borderTop
              value={
                modelOptions.find(
                  (option) =>
                    option.selection.instanceId === shownSelection?.instanceId &&
                    option.selection.model === shownSelection?.model,
                )?.label ??
                shownSelection?.model ??
                (modelOptions.length ? "Choose model" : "No models available")
              }
              onPress={() => navigation.navigate("SettingsScheduledTaskModel")}
              // The saved selection only seeds new threads; bound runs ignore it.
              disabled={
                saving || dictationPending || environmentUnavailable || draft.threadId !== null
              }
            />
          </SettingsSection>
        ) : null}

        {!draft.review ? (
          <SettingsSection
            title="Destination"
            footer={
              draft.threadMode === "triggering_thread"
                ? "Each run queues its prompt in the thread whose event triggered it, as a message from this automation. That thread's agent acts on it in its next turn."
                : draft.threadMode === "new_thread"
                  ? "Each run starts a new thread."
                  : `${
                      draft.threadMode === "continue"
                        ? "Runs continue one conversation."
                        : "Runs share one thread, each in a fresh session without earlier runs' context."
                    }${
                      draft.threadId === null ? " The first run starts the thread." : ""
                    } Deleting it also deletes this task.`
            }
          >
            {offersThreadModes ? (
              <SelectRow
                label="Runs go to"
                value={THREAD_MODE_LABELS[draft.threadMode]}
                // Only an event trigger has a thread that triggered the run.
                actions={(Object.keys(THREAD_MODE_LABELS) as ScheduledTaskThreadMode[])
                  .filter(
                    (mode) =>
                      mode !== "triggering_thread" ||
                      draft.schedule.mode === "event" ||
                      draft.threadMode === mode,
                  )
                  .map((mode) => ({
                    id: mode,
                    title: THREAD_MODE_LABELS[mode],
                    state: draft.threadMode === mode ? "on" : undefined,
                  }))}
                onSelect={(id) => {
                  if (id === "new_thread" || id === "triggering_thread")
                    setDraft((current) => ({ ...unbindDraftFromThread(current), threadMode: id }));
                  else if (id === "continue" || id === "fresh_session")
                    setDraft((current) => ({ ...current, threadMode: id }));
                }}
              />
            ) : null}
            {!offersThreadModes ||
            (draft.threadMode !== "new_thread" && draft.threadMode !== "triggering_thread") ? (
              <PickerRow
                label="Thread"
                borderTop={offersThreadModes}
                value={
                  draft.threadId === null && draft.threadMode !== "new_thread"
                    ? "Started by the first run"
                    : destinationLabel
                }
                onPress={() => navigation.navigate("SettingsScheduledTaskThread")}
                disabled={!draft.projectId || saving || dictationPending || environmentUnavailable}
              />
            ) : null}
          </SettingsSection>
        ) : null}

        {draft.review || !configuresRunThread ? null : (
          <SettingsSection title="Workspace">
            <SelectRow
              label="Run in"
              value={
                workspace === "worktree"
                  ? worktreeLabel
                  : workspace === "root"
                    ? "Project checkout"
                    : "Specific checkout"
              }
              actions={[
                ...(allowsNewWorktree || retainsWorktree
                  ? [
                      {
                        id: "worktree",
                        title: worktreeLabel,
                        state: workspace === "worktree" ? ("on" as const) : undefined,
                      },
                    ]
                  : []),
                {
                  id: "root",
                  title: "Project checkout",
                  state: workspace === "root" ? "on" : undefined,
                },
                {
                  id: "existing_worktree",
                  title: "Specific checkout",
                  state: workspace === "existing_worktree" ? "on" : undefined,
                },
              ]}
              onSelect={(id) => {
                if (id === "worktree" || id === "root" || id === "existing_worktree")
                  setDraft((current) => ({ ...current, workspace: id }));
              }}
            />
            {workspace === "worktree" ? (
              <PickerRow
                label="Base branch"
                value={resolveNewTaskBranchLabel({
                  branchName: draft.baseRef,
                  startFromOrigin: draft.startFromOrigin,
                  workspaceMode: "worktree",
                })}
                borderTop
                disabled={
                  !allowsNewWorktree ||
                  !draft.projectId ||
                  saving ||
                  dictationPending ||
                  environmentUnavailable
                }
                onPress={() => navigation.navigate("SettingsScheduledTaskBranch")}
              />
            ) : null}
            {workspace === "existing_worktree" ? (
              <FormField
                label="Checkout path"
                disabled={saving}
                value={draft.checkoutPath}
                borderTop
                onChange={(checkoutPath) =>
                  setEnvironmentDraft((current) => ({
                    ...current,
                    checkoutPath: resolvePastedPath(current.checkoutPath, checkoutPath),
                  }))
                }
              />
            ) : null}
          </SettingsSection>
        )}

        <SettingsSection title="Schedule">
          {offersEvent ? (
            <SelectRow
              label="Schedule type"
              value={
                scheduleOptions.find(({ value }) => value === draft.schedule.mode)?.label ?? ""
              }
              actions={
                saving
                  ? []
                  : scheduleOptions.map(({ value, label }) => ({
                      id: value,
                      title: label,
                      state: value === draft.schedule.mode ? ("on" as const) : undefined,
                    }))
              }
              onSelect={(id) => {
                const option = scheduleOptions.find(({ value }) => value === id);
                if (option) selectScheduleMode(option.value);
              }}
            />
          ) : (
            <View className="px-4 py-3">
              <SegmentedControl
                variant="card"
                options={scheduleOptions}
                selected={draft.schedule.mode}
                onSelect={selectScheduleMode}
              />
            </View>
          )}
          {draft.schedule.mode === "fixed_time" ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Time, ${formatTime(draft.schedule.timeOfDay)}${
                  runAtZone ? ` ${runAtZone}` : ""
                }`}
                onPress={() => setTimePickerOpen((open) => !open)}
                className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
              >
                <Text textRole="body" className="text-foreground">
                  Time
                </Text>
                <Text
                  textRole="footnote"
                  className="min-w-0 flex-1 text-right text-foreground-muted"
                >
                  {formatTime(draft.schedule.timeOfDay)}
                  {runAtZone ? ` ${runAtZone}` : ""}
                </Text>
                <SymbolView
                  name="chevron.right"
                  size={14}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </Pressable>
              {timePickerOpen ? (
                <DateTimePicker
                  value={timePickerValue(draft.schedule.timeOfDay)}
                  mode="time"
                  display={Platform.OS === "ios" ? "spinner" : "default"}
                  onDismiss={() => setTimePickerOpen(false)}
                  onValueChange={(_, selected) => {
                    const timeOfDay = `${String(selected.getHours()).padStart(2, "0")}:${String(selected.getMinutes()).padStart(2, "0")}`;
                    setDraft((current) => ({
                      ...current,
                      schedule: { ...current.schedule, timeOfDay },
                    }));
                  }}
                />
              ) : null}
              <SelectRow
                label="Repeat"
                value={repeatLabel(draft.schedule.weekdays)}
                borderTop
                actions={[
                  {
                    id: "every_day",
                    title: "Every day",
                    state: draft.schedule.weekdays.length === 7 ? "on" : undefined,
                  },
                  {
                    id: "weekdays",
                    title: "Weekdays",
                    state: repeatLabel(draft.schedule.weekdays) === "Weekdays" ? "on" : undefined,
                  },
                  ...DAYS.map((day) => ({
                    id: String(day.index),
                    title: day.label,
                    attributes: { keepsMenuPresented: true },
                    state: draft.schedule.weekdays.includes(day.index)
                      ? ("on" as const)
                      : undefined,
                  })),
                ]}
                onSelect={(id) => {
                  setDraft((current) => {
                    const weekdays =
                      id === "every_day"
                        ? DAYS.map((day) => day.index)
                        : id === "weekdays"
                          ? [1, 2, 3, 4, 5]
                          : (() => {
                              const day = DAYS.find((item) => String(item.index) === id);
                              if (!day) return current.schedule.weekdays;
                              return current.schedule.weekdays.includes(day.index)
                                ? current.schedule.weekdays.filter((index) => index !== day.index)
                                : [...current.schedule.weekdays, day.index];
                            })();
                    return { ...current, schedule: { ...current.schedule, weekdays } };
                  });
                }}
              />
            </>
          ) : draft.schedule.mode === "webhook" && webhookDenial !== undefined && draft.enabled ? (
            <Text className="border-t border-border-subtle px-4 py-3 text-sm text-foreground-muted">
              {`${webhookDenial} Switch the task to a timer, or turn it off, to save it.`}
            </Text>
          ) : draft.schedule.mode === "cron" ? (
            <>
              <FormField
                label="Cron expression"
                value={draft.schedule.cronExpression ?? ""}
                disabled={saving}
                borderTop
                onChange={(cronExpression) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, cronExpression },
                  }))
                }
              />
              <Text className="px-4 pb-3 text-sm text-foreground-muted">
                Five fields in the environment time zone. For example, */5 * * * * runs every five
                minutes.
              </Text>
            </>
          ) : draft.schedule.mode === "once" ? (
            (["date", "time"] as const).map((field) => {
              const runAt = new Date(draft.schedule.runAt);
              const label = field === "date" ? formatRunAtDate(runAt) : formatRunAtTime(runAt);
              return (
                <View key={field}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${field === "date" ? "Date" : "Time"}, ${label}`}
                    onPress={() => setRunAtPicker((open) => (open === field ? null : field))}
                    className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
                  >
                    <Text textRole="body" className="text-foreground">
                      {field === "date" ? "Date" : "Time"}
                    </Text>
                    <Text
                      textRole="footnote"
                      className="min-w-0 flex-1 text-right text-foreground-muted"
                    >
                      {label}
                    </Text>
                    <SymbolView
                      name="chevron.right"
                      size={14}
                      tintColorClassName="accent-chevron"
                      type="monochrome"
                    />
                  </Pressable>
                  {runAtPicker === field ? (
                    <DateTimePicker
                      value={runAt}
                      mode={field}
                      display={Platform.OS === "ios" ? "spinner" : "default"}
                      onDismiss={() => setRunAtPicker(null)}
                      onValueChange={(_, selected) => {
                        // Android shows a dialog that closes on pick; iOS stays inline.
                        if (Platform.OS === "android") setRunAtPicker(null);
                        setDraft((current) => ({
                          ...current,
                          schedule: { ...current.schedule, runAt: selected.toISOString() },
                        }));
                      }}
                    />
                  ) : null}
                </View>
              );
            })
          ) : draft.schedule.mode === "event" ? (
            draft.schedule.event === undefined ? null : (
              <EventTriggerFields
                environmentId={environmentId}
                event={eventTriggerForRunProject(draft.schedule.event, draft.projectId)}
                watchedThreads={watchedThreads}
                supportsMultipleProjects={supportsMultipleTriggerProjects}
                disabled={!canOperate || saving || environmentUnavailable}
                onChange={(update) =>
                  setEnvironmentDraft((current) =>
                    updateEventTrigger(current, (event) => update(event, current.projectId)),
                  )
                }
                onChangeKind={
                  createsEventTrigger
                    ? (kind) =>
                        setEnvironmentDraft((current) => changeDraftEventKind(current, kind))
                    : undefined
                }
                onAddThreads={() => navigation.navigate("SettingsScheduledTaskEventThreads")}
              />
            )
          ) : draft.schedule.mode === "webhook" ? (
            <>
              <WebhookScheduleDetails
                environmentId={environmentId}
                // Use the live row for rotated URLs; hide the URL once a loaded list no longer contains the task.
                task={
                  tasks.data
                    ? (tasks.data.tasks.find((task) => task.id === draft.task?.id) ?? null)
                    : draft.task
                }
                signatureConfigured={draft.schedule.signature !== null}
                disabled={!canOperate || saving || environmentUnavailable}
              />
              <WebhookFilterRows
                filters={draft.schedule.filters}
                disabled={saving}
                onChange={(update) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, filters: update(current.schedule.filters) },
                  }))
                }
              />
              <FormField
                label="Duplicate request key"
                value={draft.schedule.replayKey}
                placeholder="{{headers.delivery-id}}"
                disabled={saving}
                borderTop
                onChange={(replayKey) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, replayKey },
                  }))
                }
              />
              <Text className="px-4 pb-3 text-sm text-foreground-muted">
                Requests with the same key run only once within 7 days.
              </Text>
              <FormField
                label="Coalesce key template"
                value={draft.schedule.coalesceKey}
                placeholder="{{body.id}}"
                disabled={saving}
                borderTop
                onChange={(coalesceKey) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, coalesceKey },
                  }))
                }
              />
              <FormField
                label="Coalesce window (seconds, 10–3600)"
                value={draft.schedule.coalesceWindowSeconds}
                placeholder="120"
                keyboardType="number-pad"
                disabled={saving}
                borderTop
                onChange={(coalesceWindowSeconds) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, coalesceWindowSeconds },
                  }))
                }
              />
              <Text className="px-4 pb-3 text-sm text-foreground-muted">
                Coalescing runs the latest payload when the window from the first delivery closes.
                Empty keys run normally.
              </Text>
            </>
          ) : (
            <>
              <FormField
                label="Minutes between runs"
                value={draft.schedule.intervalMinutes}
                keyboardType="decimal-pad"
                disabled={saving}
                borderTop
                onChange={(intervalMinutes) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, intervalMinutes },
                  }))
                }
              />
              {!(parseIntervalMinutes(draft.schedule.intervalMinutes) >= 1) ? (
                <Text className="px-4 pb-3 text-sm text-danger-foreground">
                  Intervals must be at least 1 minute. Update this interval before saving.
                </Text>
              ) : draft.task?.schedule.type === "interval" &&
                draft.task.schedule.everyMs < 60_000 ? (
                <Text className="px-4 pb-3 text-sm text-foreground-muted">
                  This automation previously ran more than once per minute. Saving requires an
                  interval of at least 1 minute.
                </Text>
              ) : null}
            </>
          )}
          <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
            <Text textRole="body" className="min-w-0 flex-1 text-foreground">
              Enabled
            </Text>
            <ThemedSwitch
              accessibilityLabel="Automation enabled"
              disabled={newContextReview}
              value={draft.enabled && !newContextReview}
              onValueChange={(enabled) =>
                setEnvironmentDraft((current) => ({
                  ...current,
                  enabled:
                    enabled &&
                    !(current.task === null && current.review?.saved.kind === "context-review"),
                }))
              }
            />
          </View>
          {newContextReview ? (
            <Text className="px-4 pb-3 text-sm text-foreground-muted">
              Context use reviews start paused. You can resume this one after creating it.
            </Text>
          ) : null}
        </SettingsSection>
        {draft.schedule.mode === "fixed_time" ? (
          <Text className="px-2 text-sm text-foreground-muted">
            Time uses the environment's time zone, which may differ from your phone's.
          </Text>
        ) : null}
        {draftOffersLimits(draft) &&
        draftOffersLimits({ task: grantTask }) &&
        (offersLimits || editedLimitFields(draft).length > 0) ? (
          <LimitFields
            limits={draft.limits}
            costNotice={
              grantTask != null && draft.modelSelection?.model === grantTask.modelSelection.model
                ? costLimitNotice(grantTask)
                : null
            }
            eventTrigger={draft.schedule.mode === "event"}
            subagentModels={subagentModels}
            disabled={!canOperate || saving || environmentUnavailable}
            onChange={(field, value) =>
              setDraft((current) => ({
                ...current,
                limits: { ...current.limits, [field]: value },
              }))
            }
          />
        ) : null}
        {draft.review ? (
          <ReviewSettingsFields
            review={draft.review}
            taskProjectId={draft.projectId}
            targetThreads={reviewTargetThreads}
            threadEventTrigger={
              draft.schedule.mode === "event" && draft.schedule.event !== undefined
            }
            disabled={!canOperate || saving || environmentUnavailable || !offersReviewSettings}
            unavailableMessage={
              config !== null && !offersLimits
                ? `This environment runs an older version of ${APP_BASE_NAME}. Update it to edit review settings here.`
                : null
            }
            onChangeKind={
              draft.task === null
                ? (kind) => setEnvironmentDraft((current) => changeNewReviewKind(current, kind))
                : undefined
            }
            onChange={(update) =>
              setEnvironmentDraft((current) => updateReviewSettings(current, update))
            }
            onAddThreads={() => navigation.navigate("SettingsScheduledTaskReviewThreads")}
          />
        ) : null}
      </View>
      <Button
        tone="primary"
        fullWidth
        loading={saving}
        disabled={
          !canOperate ||
          dictationPending ||
          taskMissing ||
          environmentUnavailable ||
          // The server refuses an enabled webhook task under this policy.
          (draft.enabled && draft.schedule.mode === "webhook" && webhookDenial !== undefined)
        }
        onPress={() => void save()}
        label={saving ? "Saving…" : draft.task ? "Save changes" : "Create automation"}
      />
    </View>
  );
}

function WebhookScheduleDetails({
  environmentId,
  task,
  signatureConfigured,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly signatureConfigured: boolean;
  readonly disabled: boolean;
}) {
  const [rotating, setRotating] = useState(false);
  const rotate = useAtomCommand(serverEnvironment.rotateScheduledTaskWebhookToken, {
    label: "scheduled task rotate webhook token",
    reportFailure: false,
  });
  const preparedConnection = usePreparedConnection(environmentId);
  const httpBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  const webhook = task?.schedule.type === "webhook" ? task.webhook : undefined;
  const resolved = webhook ? webhookAddress(webhook, httpBaseUrl) : null;
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      <Text className="text-sm text-foreground-muted">
        {
          "The prompt can use {{body.a.b}}, {{headers.name}}, {{query.name}}, {{body}} and {{request}}. The filled-in prompt is all the agent sees."
        }
      </Text>
      {task === null || resolved === null ? (
        <Text className="text-sm text-foreground-muted">Save the task to get its webhook URL.</Text>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Copy webhook URL"
            accessibilityHint="Copies the URL to the clipboard"
            disabled={!resolved.copyable}
            onPress={() => void tryCopyTextWithHaptic(resolved.address)}
            className="gap-1 active:opacity-70"
          >
            <Text textRole="body" className="text-foreground">
              {resolved.copyable ? "Webhook URL" : "Webhook path"}
            </Text>
            <Text className="text-sm text-foreground-muted" numberOfLines={2} selectable>
              {resolved.address}
            </Text>
          </Pressable>
          {resolved.note !== null ? (
            <Text className="text-sm text-foreground-muted">{resolved.note}</Text>
          ) : null}
          <Button
            label={rotating ? "Rotating…" : "Rotate URL"}
            tone="danger"
            disabled={disabled || rotating}
            onPress={() =>
              Dialog.alert("Rotate URL?", "The current URL stops working immediately.", [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Rotate",
                  style: "destructive",
                  onPress: () => {
                    setRotating(true);
                    void rotate({ environmentId, input: { id: task.id } }).then((result) => {
                      setRotating(false);
                      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                        Dialog.alert(
                          "Could not rotate URL",
                          String(squashAtomCommandFailure(result)),
                        );
                      }
                    });
                  },
                },
              ])
            }
            loading={rotating}
          />
        </>
      )}
      {signatureConfigured ? (
        <Text className="text-sm text-foreground-muted">
          Signature check configured on desktop/web.
        </Text>
      ) : null}
    </View>
  );
}

function EnvironmentTasks({
  environment,
  now,
  projectIds,
  onEdit,
}: {
  readonly environment: SettingsTarget;
  readonly now: number;
  readonly projectIds: readonly ProjectId[] | null;
  readonly onEdit: (task: ScheduledTask) => void;
}) {
  const environmentId = environment.environmentId;
  const capabilities = environment.serverConfig?.environment.capabilities;
  const canListAllRuns = capabilities?.automationRunHistory === true;
  const hasRunHistory = canListAllRuns || capabilities?.automations === true;
  const [history, setHistory] = useState<{ readonly taskId: ScheduledTask["id"] | null } | null>(
    null,
  );
  if (history !== null && !hasRunHistory) setHistory(null);
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const [deliveriesTaskId, setDeliveriesTaskId] = useState<ScheduledTask["id"] | null>(null);
  const visibleTasks = tasks.data?.tasks.filter(
    (task) =>
      listsAsAutomation(task) &&
      // The phone cannot show or edit these yet.
      scriptAutomationOf(task) === null &&
      (projectIds === null || projectIds.includes(task.projectId)),
  );
  const deliveriesTask = visibleTasks?.find(
    (task) => task.id === deliveriesTaskId && task.schedule.type === "webhook",
  );
  if (deliveriesTaskId !== null && tasks.isSuccess && deliveriesTask === undefined) {
    setDeliveriesTaskId(null);
  }
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run",
    reportFailure: false,
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
    reportFailure: false,
  });
  const selectDetail = useSelectWorkspaceDetail();
  const failure = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(title, String(squashAtomCommandFailure(result)));
    }
  };

  const act = async (task: ScheduledTask, action: "run" | "toggle" | "delete") => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result =
      action === "run"
        ? await runNow({ environmentId, input: { id: task.id } })
        : action === "toggle"
          ? await setEnabled({ environmentId, input: { id: task.id, enabled: !task.enabled } })
          : await remove({ environmentId, input: { id: task.id } });
    failure(`Could not ${action === "toggle" ? "update" : action} automation`, result);
  };

  return (
    <SettingsSection
      title={environment.label}
      trailing={
        canListAllRuns ? (
          <Button
            label="Run history"
            accessibilityLabel={`Run history for ${environment.label}`}
            tone="text"
            onPress={() => setHistory({ taskId: null })}
          />
        ) : undefined
      }
      titleIcon={
        <EnvironmentMachineSymbol
          kind={resolveEnvironmentMachineKind(environment.serverConfig)}
          size={16}
          tintColorClassName={
            Platform.OS === "android" ? "accent-primary" : "accent-foreground-muted"
          }
        />
      }
    >
      {tasks.error ? (
        <Text className="p-4 text-base text-danger-foreground">{tasks.error}</Text>
      ) : !tasks.data ? (
        <Text className="p-4 text-base text-foreground-muted">Loading tasks…</Text>
      ) : visibleTasks?.length === 0 ? (
        <Text className="p-4 text-base text-foreground-muted">
          {projectIds === null ? "No automations yet." : "No automations in this project."}
        </Text>
      ) : (
        visibleTasks?.map((task, index) => (
          <View
            key={task.id}
            className={
              index === 0
                ? "flex-row items-start gap-1 px-4 py-3"
                : "flex-row items-start gap-1 border-t border-border-subtle px-4 py-3"
            }
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Edit ${task.title}`}
              onPress={() => {
                onEdit(task);
              }}
              className="min-w-0 flex-1 gap-1 active:opacity-70"
            >
              <Text textRole="body" className="text-foreground" numberOfLines={1}>
                {task.title}
              </Text>
              <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                {describeSchedule(task, tasks.data?.timeZone)}
                {!task.enabled
                  ? " · Paused"
                  : task.nextRunAt
                    ? ` · ${formatNextScheduledTaskRun(
                        task.nextRunAt,
                        now,
                        // Only a daily schedule names a time in the computer's own zone.
                        task.schedule.type === "fixed_time" ? tasks.data?.timeZone : undefined,
                      )}`
                    : ""}
              </Text>
              {task.blockedByPolicy ? (
                <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                  {task.blockedByPolicy}
                </Text>
              ) : null}
              {task.lastRunError ? (
                <Text className="text-sm text-danger-foreground" numberOfLines={2}>
                  Last run failed: {task.lastRunError}
                </Text>
              ) : null}
            </Pressable>
            <Menu
              actions={[
                { id: "edit", title: "Edit" },
                ...(hasRunHistory ? [{ id: "history", title: "Run history" }] : []),
                ...(task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread"
                  ? [{ id: "thread", title: "Open thread" }]
                  : []),
                {
                  id: "toggle",
                  title: task.enabled ? "Pause" : "Resume",
                  attributes: { disabled: !canOperate },
                },
                task.schedule.type === "webhook"
                  ? { id: "deliveries", title: "Deliveries", attributes: { disabled: !canOperate } }
                  : { id: "run", title: "Run now", attributes: { disabled: !canOperate } },
                {
                  id: "delete",
                  title: "Delete",
                  attributes: { destructive: true, disabled: !canOperate },
                },
              ]}
              onPressAction={({ nativeEvent }) => {
                const action = nativeEvent.event;
                if (action === "edit") {
                  onEdit(task);
                } else if (action === "history" && hasRunHistory) {
                  setHistory({ taskId: task.id });
                } else if (action === "deliveries" && task.schedule.type === "webhook") {
                  if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
                    setDeliveriesTaskId(task.id);
                  }
                } else if (action === "thread" && task.threadId !== null) {
                  selectDetail({
                    name: "Thread",
                    params: {
                      environmentId: String(environmentId),
                      threadId: String(task.threadId),
                    },
                  });
                } else if (action === "delete") {
                  Dialog.alert("Delete automation?", task.title, [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Delete",
                      style: "destructive",
                      onPress: () => void act(task, "delete"),
                    },
                  ]);
                } else if (action === "toggle" || action === "run") {
                  void act(task, action);
                }
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Actions for ${task.title}`}
                className="h-11 w-11 items-center justify-center"
              >
                <SymbolView
                  name="ellipsis"
                  size={18}
                  tintColorClassName="accent-icon"
                  type="monochrome"
                />
              </Pressable>
            </Menu>
          </View>
        ))
      )}
      {history !== null && hasRunHistory ? (
        <ScheduledTaskHistorySheet
          environmentId={environmentId}
          environmentLabel={environment.label}
          canListAll={canListAllRuns}
          initialTaskId={history.taskId}
          projectFiltered={projectIds !== null}
          onClose={(threadId) => {
            setHistory(null);
            if (threadId !== null) {
              selectDetail({
                name: "Thread",
                params: { environmentId: String(environmentId), threadId: String(threadId) },
              });
            }
          }}
        />
      ) : null}
      {deliveriesTask ? (
        <ScheduledTaskWebhookDeliveriesSheet
          key={`${environmentId}:${deliveriesTask.id}`}
          environmentId={environmentId}
          task={deliveriesTask}
          onClose={() => setDeliveriesTaskId(null)}
        />
      ) : null}
    </SettingsSection>
  );
}
