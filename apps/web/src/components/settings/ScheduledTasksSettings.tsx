import { usePickableThreadShells } from "../../profiles/pickableThreads";
import { OnlyIn } from "../../profiles/OnlyIn";
import { refuseComputer, useOnlyProfileOn } from "../../profiles/otherComputers";
import { homeForNew } from "../../profiles/profiles";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@weave/client-runtime/connection";
import { AsyncResult } from "effect/reactivity";
import {
  ChevronDownIcon,
  Clock3Icon,
  CopyIcon,
  InboxIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type Dispatch, type ReactNode, type SetStateAction, useRef, useState } from "react";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertInput,
  ScheduledTaskWebhookDeliverySummary,
  ThreadId,
} from "@weave/contracts";
import {
  DEFAULT_WEBHOOK_PROMPT,
  emptyWebhookFilterDraft,
  parseWebhookFilterDrafts,
  removeWebhookFilterDraft,
  WEBHOOK_FILTER_OPS,
  type WebhookFilterDraft,
} from "@weave/client-runtime/scheduled-task-webhook";
import { scheduleTimeZoneLabel } from "@weave/client-runtime/scheduled-task-time-zone";
import {
  MAX_WEBHOOK_FILTERS,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ProviderInstanceId,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
  scriptAutomationOf,
  scriptAutomationPlaceholders,
} from "@weave/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";

import { formatRelativeTime } from "../../timestampFormat";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { requestConfirmDialog } from "../../confirmDialog";
import { webhookAddress } from "@weave/client-runtime/webhook-address";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNowMinute } from "../../hooks/useNowMinute";
import {
  useEnvironment,
  useEnvironmentHttpBaseUrl,
  type EnvironmentPresentation,
} from "../../state/environments";
import { useProjects, useQuietThreadShell, useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useThreadSearch } from "../../state/queries";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { channelsAtom } from "../../state/channels";
import { threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ConnectionStatusDot, connectionPhaseDotClassName } from "../ConnectionStatusDot";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  DEFAULT_EVENT_MAX_RUNS_PER_HOUR,
  DEFAULT_RUN_ENDED_COOLDOWN_SECONDS,
  MAX_EVENT_CONTEXT_PERCENT,
  MAX_EVENT_EVERY_TURNS,
  MAX_EVENT_FILTER_THREADS,
  MAX_EVENT_TOOL_NAME_LENGTH,
  MAX_GRANT_SUBAGENTS,
  costLimitNotice,
  isEventDrivenWake,
  managedCapabilityDenial,
} from "@weave/contracts";
import { resolvePastedPath } from "@weave/shared/path";
import { useManagedPolicy } from "~/state/managedPolicy";
import { ManagedNotice } from "../ManagedPolicy";
import { readEnvironmentScope } from "~/state/session";
import {
  SettingsScopeProvider,
  useOptionalSettingsScope,
  useSettingsScope,
} from "./SettingsScopeContext";
import { EnvironmentRow, useEnvironmentTransportLabel } from "./EnvironmentRow";
import { SettingsGroup } from "./SettingsGroup";
import {
  distinctEnvironmentLabel,
  distinctEnvironmentLabels,
} from "@weave/client-runtime/environment-labels";
import {
  EVENT_DRAFT_DEFAULTS,
  eventKindPatch,
  LIMIT_DRAFT_DEFAULTS,
  WEBHOOK_SIGNATURE_DEFAULTS,
  grantFromDraft,
  type LimitField,
  limitsDraftErrors,
  changeDraftProject,
  moveDraftToThread,
  scheduleDraftErrors,
  scheduledTaskPickerThreads,
  toDateTimeLocalValue,
  webhookDeliveryLabel,
  defaultScheduledTaskProjectId,
  listsScheduledTask,
  matchesScheduledTaskScope,
  intervalUnitLabels,
  scheduleFromDraft,
  scheduleLabel,
  scheduledTaskDefaultModel,
  WEEKDAY_LABELS,
  taskToDraft,
  unbindDraftFromThread,
  type DraftState,
  type ScheduleMode,
  type ScheduledTaskDraftPreset,
  type WorkspaceMode,
  scriptAgentFromDraft,
} from "./scheduledTasksSettings.logic";
import { ScriptAutomationFields } from "./ScriptAutomationFields";
import { updateScripts } from "../../state/scripts";
import { Label } from "../ui/label";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuCheckboxItem,
  MenuSeparator,
} from "../ui/menu";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyMedia } from "../ui/empty";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { randomUUID } from "../../lib/utils";
import { ReviewAgentFields } from "./ReviewAgentFields";
import {
  newReviewDraft,
  reviewAgentFromDraft,
  reviewDraftFromAgent,
  reviewModelKey,
} from "./reviewAgentDraft.logic";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ThreadSymbol, ThreadTitle } from "../ThreadTitle";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { searchableSetting } from "./settingsSearch";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
} from "./settingsLayout";
import { APP_BASE_NAME } from "~/branding";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

// Thread ids are trimmed, so the leading space keeps this from matching one.
const NEW_THREAD_DESTINATION = " new-thread";

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  worktree: "Create a new worktree",
  root: "Use the project checkout",
  existing_worktree: "Use a specific checkout",
};

const EMPTY_DRAFT: DraftState = {
  editingId: null,
  title: "",
  prompt: "",
  enabled: true,
  scheduleMode: "fixed",
  intervalCount: "15",
  intervalUnit: "minutes",
  timeOfDay: "09:00",
  runAt: "",
  savedRunAt: "",
  weekdays: new Set([1, 2, 3, 4, 5]),
  projectId: "",
  threadId: "",
  threadMode: "new_thread",
  workspaceMode: "worktree",
  baseRef: "main",
  startFromOrigin: true,
  existingWorktreePath: "",
  modelKey: "",
  runtimeMode: "full-access",
  interactionMode: "default",
  baseModelSelection: null,
  signatureEnabled: false,
  ...WEBHOOK_SIGNATURE_DEFAULTS,
  signatureSecret: "",
  replayKey: "",
  coalesceKey: "",
  coalesceWindowSeconds: "",
  filters: [],
  savedFilters: [],
  ...EVENT_DRAFT_DEFAULTS,
  review: null,
  script: null,
  ...LIMIT_DRAFT_DEFAULTS,
};

const EVENT_KIND_LABELS: Record<DraftState["eventKind"], string> = {
  run_ended: "A turn ends",
  thread_created: "A thread is created",
  thread_settled: "A thread settles",
  channel_post: "A post arrives in a channel",
};

function EventThreadChip({
  environmentId,
  threadId,
  disabled,
  onRemove,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const ref = scopeThreadRef(environmentId, threadId);
  const shell = useThreadShell(ref);
  // The shell can omit older settled threads; their family read still carries the title.
  const family = useEnvironmentQuery(
    shell === null ? threadFamilies.familyAtom(environmentId, threadId) : null,
  );
  const title =
    (shell ?? family.data?.threads.find((row) => row.id === threadId))?.title.trim() ||
    `Thread ${threadId}`;
  return (
    <Badge variant="outline" size="control">
      <ThreadSymbol thread={ref} />
      <Tooltip>
        <TooltipTrigger render={<span className="max-w-56 truncate" />}>{title}</TooltipTrigger>
        <TooltipPopup>{title}</TooltipPopup>
      </Tooltip>
      <Button
        variant="ghost"
        size="icon-tiny"
        aria-label={`Remove ${title}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </Badge>
  );
}

/** Selected threads show as removable chips. */
function EventThreadPicker({
  environmentId,
  projectIds,
  selected,
  disabled,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId> | null;
  readonly selected: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (threadIds: ReadonlyArray<string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shells = usePickableThreadShells(open);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(open && !disabled ? [environmentId] : [], query, {
    titlesOnly: true,
    ...(projectIds === null ? {} : { projectIds }),
  });
  const threads = scheduledTaskPickerThreads(shells, {
    environmentId,
    ...(projectIds === null ? {} : { projectIds }),
    currentThreadId: null,
    query,
  }).filter((thread) => !selected.includes(thread.id));
  const items = threads.map((thread) => thread.id);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  return (
    <div className="space-y-2">
      {selected.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((threadId) => (
            <EventThreadChip
              key={threadId}
              environmentId={environmentId}
              threadId={threadId as ThreadId}
              disabled={disabled}
              onRemove={() => onChange(selected.filter((id) => id !== threadId))}
            />
          ))}
        </div>
      ) : null}
      <Combobox
        items={items}
        filteredItems={items}
        filter={null}
        autoHighlight
        open={open && !disabled}
        onOpenChange={handleOpenChange}
        value={null}
        onValueChange={(value) => {
          if (typeof value === "string" && !selected.includes(value)) {
            onChange([...selected, value]);
          }
          handleOpenChange(false);
        }}
      >
        <ComboboxTrigger
          id="scheduled-task-event-threads"
          disabled={disabled || selected.length >= MAX_EVENT_FILTER_THREADS}
          render={<Button variant="outline" size="sm" />}
          className="w-full justify-between"
        >
          <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">
            {selected.length === 0 ? "Any thread" : "Add a thread"}
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </ComboboxTrigger>
        <ComboboxPopup align="start" side="bottom" className="w-80">
          <ComboboxSearchInput
            aria-label="Search threads"
            placeholder="Search threads..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ComboboxEmpty>No threads found.</ComboboxEmpty>
          <ComboboxList className="max-h-72">
            {items.map((value, index) => (
              <ComboboxItem key={value} index={index} value={value}>
                <ThreadTitle thread={scopeThreadRef(environmentId, value as ThreadId)}>
                  {threads.find((row) => row.id === value)?.title || "Untitled thread"}
                </ThreadTitle>
              </ComboboxItem>
            ))}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </div>
  );
}

function EventTriggerFields({
  environmentId,
  draft,
  setDraft,
  channelError,
}: {
  environmentId: EnvironmentId;
  draft: DraftState;
  setDraft: Dispatch<SetStateAction<DraftState>>;
  /** A save failed for want of a channel, and none is chosen yet. */
  channelError: boolean;
}) {
  const update = (patch: Partial<DraftState>) => setDraft((current) => ({ ...current, ...patch }));
  const environment = useEnvironment(environmentId);
  const channelPost = draft.eventKind === "channel_post";
  const channelItems = new Map(
    useAtomValue(channelsAtom)
      .filter((entry) => entry.environmentId === environmentId)
      .map(({ channel }) => [channel.id as string, channel.name]),
  );
  if (draft.eventChannelId && !channelItems.has(draft.eventChannelId)) {
    channelItems.set(draft.eventChannelId, "Deleted channel");
  }
  const supportsMultipleProjects =
    environment?.serverConfig?.environment.capabilities.automationTriggerProjects === true;
  const allProjects = useProjects();
  const triggerProjects =
    draft.eventProjectIds === undefined
      ? draft.projectId
        ? [draft.projectId as ProjectId]
        : []
      : draft.eventProjectIds;
  const projects = allProjects.filter(
    (project) =>
      project.environmentId === environmentId &&
      (project.archivedAt == null || triggerProjects?.includes(project.id)),
  );
  const projectItems = new Map(projects.map((project) => [project.id, project.title]));
  for (const id of triggerProjects ?? []) {
    if (!projectItems.has(id)) projectItems.set(id, `${id} (unavailable)`);
  }
  const projectSelectionLabel =
    triggerProjects === null
      ? "All projects"
      : triggerProjects.length === 0
        ? "Select projects"
        : triggerProjects.length === 1 && triggerProjects[0] !== undefined
          ? projectItems.get(triggerProjects[0])
          : `${triggerProjects.length} projects selected`;
  return (
    <div className="space-y-4">
      <Field label="Run when" htmlFor="scheduled-task-event-kind">
        <Select
          value={draft.eventKind}
          onValueChange={(value) => {
            if (value !== null) update(eventKindPatch(draft, value));
          }}
          items={EVENT_KIND_LABELS}
        >
          <SelectTrigger id="scheduled-task-event-kind">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {Object.entries(EVENT_KIND_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </Field>
      {channelPost ? (
        <Field label="When a post arrives in" htmlFor="scheduled-task-event-channel">
          <Select
            value={draft.eventChannelId || null}
            onValueChange={(value) => {
              if (value !== null) update({ eventChannelId: value });
            }}
            items={Object.fromEntries(channelItems)}
          >
            <SelectTrigger
              id="scheduled-task-event-channel"
              aria-invalid={channelError || undefined}
              aria-describedby={channelError ? "scheduled-task-event-channel-error" : undefined}
            >
              <SelectValue placeholder="Choose a channel" />
            </SelectTrigger>
            <SelectPopup>
              {[...channelItems].map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {channelError ? (
            <p
              id="scheduled-task-event-channel-error"
              className="text-xs text-destructive-foreground"
            >
              Choose the channel whose posts run this automation.
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            A script can post here with weave channel post. Posts from this automation&apos;s own
            threads and their subagents never trigger it.
          </p>
        </Field>
      ) : null}
      {channelPost ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="scheduled-task-event-repeats">Also run on repeated reports</Label>
            <Switch
              id="scheduled-task-event-repeats"
              checked={draft.eventWakeOnRepeats}
              onCheckedChange={(eventWakeOnRepeats) => update({ eventWakeOnRepeats })}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            A channel folds a sender&apos;s unchanged report for the same link into its earlier post
            for a day. Off, those repeats only update the post&apos;s count; on, each one runs this
            automation too.
          </p>
        </div>
      ) : null}
      {draft.eventKind === "run_ended" ? (
        <Field label="Every" hint="turns" htmlFor="scheduled-task-event-every-turns">
          <Input
            id="scheduled-task-event-every-turns"
            type="number"
            nativeInput
            min={1}
            max={MAX_EVENT_EVERY_TURNS}
            placeholder="1"
            value={draft.eventEveryTurns}
            onChange={(event) => update({ eventEveryTurns: event.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            Runs once every this many turn ends, counted across all the threads below. Leave it
            blank to run after every turn.
          </p>
        </Field>
      ) : null}
      {draft.eventKind === "run_ended" ? (
        <Field label="At context" hint="% used" htmlFor="scheduled-task-event-context-percent">
          <Input
            id="scheduled-task-event-context-percent"
            type="number"
            nativeInput
            min={1}
            max={MAX_EVENT_CONTEXT_PERCENT}
            placeholder="Off"
            value={draft.eventContextPercent}
            onChange={(event) => update({ eventContextPercent: event.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            Runs when a turn ends with the thread's context window at least this full, once until
            usage drops below it again. Providers that don't report a window size never trigger it.
          </p>
        </Field>
      ) : null}
      {draft.eventKind === "run_ended" ? (
        <Field label="Skip if this tool was used" htmlFor="scheduled-task-event-unless-tool">
          <Input
            id="scheduled-task-event-unless-tool"
            nativeInput
            maxLength={MAX_EVENT_TOOL_NAME_LENGTH}
            placeholder="question_ask"
            value={draft.eventUnlessToolUsed}
            onChange={(event) => update({ eventUnlessToolUsed: event.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            Skips a run when the thread called this tool since the rule last fired or skipped there.
            The bare name matches any server prefix, such as mcp__weave__question_ask.
          </p>
        </Field>
      ) : null}
      {channelPost ? null : (
        <Field label="Trigger projects" htmlFor="scheduled-task-event-project">
          <Menu>
            <MenuTrigger
              id="scheduled-task-event-project"
              aria-label={`Trigger projects, ${projectSelectionLabel}`}
              render={<Button variant="outline" size="sm" />}
            >
              {projectSelectionLabel}
              <ChevronDownIcon />
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuCheckboxItem
                checked={triggerProjects === null}
                closeOnClick={false}
                onCheckedChange={(checked) => update({ eventProjectIds: checked ? null : [] })}
              >
                All projects
              </MenuCheckboxItem>
              <MenuSeparator />
              {[...projectItems].map(([id, title]) => (
                <MenuCheckboxItem
                  key={id}
                  checked={triggerProjects?.includes(id) ?? false}
                  closeOnClick={!supportsMultipleProjects}
                  onCheckedChange={(checked) => {
                    const selected = triggerProjects ?? [];
                    update({
                      eventProjectIds: checked
                        ? supportsMultipleProjects
                          ? [...selected, id]
                          : [id]
                        : selected.filter((projectId) => projectId !== id),
                    });
                  }}
                >
                  {title}
                </MenuCheckboxItem>
              ))}
            </MenuPopup>
          </Menu>
        </Field>
      )}
      {channelPost ? null : (
        <Field label="Only these threads" hint="optional" htmlFor="scheduled-task-event-threads">
          <EventThreadPicker
            environmentId={environmentId}
            projectIds={triggerProjects}
            selected={draft.eventThreadIds}
            disabled={triggerProjects?.length === 0}
            onChange={(eventThreadIds) => update({ eventThreadIds })}
          />
        </Field>
      )}
      {!channelPost && draft.eventThreadIds.length > 0 ? (
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="scheduled-task-event-descendants">
            Include forks, subagents and delegated threads
          </Label>
          <Switch
            id="scheduled-task-event-descendants"
            checked={draft.eventIncludeDescendants}
            onCheckedChange={(eventIncludeDescendants) => update({ eventIncludeDescendants })}
          />
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Cooldown" hint="seconds" htmlFor="scheduled-task-event-cooldown">
          <Input
            id="scheduled-task-event-cooldown"
            type="number"
            nativeInput
            min={0}
            max={86_400}
            placeholder={String(
              draft.eventKind === "run_ended" ? DEFAULT_RUN_ENDED_COOLDOWN_SECONDS : 0,
            )}
            value={draft.eventCooldownSeconds}
            onChange={(event) => update({ eventCooldownSeconds: event.target.value })}
          />
        </Field>
        <Field label="Coalesce" hint="seconds" htmlFor="scheduled-task-event-coalesce">
          <Input
            id="scheduled-task-event-coalesce"
            type="number"
            nativeInput
            min={0}
            max={3600}
            placeholder="0"
            value={draft.eventCoalesceSeconds}
            onChange={(event) => update({ eventCoalesceSeconds: event.target.value })}
          />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">
        {channelPost
          ? "Cooldown and coalescing apply per channel. Posts that arrive while the automation waits are kept, and its next run lists them all, marked as data rather than instructions."
          : "Cooldown and coalescing apply per thread. Threads this automation starts never trigger it. Events over the hourly run limit wait. The run's prompt ends with what happened."}
      </p>
    </div>
  );
}

function LimitFields({
  draft,
  costNotice,
  setDraft,
}: {
  draft: DraftState;
  costNotice: string | null;
  setDraft: Dispatch<SetStateAction<DraftState>>;
}) {
  const update = (patch: Partial<DraftState>) => setDraft((current) => ({ ...current, ...patch }));
  const models = draft.savedGrant?.subagents?.models ?? [];
  const review = draft.review;
  const errors = new Map(limitsDraftErrors(draft).map((error) => [error.field, error]));
  const field = (
    key: LimitField,
    label: string,
    hint: string,
    placeholder: string,
    limits: { readonly min: number; readonly max?: number; readonly step?: string },
  ) => (
    <Field label={label} hint={hint} htmlFor={`scheduled-task-limit-${key}`}>
      <Input
        id={`scheduled-task-limit-${key}`}
        type="number"
        nativeInput
        {...limits}
        placeholder={placeholder}
        value={draft[key]}
        aria-invalid={errors.has(key) || undefined}
        aria-describedby={errors.has(key) ? `scheduled-task-limit-${key}-error` : undefined}
        onChange={(event) => update({ [key]: event.target.value })}
      />
      {errors.has(key) ? (
        <p id={`scheduled-task-limit-${key}-error`} className="text-xs text-destructive">
          {errors.get(key)?.description}
        </p>
      ) : null}
    </Field>
  );
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label>Limits</Label>
        <p className="text-xs text-muted-foreground">
          {review === null
            ? "Per run. In threads this automation starts, your own turns count as runs too. A run over budget stops mid-turn. Blank means no limit."
            : review.kind === "context-review"
              ? "Per review. Cost caps the reviewer's model call on Claude. A blank cost still caps each review at $0.05. Other blanks mean no limit."
              : "Per review. Cost caps the reviewer's model call on Claude. Blank means no limit."}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {field(
          "maxCostUsd",
          "Cost",
          "USD per run",
          review?.kind === "context-review" ? "0.05" : "No limit",
          { min: 0.01, max: 50, step: "0.01" },
        )}
        {review === null ? (
          <>
            {field("maxTokens", "Tokens", "per run", "No limit", { min: 1 })}
            {field("maxSubagents", "Subagents", "per run · Claude, Codex", "No limit", {
              min: 0,
              max: MAX_GRANT_SUBAGENTS,
            })}
          </>
        ) : null}
        {field(
          "maxRunsPerHour",
          "Runs",
          "per hour",
          draft.scheduleMode === "event" ? String(DEFAULT_EVENT_MAX_RUNS_PER_HOUR) : "No limit",
          { min: 1, max: 120 },
        )}
      </div>
      {costNotice !== null && draft.maxCostUsd.trim() ? (
        <p className="text-xs break-words text-muted-foreground">{costNotice}</p>
      ) : null}
      {review === null && draft.maxSubagents.trim() ? (
        <p className="text-xs break-words text-muted-foreground">
          Subagents may use{" "}
          {models.length === 0
            ? "this automation's model only"
            : models.map((model) => `${model.instanceId}/${model.model}`).join(", ")}
          . The agent's own subagent tools are off.
        </p>
      ) : null}
    </div>
  );
}

function WebhookFiltersField({
  filters,
  onChange,
}: {
  filters: ReadonlyArray<WebhookFilterDraft>;
  onChange: (filters: ReadonlyArray<WebhookFilterDraft>) => void;
}) {
  const update = (index: number, patch: Partial<WebhookFilterDraft>) =>
    onChange(filters.map((filter, at) => (at === index ? { ...filter, ...patch } : filter)));
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <Label>Filters</Label>
          <p className="text-sm text-muted-foreground">
            Run only when every filter matches. Other requests are logged as filtered. Separate “is
            one of” values with commas; a value can't contain a comma.
          </p>
        </div>
        <Button
          className="shrink-0"
          variant="outline"
          size="sm"
          disabled={filters.length >= MAX_WEBHOOK_FILTERS}
          onClick={() => onChange([...filters, emptyWebhookFilterDraft()])}
        >
          <PlusIcon />
          Add filter
        </Button>
      </div>
      {filters.map((filter, index) => (
        // Always stacked: the dialog stays narrow on wide windows, so a single line
        // would cut off typical paths and values. The grid wrappers size each control
        // without restyling it; a grid item stretches to its minmax(0, 1fr) track.
        <div key={filter.id} className="space-y-2 pt-1">
          <div className="flex items-center gap-2">
            <div className="grid min-w-0 flex-1 grid-cols-1">
              <Input
                aria-label={`Filter ${index + 1} path`}
                placeholder="body.action"
                value={filter.path}
                onChange={(event) => update(index, { path: event.target.value })}
              />
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove filter ${index + 1}`}
              onClick={() => onChange(removeWebhookFilterDraft(filters, filter.id))}
            >
              <Trash2Icon />
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={filter.op}
              onValueChange={(op) => {
                const known = WEBHOOK_FILTER_OPS.find((option) => option.op === op);
                if (known) update(index, { op: known.op });
              }}
            >
              <div className="grid w-44 shrink-0 grid-cols-1">
                <SelectTrigger size="sm" aria-label={`Filter ${index + 1} test`}>
                  <SelectValue>
                    {WEBHOOK_FILTER_OPS.find((option) => option.op === filter.op)?.label}
                  </SelectValue>
                </SelectTrigger>
              </div>
              <SelectPopup>
                {WEBHOOK_FILTER_OPS.map((option) => (
                  <SelectItem key={option.op} value={option.op}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {filter.op === "exists" ? null : (
              <div className="grid min-w-0 flex-1 grid-cols-1">
                <Input
                  aria-label={`Filter ${index + 1} value`}
                  placeholder={filter.op === "in" ? "opened, reopened" : "opened"}
                  value={filter.value}
                  onChange={(event) => update(index, { value: event.target.value })}
                />
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint ? (
          <span className="font-normal text-2xs text-muted-foreground/80">{hint}</span>
        ) : null}
      </Label>
      {children}
    </div>
  );
}

function splitModelKey(value: string): ModelSelection | null {
  const index = value.indexOf(":");
  if (index <= 0 || index === value.length - 1) return null;
  return {
    instanceId: ProviderInstanceId.make(value.slice(0, index)),
    model: value.slice(index + 1),
  };
}

/** formatRelativeTime handles only the past; upcoming runs need future labels. */
function relativeLabel(value: string | null, nowMs: number): string {
  if (!value) return "Not scheduled";
  const diffMs = new Date(value).getTime() - nowMs;
  if (diffMs <= 0) {
    const relative = formatRelativeTime(value, nowMs);
    if (!relative) return "Not scheduled";
    return relative.suffix ? `${relative.value} ${relative.suffix}` : relative.value;
  }
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 2) return "in under a minute";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

// Use the label's minute tick because the compiler caches render-time Date.now() on the timestamp.
export function ScheduledRelativeLabel(props: { value: string | null }) {
  const nowMinute = useNowMinute();
  return relativeLabel(props.value, minuteTickMs(nowMinute));
}

function deliveryOutcomeVariant(outcome: string) {
  if (outcome === "accepted") return "success";
  if (
    outcome === "duplicate" ||
    outcome === "coalesced" ||
    outcome === "disabled" ||
    outcome === "rate_limited" ||
    outcome === "expired"
  ) {
    return "warning";
  }
  if (outcome === "dispatch_failed" || outcome === "rejected_signature") return "error";
  return "outline";
}

function statusVariant(status: ScheduledTask["lastRunStatus"]) {
  if (status === "failed") return "error";
  if (status === "succeeded") return "success";
  if (status === "running") return "info";
  return "outline";
}

export function ScheduledTasksSettings(target: {
  readonly environmentId?: EnvironmentId;
  readonly taskId?: ScheduledTaskId | undefined;
  /** Opens the editor for a new task once, as the Automations view's New button asks. */
  readonly new?: true | undefined;
}) {
  const { scope, environments, connectedEnvironments, environment } = useSettingsScope();
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
  } | null>(null);
  const openForEdit = (environmentId: EnvironmentId, task: ScheduledTask) => {
    setEditor({ environmentId, task });
  };
  const defaultEnvironment = environment ?? connectedEnvironments[0];
  const linkedEnvironmentId = target.environmentId ?? defaultEnvironment?.environmentId;
  const linkedEnvironmentConnected = environments.some(
    (entry) =>
      entry.environmentId === linkedEnvironmentId &&
      entry.connection.phase === "connected" &&
      entry.serverConfig !== null,
  );
  const linkedTasksQuery = useEnvironmentQuery(
    target.taskId !== undefined && linkedEnvironmentId !== undefined && linkedEnvironmentConnected
      ? serverEnvironment.scheduledTasksLive({ environmentId: linkedEnvironmentId, input: {} })
      : null,
  );
  const linkedTask = linkedTasksQuery.data?.tasks.find(
    (task) =>
      task.id === target.taskId &&
      linkedEnvironmentId !== undefined &&
      listsScheduledTask(scope, linkedEnvironmentId, task),
  );
  // A `taskId` link opens its editor once, the first time the task loads. The editor then owns
  // the session until close, so a disconnect that disables the query cannot drop unsaved edits.
  // An editor the user already opened wins: a late-loading link must not replace its draft.
  const [openedLinkTaskId, setOpenedLinkTaskId] = useState<ScheduledTaskId | undefined>();
  if (target.taskId === undefined && openedLinkTaskId !== undefined) {
    setOpenedLinkTaskId(undefined);
  }
  if (linkedTask && linkedEnvironmentId !== undefined && openedLinkTaskId !== target.taskId) {
    setOpenedLinkTaskId(target.taskId);
    if (editor === null) setEditor({ environmentId: linkedEnvironmentId, task: linkedTask });
  }
  const navigate = useNavigate({ from: "/settings/scheduled-tasks" });
  const closeEditor = () => {
    setEditor(null);
    if (target.taskId === undefined && target.new === undefined) return;
    void navigate({
      to: "/settings/scheduled-tasks",
      search: ({ taskId: _closed, new: _created, ...rest }) => rest,
      replace: true,
    });
  };
  const createPermissions = useAtomValue(
    scheduledTaskCreatePermissionsAtom(
      environmentIdsKey(connectedEnvironments.map((entry) => entry.environmentId)),
    ),
  );
  const onlyProfileOn = useOnlyProfileOn();
  const permittedEnvironments = connectedEnvironments.filter(
    (entry, index) => createPermissions[index] && onlyProfileOn(entry.environmentId) === null,
  );
  const creationEnvironment =
    permittedEnvironments.find(
      (entry) => entry.environmentId === defaultEnvironment?.environmentId,
    ) ?? permittedEnvironments[0];
  const [openedNew, setOpenedNew] = useState(false);
  if (target.new === undefined && openedNew) setOpenedNew(false);
  const newEnvironment =
    permittedEnvironments.find((entry) => entry.environmentId === target.environmentId) ??
    creationEnvironment;
  if (target.new && !openedNew && editor === null && newEnvironment) {
    setOpenedNew(true);
    setEditor({ environmentId: newEnvironment.environmentId, task: null });
  }
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...searchableSetting("scheduled-tasks")}
        variant="plain"
        headerAction={
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={!creationEnvironment}
            onClick={() =>
              creationEnvironment &&
              setEditor({ environmentId: creationEnvironment.environmentId, task: null })
            }
          >
            <PlusIcon className="size-3" />
            New automation
          </Button>
        }
      >
        {scope.kind === "unavailable" ? (
          <SettingsSection title="Unavailable selection">
            <SettingsRow title={scope.message} />
          </SettingsSection>
        ) : environments.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Clock3Icon />
              </EmptyMedia>
              <EmptyTitle>No environments available</EmptyTitle>
              <EmptyDescription>Connect an environment to manage automations.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : environments.length > 1 ? (
          <ScheduledTaskEnvironmentList
            environmentId={linkedEnvironmentId}
            taskId={target.taskId}
            onEdit={openForEdit}
          />
        ) : (
          <div className="space-y-8">
            {environments.map((entry) => (
              <ScheduledTaskEnvironmentSection
                key={entry.environmentId}
                environment={entry}
                taskId={linkedEnvironmentId === entry.environmentId ? target.taskId : undefined}
                onEdit={openForEdit}
              />
            ))}
          </div>
        )}
      </SettingsSection>
      {editor ? (
        <ScheduledTaskEditorDialog
          key={`${editor.environmentId}:${editor.task?.id ?? "new"}`}
          initialEnvironmentId={editor.environmentId}
          task={editor.task}
          onClose={closeEditor}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

const scheduledTaskCreatePermissionsAtom = environmentAtomList(
  "web-scheduled-task-create-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

const scheduledTasksListAtom = environmentAtomList("web-scheduled-tasks-list", (environmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

function ScheduledTaskEnvironmentList({
  environmentId,
  taskId,
  onEdit,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly taskId: ScheduledTaskId | undefined;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const { scope, environments } = useSettingsScope();
  const connectedIds = environments.flatMap((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig !== null
      ? [environment.environmentId]
      : [],
  );
  const queries = useAtomValue(scheduledTasksListAtom(environmentIdsKey(connectedIds)));
  const states = environments.map((environment) => {
    const index = connectedIds.indexOf(environment.environmentId);
    const query = index < 0 ? null : queries[index]!;
    const data = query === null ? null : AsyncResult.getOrElse(query, () => null);
    return {
      environment,
      connected: index >= 0,
      timeZone: data?.timeZone,
      tasks: data?.tasks.filter((task) =>
        listsScheduledTask(scope, environment.environmentId, task),
      ),
      error: query?._tag === "Failure" ? formatEnvironmentQueryError(query.cause) : null,
    };
  });
  const linkedState = states.find((state) => state.environment.environmentId === environmentId);
  const linkedTask = linkedState?.tasks?.find((task) => task.id === taskId);

  const loaded = states.filter((state) => state.connected && state.error === null && state.tasks);
  const populated = loaded.filter((state) => state.tasks && state.tasks.length > 0);
  const summaries: Record<string, string[]> = {
    "Not connected:": [],
    "Loading automations on": [],
    "Could not load automations:": [],
    "No automations on": [],
  };
  for (const { environment, connected, tasks, error } of states) {
    const label = distinctEnvironmentLabel(environment, environments);
    if (!connected) {
      summaries["Not connected:"]!.push(
        `${label} (${connectionStatusTitle(environment.connection)})`,
      );
    } else if (error !== null) {
      summaries["Could not load automations:"]!.push(`${label}: ${error}`);
    } else if (!tasks) {
      summaries["Loading automations on"]!.push(label);
    } else if (tasks.length === 0 && populated.length > 0) {
      summaries["No automations on"]!.push(label);
    }
  }

  return (
    <SettingsGroup>
      {populated.map(({ environment, tasks, timeZone }) => {
        const { primary, secondary } = distinctEnvironmentLabels(environment, environments);
        return (
          <div key={environment.environmentId} className="divide-y divide-border/50">
            <EnvironmentRow
              kind={resolveEnvironmentMachineKind(environment.serverConfig)}
              label={primary}
              subtitle={
                <ScheduledTaskEnvironmentSubtitle environment={environment} secondary={secondary} />
              }
            >
              <ConnectionStatusDot
                dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                tooltipText={connectionStatusTitle(environment.connection)}
              />
              <span className="text-xs text-muted-foreground">
                {connectionStatusTitle(environment.connection)}
              </span>
            </EnvironmentRow>
            {tasks?.map((task) => (
              <ScheduledTaskRow
                key={task.id}
                environmentId={environment.environmentId}
                task={task}
                timeZone={timeZone}
                onEdit={() => onEdit(environment.environmentId, task)}
              />
            ))}
          </div>
        );
      })}
      {taskId && linkedState?.tasks && linkedState.error === null && !linkedTask ? (
        <SettingsRow
          title="Automation unavailable"
          description="This automation was deleted or belongs to a different project. Check your project filter."
          role="status"
        />
      ) : null}
      {populated.length === 0 && loaded.length > 0 ? (
        <SettingsRow
          title="No automations"
          description="None for this environment and project selection. Create one with New automation."
        />
      ) : null}
      {Object.entries(summaries).map(([label, entries]) => {
        if (entries.length === 0) return null;
        const summary = `${label} ${entries.join(", ")}`;
        return (
          <Tooltip key={label}>
            <TooltipTrigger
              render={
                <p
                  className="truncate px-3 py-2.5 text-xs text-muted-foreground sm:px-4"
                  role="status"
                />
              }
            >
              {summary}
            </TooltipTrigger>
            <TooltipPopup>{summary}</TooltipPopup>
          </Tooltip>
        );
      })}
    </SettingsGroup>
  );
}

function ScheduledTaskEnvironmentSubtitle({
  environment,
  secondary,
}: {
  readonly environment: EnvironmentPresentation;
  readonly secondary: string;
}) {
  const transport = useEnvironmentTransportLabel(environment);
  return (
    <>
      {secondary && secondary !== transport ? (
        <span className="block truncate">{secondary}</span>
      ) : null}
      <span className="block truncate">{transport}</span>
    </>
  );
}

function ScheduledTaskEnvironmentSection({
  environment,
  taskId,
  onEdit,
}: {
  readonly environment: EnvironmentPresentation;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const { scope } = useSettingsScope();
  const connected =
    environment.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected
      ? serverEnvironment.scheduledTasksLive({
          environmentId: environment.environmentId,
          input: {},
        })
      : null,
  );
  const tasks = tasksQuery.data?.tasks.filter((task) =>
    listsScheduledTask(scope, environment.environmentId, task),
  );
  const linkedTask = tasks?.find((task) => task.id === taskId);
  return (
    <SettingsSection
      title={environment.label}
      hideTitle
      icon={
        <EnvironmentMachineIcon
          kind={resolveEnvironmentMachineKind(environment.serverConfig)}
          className="size-3.5"
        />
      }
    >
      {!connected ? (
        <SettingsRow
          title="Environment disconnected"
          description={`Reconnect ${environment.label} to view its automations.`}
        />
      ) : tasksQuery.error ? (
        <SettingsRow title="Could not load automations" description={tasksQuery.error} />
      ) : !tasks ? (
        <SettingsRow title="Loading automations…" role="status" />
      ) : (
        <>
          {taskId && !linkedTask ? (
            <SettingsRow
              title="Automation unavailable"
              description="This automation was deleted or belongs to a different project. Check your project filter."
              role="status"
            />
          ) : null}
          {tasks.length === 0 ? (
            <SettingsRow
              title="No automations"
              description="None for this environment and project selection. Create one with New automation."
            />
          ) : (
            tasks.map((task) => (
              <ScheduledTaskRow
                key={task.id}
                environmentId={environment.environmentId}
                task={task}
                timeZone={tasksQuery.data?.timeZone}
                onEdit={() => onEdit(environment.environmentId, task)}
              />
            ))
          )}
        </>
      )}
    </SettingsSection>
  );
}

function ScheduledTaskRow({
  environmentId,
  task,
  timeZone,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly onEdit: () => void;
}) {
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const isWebhook = task.schedule.type === "webhook";
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
  });
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });
  const act = async (action: "toggle" | "run" | "delete") => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (action === "delete") {
      const message = `Delete "${task.title}"?\nThis cannot be undone.`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return;
    }
    setBusy(true);
    const result =
      action === "toggle"
        ? await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } })
        : action === "run"
          ? await run({ environmentId, input: { id: task.id } })
          : await remove({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not update automation",
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  return (
    <SettingsRow
      title={task.title}
      description={
        <span className="line-clamp-2">
          {task.agent?.type === "review"
            ? `Reviews threads against ${task.agent.rules.length === 1 ? "1 rule" : `${task.agent.rules.length} rules`}: ${task.agent.rules.map((rule) => rule.title).join(", ")}`
            : task.prompt}
        </span>
      }
      status={
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {scheduleLabel(task.schedule, timeZone, task.nextRunAt)} ·{" "}
            {task.blockedByPolicy !== undefined ? (
              task.blockedByPolicy
            ) : !task.enabled ? (
              "Paused"
            ) : isWebhook ? (
              "Listening"
            ) : task.nextRunAt ? (
              <>
                Next run <ScheduledRelativeLabel value={task.nextRunAt} />
              </>
            ) : task.schedule.type === "event" || isEventDrivenWake(task.schedule) ? (
              "Listening"
            ) : (
              "Not scheduled"
            )}
          </span>
          {task.lastRunStatus !== "never" ? (
            <Badge variant={statusVariant(task.lastRunStatus)}>
              {task.lastRunStatus === "skipped" ? "skipped: no change" : task.lastRunStatus}
            </Badge>
          ) : null}
          {task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread" ? (
            <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
          ) : null}
          {task.lastRunError ? <span className="text-destructive">{task.lastRunError}</span> : null}
        </div>
      }
      control={
        <div className="flex items-center gap-2">
          <Switch
            checked={task.enabled}
            disabled={busy || !canOperate}
            aria-label={`Enable ${task.title}`}
            onCheckedChange={() => void act("toggle")}
          />
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={busy || !canOperate}
                  aria-label={`Actions for ${task.title}`}
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={onEdit}>
                <PencilIcon />
                Edit
              </MenuItem>
              {isWebhook ? (
                <MenuItem onClick={() => setDeliveriesOpen(true)}>
                  <InboxIcon />
                  Deliveries
                </MenuItem>
              ) : (
                <MenuItem onClick={() => void act("run")}>
                  <PlayIcon />
                  Run now
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem onClick={() => void act("delete")}>
                <Trash2Icon />
                Delete
              </MenuItem>
            </MenuPopup>
          </Menu>
          {deliveriesOpen ? (
            <WebhookDeliveriesDialog
              environmentId={environmentId}
              task={task}
              onClose={() => setDeliveriesOpen(false)}
            />
          ) : null}
        </div>
      }
    />
  );
}

function ScheduledTaskThreadLink({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const ref = scopeThreadRef(environmentId, threadId);
  const title = useQuietThreadShell(ref)?.title.trim();
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      className="inline-flex max-w-64 min-w-0 items-center gap-1 underline underline-offset-2 hover:text-foreground"
    >
      <ThreadTitle thread={ref}>{title || "Open thread"}</ThreadTitle>
    </Link>
  );
}

function WebhookDeliveriesDialog({
  environmentId,
  task,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly onClose: () => void;
}) {
  const deliveriesQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTaskWebhookDeliveries({
      environmentId,
      input: { id: task.id, acceptAnyOutcome: true },
    }),
  );
  const [selectedId, setSelectedId] = useState<ScheduledTaskWebhookDeliverySummary["id"] | null>(
    null,
  );
  const selectedQuery = useEnvironmentQuery(
    selectedId === null
      ? null
      : serverEnvironment.scheduledTaskWebhookDelivery({
          environmentId,
          input: { id: task.id, deliveryId: selectedId, acceptAnyOutcome: true },
        }),
  );
  const deliveries = deliveriesQuery.data?.deliveries ?? null;
  const selected = selectedQuery.data?.delivery ?? null;
  const error = selectedId === null ? deliveriesQuery.error : selectedQuery.error;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Deliveries · {task.title}</DialogTitle>
          <DialogDescription>Recent requests to this automation's webhook URL.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {selectedId !== null && selected === null && selectedQuery.error === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              Loading delivery…
            </p>
          ) : selected ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge
                  variant={deliveryOutcomeVariant(
                    selected.pendingWindow ? "coalesced" : selected.outcome,
                  )}
                >
                  {webhookDeliveryLabel(selected)}
                </Badge>
                <span>
                  {selected.method} · <ScheduledRelativeLabel value={selected.receivedAt} />
                </span>
                {selected.signatureVerified ? (
                  <span className="text-muted-foreground">Signature verified</span>
                ) : null}
              </div>
              {selected.error ? (
                <p
                  className={
                    selected.outcome === "filtered"
                      ? "text-sm text-muted-foreground"
                      : "text-sm text-destructive"
                  }
                >
                  {selected.error}
                </p>
              ) : null}
              <DeliveryBlock
                title={selected.pendingWindow ? "Scheduled run" : "Prompt sent to the agent"}
              >
                {selected.renderedPrompt ??
                  (selected.pendingWindow
                    ? "Run scheduled when the window closes; no run started yet."
                    : "No run was started for this request.")}
              </DeliveryBlock>
              {selected.missingFields.length > 0 ? (
                <p className="text-sm text-muted-foreground">
                  Empty placeholders: {selected.missingFields.join(", ")}
                </p>
              ) : null}
              <DeliveryBlock title="Headers">
                {Object.entries(selected.headers)
                  .map(([name, value]) => `${name}: ${value}`)
                  .join("\n")}
              </DeliveryBlock>
              {selected.query ? (
                <DeliveryBlock title="Query">{selected.query}</DeliveryBlock>
              ) : null}
              <DeliveryBlock title={selected.bodyTruncated ? "Body (truncated)" : "Body"}>
                {selected.body || "(empty)"}
              </DeliveryBlock>
            </div>
          ) : selectedId !== null ? null : deliveries === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              Loading deliveries…
            </p>
          ) : deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {deliveries.map((delivery) => (
                <li key={delivery.id}>
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-center gap-2 py-2 text-left text-sm hover:bg-accent/40"
                    onClick={() => setSelectedId(delivery.id)}
                  >
                    <Badge
                      variant={deliveryOutcomeVariant(
                        delivery.pendingWindow ? "coalesced" : delivery.outcome,
                      )}
                    >
                      {webhookDeliveryLabel(delivery)}
                    </Badge>
                    <span>{delivery.method}</span>
                    <span className="text-muted-foreground">
                      <ScheduledRelativeLabel value={delivery.receivedAt} />
                    </span>
                    {delivery.outcome === "filtered" && delivery.error ? (
                      <span className="text-muted-foreground">{delivery.error}</span>
                    ) : null}
                    {delivery.missingFields.length > 0 ? (
                      <span className="text-muted-foreground">
                        {delivery.missingFields.length} empty placeholder
                        {delivery.missingFields.length === 1 ? "" : "s"}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter>
          {selectedId !== null ? (
            <Button variant="outline" size="sm" onClick={() => setSelectedId(null)}>
              Back
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={deliveriesQuery.isPending}
              onClick={deliveriesQuery.refresh}
            >
              Refresh
            </Button>
          )}
          <DialogClose render={<Button size="sm" />}>Done</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function DeliveryBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>{title}</Label>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
        {children}
      </pre>
    </div>
  );
}

function WebhookEndpointField({
  environmentId,
  task,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
}) {
  const canRotate = useAtomValue(
    serverEnvironment.rotateScheduledTaskWebhookToken.permissionAtom(environmentId),
  );
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "webhook URL" });
  const rotate = useAtomCommand(serverEnvironment.rotateScheduledTaskWebhookToken, {
    label: "scheduled task rotate webhook token",
  });
  const [rotating, setRotating] = useState(false);
  const endpoint = task?.webhook;
  if (!task || !endpoint) {
    return <p className="text-sm text-muted-foreground">The URL appears after you save.</p>;
  }
  const { address: url, copyable, note } = webhookAddress(endpoint, httpBaseUrl);
  const rotateUrl = async () => {
    const confirmed =
      (await requestConfirmDialog("Rotate this webhook URL?\nThe current URL stops working.", {
        variant: "destructive",
      })) ?? window.confirm("Rotate this webhook URL? The current URL stops working.");
    if (!confirmed) return;
    setRotating(true);
    const result = await rotate({ environmentId, input: { id: task.id } });
    setRotating(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not rotate webhook URL",
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          aria-label="Webhook URL"
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={!copyable}
          onClick={() => copyToClipboard(url, undefined)}
        >
          <CopyIcon />
          {isCopied ? "Copied" : "Copy"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={rotating || !canRotate}
          onClick={() => void rotateUrl()}
        >
          Rotate
        </Button>
      </div>
      {note !== null ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

const noScopeChange = () => {};

type OnAutomationCreated = (environmentId: EnvironmentId, taskId: ScheduledTaskId) => void;

export function ScheduledTaskEditorDialog({
  initialEnvironmentId,
  task,
  preset,
  onClose,
  onCreated,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  /** Starting values for a new automation, such as a starter's trigger. */
  readonly preset?: ScheduledTaskDraftPreset | undefined;
  readonly onClose: () => void;
  readonly onCreated?: OnAutomationCreated | undefined;
}) {
  const [saving, setSaving] = useState(false);
  const inSettings = useOptionalSettingsScope() !== null;
  const form = (
    <ScheduledTaskEditorForm
      initialEnvironmentId={initialEnvironmentId}
      task={task}
      preset={preset}
      saving={saving}
      onSavingChange={setSaving}
      onClose={onClose}
      onCreated={onCreated}
    />
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      {/* The form owns the draft so a keystroke re-renders it, not the dialog chrome. */}
      <DialogPopup
        className="max-w-xl"
        initialFocus={() => {
          const name = document.getElementById("scheduled-task-title");
          name?.focus();
          return name === null;
        }}
      >
        {inSettings ? (
          form
        ) : (
          // Opened outside Settings, from Automations: the unscoped view, every environment.
          <SettingsScopeProvider search={{}} onChange={noScopeChange}>
            {form}
          </SettingsScopeProvider>
        )}
      </DialogPopup>
    </Dialog>
  );
}

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: "New thread each run",
  continue: "One thread, continuing the conversation",
  fresh_session: "One thread, fresh session each run",
  triggering_thread: "The thread that triggered the run",
};

function useScheduledTaskThread(environmentId: EnvironmentId, threadId: ThreadId | null) {
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shell = useThreadShell(ref);
  // The shell can omit older settled threads; their family read still carries the row.
  const family = useEnvironmentQuery(
    ref !== null && shell === null ? threadFamilies.familyAtom(environmentId, ref.threadId) : null,
  );
  return shell ?? family.data?.threads.find((row) => row.id === threadId) ?? null;
}

function ScheduledTaskDestination({
  environmentId,
  projectId,
  threadId,
  threadMode,
  eventTrigger,
  disabled,
  onSelect,
  onThreadModeChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly threadId: ThreadId | null;
  readonly threadMode: ScheduledTaskThreadMode;
  /** Only an event trigger has a thread that triggered the run. */
  readonly eventTrigger: boolean;
  readonly disabled: boolean;
  readonly onSelect: (thread: { id: ThreadId; projectId: ProjectId } | null) => void;
  /** Absent on servers that predate thread modes. */
  readonly onThreadModeChange: ((mode: ScheduledTaskThreadMode) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const thread = useScheduledTaskThread(environmentId, threadId);
  const currentLabel =
    ref !== null
      ? thread?.title.trim() || `Thread ${ref.threadId}`
      : threadMode === "new_thread"
        ? "New thread each run"
        : "Started by the first run";
  const shells = usePickableThreadShells(open);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(open && projectId ? [environmentId] : [], query, {
    titlesOnly: true,
    projectIds: [projectId as ProjectId],
  });
  const threads = scheduledTaskPickerThreads(shells, {
    environmentId,
    projectIds: [projectId],
    currentThreadId: threadId,
    query,
  });
  const search = query.trim().toLocaleLowerCase();
  const items: ReadonlyArray<string> = [
    ...(search ? [] : [NEW_THREAD_DESTINATION]),
    ...(threadId !== null && currentLabel.toLocaleLowerCase().includes(search) ? [threadId] : []),
    ...threads.map((row) => row.id),
  ];
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const unbound = threadMode === "new_thread" || threadMode === "triggering_thread";
  const modes = (Object.keys(THREAD_MODE_LABELS) as ScheduledTaskThreadMode[]).filter(
    (mode) => mode !== "triggering_thread" || eventTrigger || threadMode === mode,
  );
  const detail =
    threadMode === "triggering_thread"
      ? "Each run queues its prompt in the thread whose event triggered it, as a message from this automation. That thread's agent acts on it in its next turn."
      : threadMode === "new_thread"
        ? "Each run starts a new thread with the workspace and model below."
        : ref === null
          ? threadMode === "continue"
            ? "The first run starts a thread with the workspace and model below. Later runs continue that conversation."
            : "The first run starts a thread with the workspace and model below. Later runs post there, each in a fresh session without earlier runs' context."
          : threadMode === "continue"
            ? "Each run continues this conversation, in its workspace and with its current model."
            : "Each run starts a fresh session in this thread, without earlier runs' context.";
  return (
    <Field label="Destination" htmlFor="scheduled-task-destination">
      {onThreadModeChange ? (
        <Select
          value={threadMode}
          onValueChange={(value) => onThreadModeChange(value as ScheduledTaskThreadMode)}
        >
          <SelectTrigger size="sm" id="scheduled-task-destination">
            <SelectValue>{THREAD_MODE_LABELS[threadMode]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {modes.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {THREAD_MODE_LABELS[mode]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {!onThreadModeChange || !unbound ? (
        <Combobox
          items={items}
          filteredItems={items}
          filter={null}
          autoHighlight
          open={open && !disabled}
          onOpenChange={handleOpenChange}
          value={threadId ?? (threadMode === "new_thread" ? NEW_THREAD_DESTINATION : null)}
          onValueChange={(value) => {
            if (value === NEW_THREAD_DESTINATION) {
              onSelect(null);
              handleOpenChange(false);
              return;
            }
            const picked = threads.find((row) => row.id === value);
            if (picked) onSelect(picked);
            handleOpenChange(false);
          }}
        >
          <ComboboxTrigger
            id={
              onThreadModeChange
                ? "scheduled-task-destination-thread"
                : "scheduled-task-destination"
            }
            aria-label={onThreadModeChange ? "Destination thread" : undefined}
            disabled={disabled}
            render={<Button variant="outline" size="sm" />}
            className="w-full justify-between"
          >
            <ThreadSymbol
              thread={ref}
              className="size-3.5"
              fallback={<MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />}
            />
            <span className="min-w-0 flex-1 truncate text-left">{currentLabel}</span>
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </ComboboxTrigger>
          <ComboboxPopup align="start" side="bottom" className="w-80">
            <ComboboxSearchInput
              aria-label="Search threads"
              placeholder="Search all threads..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <ComboboxEmpty>No threads found.</ComboboxEmpty>
            <ComboboxList className="max-h-72">
              {items.map((value, index) => (
                <ComboboxItem key={value} index={index} value={value}>
                  {value === NEW_THREAD_DESTINATION ? (
                    <span className="block truncate">New thread each run</span>
                  ) : (
                    <ThreadTitle thread={scopeThreadRef(environmentId, value as ThreadId)}>
                      {value === threadId
                        ? currentLabel
                        : threads.find((row) => row.id === value)?.title || "Untitled thread"}
                    </ThreadTitle>
                  )}
                </ComboboxItem>
              ))}
            </ComboboxList>
          </ComboboxPopup>
        </Combobox>
      ) : null}
      <div className="space-y-1 text-sm">
        <p className="text-muted-foreground">{detail}</p>
        {!unbound ? (
          <p className="text-muted-foreground">Deleting the thread also deletes this automation.</p>
        ) : null}
      </div>
    </Field>
  );
}

function ScheduledTaskEditorForm({
  initialEnvironmentId,
  task,
  preset,
  saving,
  onSavingChange: setSaving,
  onClose,
  onCreated,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly preset?: ScheduledTaskDraftPreset | undefined;
  readonly saving: boolean;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onClose: () => void;
  readonly onCreated: OnAutomationCreated | undefined;
}) {
  const { scope, connectedEnvironments } = useSettingsScope();
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  const environment = useEnvironment(environmentId);
  // Older servers reject one-time schedules, so offer Once only where it can save.
  const offersOnce =
    environment?.serverConfig?.environment.capabilities.oneTimeSchedules === true ||
    task?.schedule.type === "once";
  const offersCron =
    environment?.serverConfig?.environment.capabilities.cronSchedules === true ||
    task?.schedule.type === "cron";
  const offersThreadModes =
    environment?.serverConfig?.environment.capabilities.scheduledTaskThreadModes === true;
  const eventTriggersSupported =
    environment?.serverConfig?.environment.capabilities.eventTriggers === true;
  const offersReview =
    environment?.serverConfig?.environment.capabilities.automations === true ||
    task?.agent?.type === "review";
  const mayRunScripts = useAtomValue(updateScripts.permissionAtom(environmentId));
  const offersScripts =
    scriptAutomationOf(task) !== null ||
    (mayRunScripts && environment?.serverConfig?.environment.capabilities.scripts === true);
  const offersLimits = environment?.serverConfig?.environment.capabilities.automations === true;
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const allProjects = useProjects();
  const projectsOn = (id: EnvironmentId) =>
    allProjects.filter(
      (project) => project.environmentId === id && matchesScheduledTaskScope(scope, id, project.id),
    );
  const scopedProjects = projectsOn(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  // Editing a task never filters its targets, so it subscribes to no environment's grant.
  const createPermissions = useAtomValue(
    scheduledTaskCreatePermissionsAtom(
      environmentIdsKey(
        task === null ? connectedEnvironments.map((entry) => entry.environmentId) : [],
      ),
    ),
  );
  // A new task offers only permitted targets, plus the current one so the field still names it.
  const runsOnEnvironments =
    task === null
      ? connectedEnvironments.filter(
          (entry, index) => createPermissions[index] || entry.environmentId === environmentId,
        )
      : connectedEnvironments;
  const onlyProfileOn = useOnlyProfileOn();
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
  });
  const webhookDenial = managedCapabilityDenial(useManagedPolicy(environmentId), "webhookTasks");
  const [storedDraft, setStoredDraft] = useState<DraftState>(() =>
    task
      ? taskToDraft(task)
      : {
          ...EMPTY_DRAFT,
          projectId: defaultScheduledTaskProjectId(scopedProjects, scope),
          ...preset,
        },
  );
  const boundThread = useScheduledTaskThread(
    environmentId,
    storedDraft.threadId ? (storedDraft.threadId as ThreadId) : null,
  );
  const withLiveProject = (current: DraftState) =>
    boundThread !== null && boundThread.id === current.threadId
      ? { ...current, projectId: boundThread.projectId }
      : current;
  const draft = withLiveProject(storedDraft);
  const setDraft: Dispatch<SetStateAction<DraftState>> = (update) =>
    setStoredDraft((current) =>
      typeof update === "function" ? update(withLiveProject(current)) : update,
    );
  // Keep the selected project available even when the editor opened in the task's old project scope.
  const projects = allProjects
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        (project.id === draft.projectId ||
          project.id === task?.projectId ||
          (project.archivedAt == null &&
            matchesScheduledTaskScope(scope, environmentId, project.id))),
    )
    .sort((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const submissionPending = useRef(false);
  const editingTaskMissing =
    draft.editingId !== null &&
    tasksQuery.data !== null &&
    !tasksQuery.data.tasks.some((entry) => entry.id === draft.editingId);
  const runAtZone = scheduleTimeZoneLabel(tasksQuery.data?.timeZone);
  const liveTask = tasksQuery.data
    ? (tasksQuery.data.tasks.find((entry) => entry.id === draft.editingId) ?? null)
    : task;
  const selectedProjectId = draft.projectId || projects[0]?.id || "";
  const selectedProject = projects.find((project) => project.id === selectedProjectId);
  const allowsNewWorktree = settings.worktreeProvider === "weave";
  const savedWorkspace = liveTask?.workspaceStrategy;
  const retainsWorktree = savedWorkspace?.type === "worktree";
  const worktreeLabel = allowsNewWorktree
    ? WORKSPACE_MODE_LABELS.worktree
    : "Keep scheduled worktree";
  // A run sent to the thread that triggered it uses that thread's project, checkout and model.
  const configuresRunThread = draft.script === null && draft.threadMode !== "triggering_thread";
  const workspaceMode: WorkspaceMode =
    !allowsNewWorktree && !retainsWorktree && draft.workspaceMode === "worktree"
      ? "root"
      : draft.workspaceMode;
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );

  const firstInstance = instanceEntries[0];
  const draftSelection = draft.modelKey ? splitModelKey(draft.modelKey) : null;
  const activeSelection =
    draftSelection &&
    instanceEntries.some((entry) => entry.instanceId === draftSelection.instanceId && entry.enabled)
      ? draftSelection
      : scheduledTaskDefaultModel(settings, selectedProject ?? null, instanceEntries);
  const activeInstanceId =
    activeSelection?.instanceId ?? firstInstance?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";
  const haikuKey = reviewModelKey(instanceEntries);
  // Bound runs use the thread's current model, so the locked picker shows that one.
  const shownSelection = draft.threadId
    ? (boundThread?.modelSelection ?? null)
    : { instanceId: activeInstanceId, model: activeModel };
  const shownInstanceId = shownSelection?.instanceId ?? activeInstanceId;
  const shownModel = shownSelection?.model ?? "";
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shownInstanceId,
    shownModel,
  );

  const idleCheckinDenial =
    environment?.serverConfig?.environment.capabilities.idleWorkCheckins !== true
      ? "This server does not support idle check-ins."
      : !draft.threadId
        ? "Idle check-ins continue a thread. Add one from that thread’s Automations panel."
        : null;
  const [channelMissingOnSave, setChannelMissingOnSave] = useState(false);
  const channelUnset =
    draft.scheduleMode === "event" && draft.eventKind === "channel_post" && !draft.eventChannelId;

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  const focusField = (selector: string) =>
    document.querySelector<HTMLElement>(`[data-scheduled-task-form] ${selector}`)?.focus();

  const submit = async () => {
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      submissionPending.current ||
      saving ||
      editingTaskMissing ||
      !connected ||
      tasksQuery.data === null
    )
      return;
    const selection = activeSelection;
    const review = draft.review === null ? null : reviewAgentFromDraft(draft.review);
    if (review !== null && "error" in review) {
      reportFailure("Review is incomplete", review.error);
      if (review.field !== undefined) focusField(`[data-review-field="${review.field}"]`);
      return;
    }
    const missing = [
      ...(draft.title.trim() ? [] : [{ name: "a name", selector: "#scheduled-task-title" }]),
      ...(draft.script !== null && !draft.script.path
        ? [{ name: "a script", selector: "#scheduled-task-script" }]
        : []),
      ...(review === null && draft.script === null && !draft.prompt.trim()
        ? [{ name: "a prompt", selector: "#scheduled-task-prompt" }]
        : []),
      ...(draft.script !== null || projects.some((project) => project.id === selectedProjectId)
        ? []
        : [{ name: "a project", selector: "#scheduled-task-project" }]),
      ...(draft.script === null && selection === null
        ? [{ name: "a model", selector: "[data-scheduled-task-model] button" }]
        : []),
    ];
    if (missing.length > 0) {
      reportFailure(
        "Automation is incomplete",
        `Add ${new Intl.ListFormat("en").format(missing.map((entry) => entry.name))}.`,
      );
      focusField(missing[0]!.selector);
      return;
    }
    const parsedFilters = parseWebhookFilterDrafts(draft.filters);
    if (draft.scheduleMode === "webhook" && "error" in parsedFilters) {
      reportFailure("Invalid filter", parsedFilters.error);
      return;
    }
    if (
      draft.scheduleMode === "idle_checkin" &&
      (!draft.threadId || draft.threadMode !== "continue")
    ) {
      reportFailure(
        "Select a main thread",
        "Idle check-ins continue an existing main conversation. Enable it from that thread’s Automations panel and keep continue mode.",
      );
      return;
    }
    const schedule = scheduleFromDraft(draft);
    if (schedule === null) {
      for (const error of scheduleDraftErrors(draft)) reportFailure(error.title, error.description);
      if (channelUnset) {
        setChannelMissingOnSave(true);
        focusField("#scheduled-task-event-channel");
      }
      return;
    }
    const limitErrors = offersLimits ? limitsDraftErrors(draft) : [];
    if (limitErrors.length > 0) {
      for (const error of limitErrors) reportFailure(error.title, error.description);
      focusField(`#scheduled-task-limit-${limitErrors[0]!.field}`);
      return;
    }
    if (
      schedule.type === "webhook" &&
      schedule.signature &&
      (!schedule.signature.header ||
        (!schedule.signature.secret &&
          !(liveTask?.schedule.type === "webhook" && liveTask.webhook?.hasSecret)))
    ) {
      reportFailure("Signing secret is required", "Enter the signature header and secret.");
      return;
    }
    if (
      schedule.type === "interval" &&
      (!Number.isSafeInteger(schedule.everyMs) || schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS)
    ) {
      reportFailure("Invalid interval", "Enter an interval of at least one minute.");
      return;
    }
    if (schedule.type === "once" && !offersOnce) {
      reportFailure(
        "Once is not available here",
        `This environment runs an older version of ${APP_BASE_NAME}. Update it to schedule a one-time automation, or pick another schedule.`,
      );
      return;
    }
    if (task === null && refuseComputer(environmentId)) return;
    const save = async (input: ScheduledTaskUpsertInput) => {
      // Lock before React renders, and keep successful creates locked until the form closes.
      submissionPending.current = true;
      setSaving(true);
      const result = await upsertTask({ environmentId, input });
      setSaving(false);
      if (result._tag === "Failure") {
        submissionPending.current = false;
        if (!isAtomCommandInterrupted(result)) {
          reportFailure("Could not save automation", squashAtomCommandFailure(result));
        }
        return;
      }
      onClose();
      if (task === null) onCreated?.(environmentId, result.value.task.id);
    };
    const target = draft.editingId
      ? { id: draft.editingId as ScheduledTaskId, requireExisting: true }
      : homeForNew(environmentId);
    if (draft.script !== null) {
      const agent = scriptAgentFromDraft(draft.script);
      await save({
        ...scriptAutomationPlaceholders(agent),
        ...target,
        title: draft.title.trim(),
        enabled: draft.enabled,
        schedule,
        agent,
        creationSource: "web",
      });
      return;
    }
    if (selection === null) return;
    const missingCheckout =
      workspaceMode === "existing_worktree" && !draft.existingWorktreePath.trim();
    if (missingCheckout && configuresRunThread) {
      reportFailure("Checkout path is required", "Enter the path of the checkout to run in.");
      return;
    }
    const modelSelection =
      draft.baseModelSelection !== null &&
      draft.baseModelSelection.instanceId === selection.instanceId &&
      draft.baseModelSelection.model === selection.model
        ? draft.baseModelSelection
        : selection;
    // The triggering thread ignores the workspace, so a hidden, unfinished checkout saves as root.
    const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
      workspaceMode === "root" || missingCheckout
        ? { type: "root" }
        : workspaceMode === "existing_worktree"
          ? { type: "existing_worktree", worktreePath: draft.existingWorktreePath.trim() }
          : !allowsNewWorktree && retainsWorktree
            ? savedWorkspace
            : {
                type: "worktree",
                baseRef: draft.baseRef.trim() || "main",
                startFromOrigin: draft.startFromOrigin,
              };
    await save({
      ...target,
      title: draft.title.trim(),
      prompt: draft.prompt.trim() || "Read-only review",
      enabled: draft.enabled,
      schedule,
      projectId: selectedProjectId as ProjectId,
      threadId: draft.threadId ? (draft.threadId as ThreadId) : null,
      ...(draft.editingId !== null && draft.detachFromThread ? { detachFromThread: true } : {}),
      ...(offersThreadModes ? { threadMode: draft.threadMode } : {}),
      workspaceStrategy,
      modelSelection,
      ...(review !== null
        ? { agent: review.agent }
        : liveTask?.agent !== undefined
          ? { agent: { type: "turn" as const } }
          : {}),
      // Tasks have no mode picker; a mode above the administrator's ceiling would fail every run.
      runtimeMode:
        clampManagedRuntimeMode(environment?.serverConfig?.managedPolicy, draft.runtimeMode) ??
        draft.runtimeMode,
      interactionMode: draft.interactionMode,
      ...(offersLimits ? { grant: grantFromDraft(draft) } : {}),
      creationSource: "web",
    });
  };

  const intervalUnits = intervalUnitLabels(draft.intervalCount);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{draft.editingId ? "Edit automation" : "New automation"}</DialogTitle>
        <DialogDescription>
          {draft.script !== null
            ? "Run one of your scripts at set times, without a model."
            : draft.review === null
              ? "Run a prompt automatically on an interval, at a fixed time, once at a set date, when a webhook is called, or when something happens in your threads."
              : "Review threads against your rules on a schedule or when something happens in your threads."}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        {/* Fieldsets default to min-width: min-content, which lets one wide control widen the form past the dialog. */}
        <fieldset disabled={saving} data-scheduled-task-form className="min-w-0 space-y-5">
          {!connected ? (
            <p className="text-sm text-destructive">Reconnect this environment before saving.</p>
          ) : null}
          <Field label="Runs on" htmlFor="scheduled-task-environment">
            <Select
              value={environmentId}
              disabled={task !== null || saving}
              onValueChange={(id) => {
                const next = connectedEnvironments.find((entry) => entry.environmentId === id);
                if (!next) return;
                setEnvironmentId(next.environmentId);
                setDraft((current) => ({
                  ...unbindDraftFromThread(current),
                  projectId: defaultScheduledTaskProjectId(projectsOn(next.environmentId), scope),
                  modelKey: "",
                  baseModelSelection: null,
                  baseRef: "main",
                  startFromOrigin: true,
                  existingWorktreePath: "",
                }));
              }}
            >
              <SelectTrigger id="scheduled-task-environment" size="sm">
                <SelectValue>
                  <span className="flex items-center gap-2">
                    <EnvironmentMachineIcon
                      kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
                      className="size-4"
                    />
                    {environment?.label ?? "Unavailable environment"}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {runsOnEnvironments.map((entry) => {
                  const { secondary } = distinctEnvironmentLabels(entry, connectedEnvironments);
                  return (
                    <SelectItem
                      key={entry.environmentId}
                      value={entry.environmentId}
                      label={entry.label}
                      disabled={task === null && onlyProfileOn(entry.environmentId) !== null}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <EnvironmentMachineIcon
                          kind={resolveEnvironmentMachineKind(entry.serverConfig)}
                          className="size-4"
                        />
                        <span className="min-w-0">
                          <span className="block truncate">{entry.label}</span>
                          {secondary ? (
                            <span className="block max-w-72 truncate text-xs text-muted-foreground">
                              {secondary}
                            </span>
                          ) : null}
                          {task === null ? (
                            <OnlyIn profileName={onlyProfileOn(entry.environmentId)} />
                          ) : null}
                        </span>
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          </Field>
          {task === null && connected && !canOperate ? (
            <p className="text-sm text-destructive" role="status">
              You don't have permission to create automations on this environment.
            </p>
          ) : null}
          {tasksQuery.error ? (
            <p className="text-sm text-destructive" role="status">
              {tasksQuery.error}
            </p>
          ) : null}
          {editingTaskMissing ? (
            <p className="text-xs text-destructive" role="status">
              This automation no longer exists.
            </p>
          ) : null}
          <Field label="Name" htmlFor="scheduled-task-title">
            <Input
              id="scheduled-task-title"
              placeholder="e.g. Check for Sentry issues"
              value={draft.title}
              onChange={(event) =>
                setDraft((current) => ({ ...current, title: event.target.value }))
              }
            />
          </Field>

          {offersReview || offersScripts ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>Each run</Label>
              <ToggleGroup
                aria-label="What each run does"
                value={[
                  draft.script !== null ? "script" : draft.review === null ? "turn" : "review",
                ]}
                onValueChange={(values) => {
                  const kind = values[0];
                  if (kind === "turn")
                    setDraft((current) => ({ ...current, review: null, script: null }));
                  if (kind === "script")
                    setDraft((current) => ({
                      ...unbindDraftFromThread(current),
                      threadMode: "new_thread",
                      review: null,
                      script: current.script ?? { path: "", channelId: "" },
                      // A script runs at set times only.
                      ...(["webhook", "event", "idle_checkin"].includes(current.scheduleMode) ||
                      (task === null && current.scheduleMode === "fixed")
                        ? { scheduleMode: "interval", intervalCount: "1", intervalUnit: "hours" }
                        : {}),
                    }));
                  if (kind === "review")
                    setDraft((current) => ({
                      ...unbindDraftFromThread(current),
                      script: null,
                      // A new review starts paused on a cheap model, as watchers did.
                      ...(task === null && current.review === null
                        ? {
                            enabled: false,
                            ...(haikuKey === null
                              ? {}
                              : { modelKey: haikuKey, baseModelSelection: null }),
                          }
                        : {}),
                      threadMode: "new_thread",
                      workspaceMode: "root",
                      review:
                        current.review ??
                        (liveTask?.agent?.type === "review"
                          ? reviewDraftFromAgent(liveTask.agent)
                          : newReviewDraft(randomUUID())),
                    }));
                }}
              >
                <Toggle value="turn">Runs an agent</Toggle>
                {offersReview ? <Toggle value="review">Reviews threads</Toggle> : null}
                {offersScripts ? <Toggle value="script">Runs a script</Toggle> : null}
              </ToggleGroup>
            </div>
          ) : null}

          {draft.script !== null ? (
            <ScriptAutomationFields
              environmentId={environmentId}
              draft={draft.script}
              onChange={(patch) =>
                setDraft((current) =>
                  current.script === null
                    ? current
                    : { ...current, script: { ...current.script, ...patch } },
                )
              }
            />
          ) : draft.review === null ? (
            <ScheduledTaskDestination
              environmentId={environmentId}
              projectId={selectedProjectId}
              threadId={draft.threadId ? (draft.threadId as ThreadId) : null}
              threadMode={draft.threadMode}
              eventTrigger={draft.scheduleMode === "event" && draft.eventKind !== "channel_post"}
              disabled={saving || !connected}
              onSelect={(thread) =>
                setDraft((current) =>
                  thread === null
                    ? { ...unbindDraftFromThread(current), threadMode: "new_thread" }
                    : moveDraftToThread(current, thread),
                )
              }
              onThreadModeChange={
                offersThreadModes
                  ? (threadMode) =>
                      setDraft((current) => ({
                        ...(threadMode === "new_thread" || threadMode === "triggering_thread"
                          ? unbindDraftFromThread(current)
                          : current),
                        threadMode,
                      }))
                  : undefined
              }
            />
          ) : null}

          {configuresRunThread ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Project" htmlFor="scheduled-task-project">
                <Select
                  value={selectedProjectId}
                  onValueChange={(projectId) =>
                    setDraft((current) => changeDraftProject(current, projectId ?? ""))
                  }
                >
                  <SelectTrigger size="sm" id="scheduled-task-project">
                    <SelectValue placeholder="Select a project">
                      {selectedProject?.title}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id} label={project.title}>
                        <span className="block truncate">{project.title}</span>
                        {allProjects.some(
                          (other) =>
                            other.title === project.title &&
                            (other.environmentId !== project.environmentId ||
                              other.id !== project.id),
                        ) ? (
                          <span className="block max-w-72 truncate text-xs text-muted-foreground">
                            {project.workspaceRoot}
                          </span>
                        ) : null}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </Field>

              {draft.review === null ? (
                <Field label="Workspace" htmlFor="scheduled-task-workspace">
                  <Select
                    value={workspaceMode}
                    onValueChange={(value) =>
                      setDraft((current) => ({ ...current, workspaceMode: value as WorkspaceMode }))
                    }
                  >
                    <SelectTrigger size="sm" id="scheduled-task-workspace">
                      <SelectValue>
                        {workspaceMode === "worktree"
                          ? worktreeLabel
                          : WORKSPACE_MODE_LABELS[workspaceMode]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {allowsNewWorktree || retainsWorktree ? (
                        <SelectItem value="worktree">{worktreeLabel}</SelectItem>
                      ) : null}
                      <SelectItem value="root">Use the project checkout</SelectItem>
                      <SelectItem value="existing_worktree">Use a specific checkout</SelectItem>
                    </SelectPopup>
                  </Select>
                </Field>
              ) : null}
            </div>
          ) : null}

          {configuresRunThread && draft.review === null && workspaceMode === "worktree" ? (
            <Field label="Base branch" htmlFor="scheduled-task-base-ref">
              <WorktreeBaseBranchPicker
                key={`${environmentId}:${selectedProjectId}`}
                id="scheduled-task-base-ref"
                environmentId={environmentId}
                cwd={selectedProject?.workspaceRoot ?? null}
                value={draft.baseRef}
                onValueChange={(baseRef) => setDraft((current) => ({ ...current, baseRef }))}
                startFromOrigin={draft.startFromOrigin}
                onStartFromOriginChange={(startFromOrigin) =>
                  setDraft((current) => ({ ...current, startFromOrigin }))
                }
                disabled={saving || !connected || !allowsNewWorktree}
              />
            </Field>
          ) : null}
          {configuresRunThread && draft.review === null && workspaceMode === "existing_worktree" ? (
            <Field label="Checkout path" htmlFor="scheduled-task-checkout">
              <Input
                id="scheduled-task-checkout"
                value={draft.existingWorktreePath}
                placeholder="/path/to/checkout"
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    existingWorktreePath: resolvePastedPath(
                      current.existingWorktreePath,
                      event.target.value,
                    ),
                  }))
                }
              />
            </Field>
          ) : null}

          {draft.script !== null ? null : draft.review !== null ? (
            <ReviewAgentFields
              draft={draft.review}
              onChange={(update) =>
                setDraft((current) =>
                  current.review === null
                    ? current
                    : { ...current, review: update(current.review) },
                )
              }
            />
          ) : (
            <Field label="Prompt" htmlFor="scheduled-task-prompt">
              <Textarea
                id="scheduled-task-prompt"
                className="max-h-64 overflow-y-auto"
                placeholder="What should the agent do each time this runs?"
                value={draft.prompt}
                readOnly={draft.scheduleMode === "idle_checkin"}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, prompt: event.target.value }))
                }
              />
            </Field>
          )}

          {configuresRunThread ? (
            <Field label="Model">
              <div data-scheduled-task-model>
                <ProviderModelPicker
                  environmentId={environmentId}
                  // The saved selection only seeds new threads; bound runs ignore it.
                  disabled={saving || !connected || draft.threadId !== ""}
                  activeInstanceId={shownInstanceId}
                  model={shownModel}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  isComposerOwned={false}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onInstanceModelChange={(instanceId, model) =>
                    setDraft((current) => ({ ...current, modelKey: `${instanceId}:${model}` }))
                  }
                />
              </div>
            </Field>
          ) : null}

          <div className="space-y-3">
            {task?.schedule.type === "interval" &&
            task.schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS ? (
              <p className="text-sm text-muted-foreground" role="status">
                This automation uses a legacy interval below one minute. Saving updates it to at
                least one minute.
              </p>
            ) : null}
            {/* Wraps the toggle below the label when both don't fit, as on phones. */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>Schedule</Label>
              <ToggleGroup
                aria-label="Schedule type"
                className="flex-wrap"
                value={[draft.scheduleMode]}
                onValueChange={(values) => {
                  const mode = values[0] as ScheduleMode | undefined;
                  if (
                    mode === "idle_checkin" ||
                    mode === "fixed" ||
                    mode === "once" ||
                    mode === "cron" ||
                    mode === "interval" ||
                    mode === "webhook" ||
                    mode === "event"
                  )
                    setDraft((current) => {
                      const suggested =
                        mode === "once" && !current.runAt
                          ? new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000)
                          : null;
                      return {
                        ...current,
                        scheduleMode: mode,
                        ...(mode === "idle_checkin"
                          ? {
                              title: "Idle work check-in",
                              threadMode: "continue" as const,
                            }
                          : {}),
                        // Keep the instant too, so an hour that repeats when clocks go back stays exact.
                        ...(suggested === null
                          ? {}
                          : {
                              runAt: toDateTimeLocalValue(suggested),
                              savedRunAt: suggested.toISOString(),
                            }),
                        prompt:
                          mode === "webhook" && !current.prompt.trim()
                            ? DEFAULT_WEBHOOK_PROMPT
                            : current.prompt,
                      };
                    });
                }}
              >
                <Toggle value="fixed">At a time</Toggle>
                {offersOnce || draft.scheduleMode === "once" ? (
                  <Toggle value="once">Once</Toggle>
                ) : null}
                <Toggle value="interval">Interval</Toggle>
                {offersCron || draft.scheduleMode === "cron" ? (
                  <Toggle value="cron">Cron</Toggle>
                ) : null}
                {draft.script !== null ? null : idleCheckinDenial === null ? (
                  <Toggle value="idle_checkin">Idle check-in</Toggle>
                ) : (
                  <Tooltip>
                    <TooltipTrigger render={<span className="inline-flex" />}>
                      <Toggle value="idle_checkin" disabled>
                        Idle check-in
                      </Toggle>
                    </TooltipTrigger>
                    <TooltipPopup>{idleCheckinDenial}</TooltipPopup>
                  </Tooltip>
                )}
                {draft.script !== null ? null : (
                  <Toggle
                    value="webhook"
                    disabled={webhookDenial !== undefined && draft.scheduleMode !== "webhook"}
                  >
                    Webhook
                  </Toggle>
                )}
                {draft.script !== null ? null : eventTriggersSupported ||
                  draft.scheduleMode === "event" ? (
                  <Toggle value="event">Event</Toggle>
                ) : null}
              </ToggleGroup>
            </div>

            {webhookDenial !== undefined && draft.script === null ? (
              <ManagedNotice>
                {draft.scheduleMode === "webhook"
                  ? `${webhookDenial} Switch this automation to a time or an interval, or turn it off, to save it.`
                  : webhookDenial}
              </ManagedNotice>
            ) : null}
            {/* A disabled task still saves, so keep its fields reachable for fixing. */}
            {draft.scheduleMode === "webhook" &&
            webhookDenial !== undefined &&
            draft.enabled ? null : draft.scheduleMode === "webhook" ? (
              <div className="space-y-4">
                <WebhookEndpointField environmentId={environmentId} task={liveTask} />
                <p className="text-xs text-muted-foreground">
                  {
                    "Each request runs the prompt. Use {{body.path}}, {{headers.name}}, {{query.name}}, {{body}} or {{request}} in the prompt; only what it names reaches the agent."
                  }
                </p>
                <WebhookFiltersField
                  filters={draft.filters}
                  onChange={(filters) => setDraft((current) => ({ ...current, filters }))}
                />
                <Field
                  label="Duplicate request key"
                  hint="template, optional"
                  htmlFor="scheduled-task-replay-key"
                >
                  <Input
                    id="scheduled-task-replay-key"
                    placeholder="{{headers.delivery-id}}"
                    value={draft.replayKey}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, replayKey: event.target.value }))
                    }
                  />
                </Field>
                <p className="text-xs text-muted-foreground">
                  Requests with the same key run only once within 7 days.
                </p>
                <Field
                  label="Coalesce key"
                  hint="template, optional"
                  htmlFor="scheduled-task-coalesce-key"
                >
                  <Input
                    id="scheduled-task-coalesce-key"
                    placeholder="{{body.id}}"
                    value={draft.coalesceKey}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, coalesceKey: event.target.value }))
                    }
                  />
                </Field>
                <Field
                  label="Coalesce window"
                  hint="seconds, 10–3600"
                  htmlFor="scheduled-task-coalesce-window"
                >
                  <Input
                    id="scheduled-task-coalesce-window"
                    type="number"
                    nativeInput
                    min={10}
                    max={3600}
                    placeholder="120"
                    value={draft.coalesceWindowSeconds}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        coalesceWindowSeconds: event.target.value,
                      }))
                    }
                  />
                </Field>
                <p className="text-xs text-muted-foreground">
                  Coalescing runs the latest payload once when the window from the first delivery
                  closes. Empty keys run normally.
                </p>
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor="scheduled-task-signature">Require signature</Label>
                    <p className="text-sm text-muted-foreground">
                      Reject requests without a valid HMAC-SHA256 signature of the body.
                    </p>
                  </div>
                  <Switch
                    id="scheduled-task-signature"
                    checked={draft.signatureEnabled}
                    onCheckedChange={(signatureEnabled) =>
                      setDraft((current) => ({ ...current, signatureEnabled }))
                    }
                  />
                </div>
                {draft.signatureEnabled ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Header" htmlFor="scheduled-task-signature-header">
                      <Input
                        id="scheduled-task-signature-header"
                        value={draft.signatureHeader}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            signatureHeader: event.target.value,
                          }))
                        }
                      />
                    </Field>
                    <Field label="Prefix" htmlFor="scheduled-task-signature-prefix">
                      <Input
                        id="scheduled-task-signature-prefix"
                        value={draft.signaturePrefix}
                        placeholder="None"
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            signaturePrefix: event.target.value,
                          }))
                        }
                      />
                    </Field>
                    <Field label="Encoding" htmlFor="scheduled-task-signature-encoding">
                      <Select
                        value={draft.signatureEncoding}
                        onValueChange={(value) =>
                          setDraft((current) => ({
                            ...current,
                            signatureEncoding: value === "base64" ? "base64" : "hex",
                          }))
                        }
                      >
                        <SelectTrigger size="sm" id="scheduled-task-signature-encoding">
                          <SelectValue>{draft.signatureEncoding}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="hex">hex</SelectItem>
                          <SelectItem value="base64">base64</SelectItem>
                        </SelectPopup>
                      </Select>
                    </Field>
                    <Field label="Secret" htmlFor="scheduled-task-signature-secret">
                      <Input
                        id="scheduled-task-signature-secret"
                        type="password"
                        autoComplete="off"
                        value={draft.signatureSecret}
                        placeholder={
                          liveTask?.schedule.type === "webhook" && liveTask.webhook?.hasSecret
                            ? "Unchanged"
                            : "Shared secret"
                        }
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            signatureSecret: event.target.value,
                          }))
                        }
                      />
                    </Field>
                  </div>
                ) : null}
              </div>
            ) : draft.scheduleMode === "event" ? (
              <EventTriggerFields
                environmentId={environmentId}
                draft={draft}
                setDraft={setDraft}
                channelError={channelMissingOnSave && channelUnset}
              />
            ) : draft.scheduleMode === "once" ? (
              <div className="flex items-center gap-2">
                <Label htmlFor="scheduled-task-run-at">Run on</Label>
                <Input
                  type="datetime-local"
                  id="scheduled-task-run-at"
                  nativeInput
                  className="w-56"
                  value={draft.runAt}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, runAt: event.target.value }))
                  }
                />
              </div>
            ) : draft.scheduleMode === "cron" ? (
              <div className="space-y-2">
                <Label htmlFor="scheduled-task-cron">Cron expression</Label>
                <Input
                  id="scheduled-task-cron"
                  value={draft.cronExpression ?? ""}
                  placeholder="*/5 * * * *"
                  aria-describedby="scheduled-task-cron-help"
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, cronExpression: event.target.value }))
                  }
                />
                <p id="scheduled-task-cron-help" className="text-xs text-muted-foreground">
                  Minute, hour, day of month, month, day of week. Uses the environment time zone
                  {runAtZone === undefined ? "." : ` (${runAtZone}).`}
                </p>
              </div>
            ) : draft.scheduleMode === "fixed" ? (
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <Label htmlFor="scheduled-task-time">Run at</Label>
                  <Input
                    type="time"
                    id="scheduled-task-time"
                    aria-describedby={
                      runAtZone === undefined ? undefined : "scheduled-task-time-zone"
                    }
                    nativeInput
                    className="w-40 sm:w-32"
                    value={draft.timeOfDay}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, timeOfDay: event.target.value }))
                    }
                  />
                  {runAtZone === undefined ? null : (
                    <span id="scheduled-task-time-zone" className="text-xs text-muted-foreground">
                      {runAtZone}
                    </span>
                  )}
                  <span className="text-xs text-muted-foreground">on</span>
                </div>
                <ToggleGroup
                  multiple
                  variant="outline"
                  size="sm"
                  aria-label="Days to run"
                  value={[...draft.weekdays].map(String)}
                  onValueChange={(values) => {
                    if (values.length === 0) return;
                    setDraft((current) => ({
                      ...current,
                      weekdays: new Set(values.map(Number)),
                    }));
                  }}
                >
                  {WEEKDAY_ORDER.map((day) => (
                    <Toggle key={day} value={String(day)} aria-label={WEEKDAY_LABELS[day]}>
                      {WEEKDAY_SHORT[day]}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>
            ) : draft.scheduleMode === "idle_checkin" ? (
              <p className="text-xs text-muted-foreground">
                Every 30 minutes, asks this main thread about ready work when it is idle and at most
                one subagent is working. Turn Enabled off to stop.
              </p>
            ) : (
              <div className="flex items-center gap-2">
                <div className="shrink-0">
                  <Label htmlFor="scheduled-task-interval">Run every</Label>
                </div>
                <Input
                  type="number"
                  id="scheduled-task-interval"
                  nativeInput
                  min={1}
                  step="any"
                  className="w-24"
                  value={draft.intervalCount}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, intervalCount: event.target.value }))
                  }
                />
                <div className="w-28">
                  <Select
                    value={draft.intervalUnit}
                    onValueChange={(intervalUnit) =>
                      intervalUnit !== null && setDraft((current) => ({ ...current, intervalUnit }))
                    }
                    items={intervalUnits}
                  >
                    <SelectTrigger aria-label="Unit">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="minutes">{intervalUnits.minutes}</SelectItem>
                      <SelectItem value="hours">{intervalUnits.hours}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              </div>
            )}
          </div>

          {draft.scheduleMode === "idle_checkin" ||
          (draft.scheduleMode === "interval" && draft.intervalOptions?.checkin) ? (
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="scheduled-task-always-run">Run even when unchanged</Label>
              <Switch
                id="scheduled-task-always-run"
                checked={draft.intervalOptions?.alwaysRun === true}
                onCheckedChange={(alwaysRun) =>
                  setDraft((current) => ({
                    ...current,
                    intervalOptions: { ...current.intervalOptions, alwaysRun },
                  }))
                }
              />
            </div>
          ) : null}
          {offersLimits && draft.script === null ? (
            <LimitFields
              draft={draft}
              costNotice={
                task !== null &&
                draft.modelKey === `${task.modelSelection.instanceId}:${task.modelSelection.model}`
                  ? costLimitNotice(task)
                  : null
              }
              setDraft={setDraft}
            />
          ) : null}
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="scheduled-task-enabled">Enabled</Label>
              <p id="scheduled-task-enabled-description" className="text-sm text-muted-foreground">
                Disabled automations stay saved but do not run.
              </p>
            </div>
            <Switch
              id="scheduled-task-enabled"
              aria-describedby="scheduled-task-enabled-description"
              checked={draft.enabled}
              onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
            />
          </div>
        </fieldset>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
          Cancel
        </DialogClose>
        <Button
          size="sm"
          disabled={
            !canOperate ||
            saving ||
            editingTaskMissing ||
            !connected ||
            !tasksQuery.data ||
            (draft.enabled && draft.scheduleMode === "webhook" && webhookDenial !== undefined)
          }
          onClick={() => void submit()}
        >
          {draft.editingId ? "Save automation" : "Create automation"}
        </Button>
      </DialogFooter>
    </>
  );
}
