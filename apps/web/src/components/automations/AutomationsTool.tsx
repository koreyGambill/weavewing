import { compactEnvironmentLabels } from "@weave/client-runtime/environment-labels";
import { Tabs } from "@base-ui/react/tabs";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { untilLabel } from "@weave/client-runtime/relative-time";
import {
  type EnvironmentId,
  type ProjectId,
  type ScheduledTask,
  type ScopedThreadRef,
  scriptAutomationOf,
} from "@weave/contracts";
import { readableMessageText } from "@weave/shared/composerContextReferences";
import { useNavigate } from "@tanstack/react-router";
import { LayoutTemplateIcon, PlusIcon, SettingsIcon, XIcon, ZapIcon } from "lucide-react";
import { lazy, type RefObject, Suspense, useEffect, useRef, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import {
  ALL_THREADS_SCOPE,
  CURRENT_THREAD_SCOPE,
  scopedThreadRef,
  setPanelThreadScope,
  usePanelThreadScopes,
} from "../../panelThreadScope";
import { useProjects, useThreadShell, useThreadTitles } from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironments } from "../../state/environments";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import {
  SideToolEmpty,
  SideToolStrip,
  SideToolTable,
  SideToolTabs,
  SideToolUtcToggle,
  useSideToolPreferences,
} from "../SideToolFrame";
import { ThreadTitle } from "../ThreadTitle";
import { CheckedLabel, ToolFilterMenuTrigger } from "../ToolFilterMenuTrigger";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AutomationDetail } from "./AutomationDetail";
import { AUTOMATION_TEMPLATES } from "./automationTemplates";
import { EnvironmentAutomationHistory } from "./AutomationHistory";
import {
  AUTOMATION_COLUMNS,
  AUTOMATION_TABLE_CLASS,
  AutomationRuleRow,
  AutomationSectionRow,
} from "./AutomationRuleRow";
import {
  type AutomationEntry,
  type AutomationListRow,
  automationList,
  pendingScheduledMessages,
  pendingWakes,
} from "./automationsTool.logic";
import type { AutomationStatusFilter } from "./automationsView.logic";
import { useAutomationInventory, useCreatableEnvironments } from "./useAutomationInventory";
import { AutomationsFirstRun, AutomationsThreadEmpty } from "./AutomationsEmpty";
import { IdleCheckinOffer } from "./IdleCheckinOffer";
import type { ScheduledTaskDraftPreset } from "../settings/scheduledTasksSettings.logic";
import { automationRowKey, useAutomationActions, useThreadContext } from "./useAutomations";

const ScheduledTaskEditorDialog = lazy(async () => ({
  default: (await import("../settings/ScheduledTasksSettings")).ScheduledTaskEditorDialog,
}));

const STATUS_LABELS: Record<AutomationStatusFilter, string> = {
  all: "All rules",
  active: "On",
  paused: "Paused",
};

function backToList(list: RefObject<HTMLDivElement | null>, rowKey: string | null) {
  useThreadContextSidebarStore.getState().selectAutomation(null);
  // Focus the row that opened the detail once the list has rendered again.
  requestAnimationFrame(() => {
    Array.from(list.current?.querySelectorAll<HTMLElement>("[data-automation-row]") ?? [])
      .find((element) => element.dataset.automationRow === rowKey)
      ?.focus();
  });
}

/**
 * The rules that act on their own: each with its trigger, the threads it reaches, how its last run
 * went and when it fires next, then their run history. It lists only the rules that reach the
 * thread on screen until the user shows every thread, or opens it on one rule.
 */
export function AutomationsTool({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const thread = useThreadContext(threadRef);
  const selection = useThreadContextSidebarStore((state) => state.automationSelection);
  const scope = usePanelThreadScopes((state) => state.automations);
  const wantedRef = scopedThreadRef(scope, threadRef);
  const scopeContext = useThreadContext(wantedRef);
  // An archived or deleted thread has no context to scope by, so the list shows every rule.
  const scopeRef = scopeContext === null ? null : wantedRef;
  const scopeTitle = useThreadShell(scopeRef)?.title ?? null;
  const connected = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const projects = useProjects();
  const navigate = useNavigate();
  const tab = useThreadContextSidebarStore((state) => state.automationTab);
  const setTab = useThreadContextSidebarStore((state) => state.setAutomationTab);
  /** The computer whose runs were asked for last, listed first. */
  const [runsFirst, setRunsFirst] = useState<string | null>(null);
  /** The automation each computer's runs are of; every one's without an entry. */
  const [runsOf, setRunsOf] = useState<ReadonlyMap<string, string | null>>(new Map());
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<AutomationStatusFilter>("all");
  const [showFinished, setShowFinished] = useState(false);
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
    preset?: ScheduledTaskDraftPreset;
  } | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const utc = useSideToolPreferences((preferences) => preferences.utc);
  const setUtc = useSideToolPreferences((preferences) => preferences.setUtc);
  const nowMs = minuteTickMs(useNowMinute());
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inventory = useAutomationInventory(connected);
  const creatable = useCreatableEnvironments(connected);
  const scoped =
    scopeRef !== null && scopeContext !== null
      ? { environmentId: scopeRef.environmentId, context: scopeContext }
      : null;
  const list = automationList(inventory.entries, { thread: scoped, filter: search, status, nowMs });
  const preferredEnvironmentId = threadRef?.environmentId ?? connected[0];
  // New creates where the user is when that server permits it, otherwise on the first one that does.
  const newEnvironmentId =
    preferredEnvironmentId !== undefined && creatable.has(preferredEnvironmentId)
      ? preferredEnvironmentId
      : connected.find((environmentId) => creatable.has(environmentId));
  const canCreate = newEnvironmentId !== undefined;
  const selectedKey =
    selection === null ? null : automationRowKey(selection.environmentId, selection.taskId);
  const filtering = search.trim() !== "" || status !== "all";
  const finishedExpanded = showFinished || search.trim() !== "";
  const multipleEnvironments = connected.length > 1;
  const environmentLabels = compactEnvironmentLabels(environments);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Escape leaves the detail from anywhere in the tool or its side panel, including after focus fell back to the page.
  useEffect(() => {
    if (selectedKey === null || tab !== "rules") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const inPanel = target === null || target === document.body;
      // The tool also opens in a tile, where no side panel surrounds it.
      const inTool = target !== null && rootRef.current?.contains(target) === true;
      if (!inPanel && !inTool && !target?.closest("[data-side-area]")) return;
      // Menus and dialogs close themselves first.
      if (target?.closest('[role="menu"], [role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      backToList(listRef, selectedKey);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selectedKey, tab]);

  const openNew = (preset?: ScheduledTaskDraftPreset) => {
    if (newEnvironmentId === undefined) return;
    setEditor({ environmentId: newEnvironmentId, task: null, ...(preset ? { preset } : {}) });
  };
  const openNewForThread = () => {
    if (scopeRef === null) return;
    setEditor({
      environmentId: scopeRef.environmentId,
      task: null,
      preset: { threadId: scopeRef.threadId, threadMode: "continue" },
    });
  };
  /** Opens what was just created, and lets the list behind it show it too. */
  const showCreated = (environmentId: EnvironmentId, taskId: string) => {
    if (scopeRef !== null && editor?.preset?.threadId !== scopeRef.threadId) setScope(false);
    setSearch("");
    setStatus("all");
    setTab("rules");
    setCreatedId(taskId);
    useThreadContextSidebarStore.getState().selectAutomation({ environmentId, taskId });
  };
  const openSettings = () =>
    void navigate({
      to: "/settings/scheduled-tasks",
      search: preferredEnvironmentId ? { environmentId: preferredEnvironmentId } : {},
    });
  const setScope = (on: boolean) =>
    setPanelThreadScope("automations", on ? CURRENT_THREAD_SCOPE : ALL_THREADS_SCOPE);

  const projectTitles = (environmentId: EnvironmentId) =>
    new Map<ProjectId, string>(
      projects
        .filter((project) => project.environmentId === environmentId)
        .map((project) => [project.id, project.title] as const),
    );
  const scriptPaths = inventory.entries.flatMap(({ task }) => scriptAutomationOf(task)?.path ?? []);
  const row = (model: AutomationListRow) => (
    <AutomationRuleRow
      key={automationRowKey(model.environmentId, model.task.id)}
      row={model}
      nowMs={nowMs}
      utc={utc}
      thread={scoped?.environmentId === model.environmentId ? scoped.context : null}
      contextThreadId={
        threadRef?.environmentId === model.environmentId ? thread?.threadId : undefined
      }
      projectTitles={projectTitles(model.environmentId)}
      timeZone={inventory.timeZones.get(model.environmentId)}
      environmentLabel={
        multipleEnvironments ? (environmentLabels.get(model.environmentId) ?? null) : null
      }
      scriptPaths={scriptPaths}
      onOpen={() =>
        useThreadContextSidebarStore
          .getState()
          .selectAutomation({ environmentId: model.environmentId, taskId: model.task.id })
      }
      onEdit={(task) => setEditor({ environmentId: model.environmentId, task })}
    />
  );

  const empty = list.rules.length === 0 && list.off.length === 0 && list.finished.length === 0;
  const loading = inventory.entries.length === 0 && inventory.loading.length > 0;

  const rules =
    selection !== null ? (
      <AutomationDetail
        environmentId={selection.environmentId as EnvironmentId}
        taskId={selection.taskId}
        thread={
          scoped?.environmentId === selection.environmentId
            ? scoped.context
            : threadRef?.environmentId === selection.environmentId
              ? thread
              : null
        }
        isNew={createdId === selection.taskId}
        onBack={() => backToList(listRef, selectedKey)}
        onEdit={(task) =>
          setEditor({ environmentId: selection.environmentId as EnvironmentId, task })
        }
        onShowRuns={() => {
          setRunsFirst(selection.environmentId);
          setRunsOf(new Map([[selection.environmentId, selection.taskId]]));
          setTab("runs");
        }}
      />
    ) : (
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        {scopeRef !== null ? (
          <div className="flex min-w-0 px-2 pt-2">
            <Badge variant="outline" size="control" className="min-w-0">
              <ThreadTitle thread={scopeRef}>
                This thread{scopeTitle ? `: ${scopeTitle}` : ""}
              </ThreadTitle>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Show automations for every thread"
                      onClick={() => setScope(false)}
                    />
                  }
                >
                  <XIcon />
                </TooltipTrigger>
                <TooltipPopup>Show automations for every thread</TooltipPopup>
              </Tooltip>
            </Badge>
          </div>
        ) : null}
        {scopeRef !== null ? <IdleCheckinOffer threadRef={scopeRef} /> : null}
        {inventory.errors.map(({ environmentId, error }) => (
          <p key={environmentId} role="alert" className="px-2 pt-2 text-destructive">
            Could not load automations
            {multipleEnvironments
              ? ` on ${environmentLabels.get(environmentId) ?? "a server"}`
              : ""}
            : {error}
          </p>
        ))}
        {connected.length === 0 ? (
          <SideToolEmpty icon={<ZapIcon />}>
            Connect to a server to see its automations.
          </SideToolEmpty>
        ) : loading ? (
          <SideToolEmpty>Loading automations…</SideToolEmpty>
        ) : empty && filtering ? (
          <SideToolEmpty>No automations match.</SideToolEmpty>
        ) : empty && scopeRef !== null ? (
          <AutomationsThreadEmpty
            elsewhere={
              automationList(inventory.entries, { thread: null, filter: "", status: "all", nowMs })
                .rules.length
            }
            disabled={!creatable.has(scopeRef.environmentId)}
            onShowAll={() => setScope(false)}
            onNewForThread={openNewForThread}
          />
        ) : empty ? (
          <AutomationsFirstRun disabled={!canCreate} onNew={openNew} />
        ) : (
          <SideToolTable
            label="Automations"
            headings={AUTOMATION_COLUMNS}
            className={AUTOMATION_TABLE_CLASS}
          >
            {list.rules.map(row)}
            {list.off.length > 0 ? (
              <AutomationSectionRow>
                <span className="font-medium text-muted-foreground">Off for this thread</span>
              </AutomationSectionRow>
            ) : null}
            {list.off.map(row)}
            {list.finished.length > 0 ? (
              <AutomationSectionRow>
                <CollapsibleSectionHeader
                  expanded={finishedExpanded}
                  onClick={() => setShowFinished(!finishedExpanded)}
                  disabled={search.trim() !== ""}
                  accessory={<span>{list.finished.length}</span>}
                >
                  Finished
                </CollapsibleSectionHeader>
              </AutomationSectionRow>
            ) : null}
            {finishedExpanded ? list.finished.map(row) : null}
          </SideToolTable>
        )}
        {scopeRef === null ? <ScheduledMessagesList entries={inventory.entries} /> : null}
        {scopeRef === null ? <PendingWakesNote entries={inventory.entries} /> : null}
      </div>
    );

  const templateItems = AUTOMATION_TEMPLATES.map((template) => (
    <MenuItem key={template.label} onClick={() => openNew(template.preset)}>
      {template.label}
    </MenuItem>
  ));

  return (
    <Tabs.Root
      ref={rootRef}
      value={tab}
      onValueChange={(value) => setTab(value === "runs" ? "runs" : "rules")}
      className="@container/side-tool flex min-h-0 min-w-0 flex-1 flex-col text-xs"
    >
      <SideToolStrip
        name="Automations"
        views={
          <SideToolTabs
            label="Automations views"
            value={tab}
            onChange={(value) => setTab(value === "runs" ? "runs" : "rules")}
            tabs={[
              {
                value: "rules",
                label: "Rules",
                count: list.rules.length + list.off.length,
              },
              { value: "runs", label: "Runs" },
            ]}
          />
        }
        search={
          tab === "rules" && selection === null
            ? { label: "Search automations", value: search, onChange: setSearch }
            : null
        }
        filter={
          tab === "rules" && selection === null ? (
            <Menu>
              <ToolFilterMenuTrigger
                label="Filter automations"
                tooltip={`${STATUS_LABELS[status]}${scopeRef !== null ? ", this thread" : ""}`}
                active={status !== "all" || scopeRef !== null}
              />
              <MenuPopup align="end">
                <MenuRadioGroup
                  value={status}
                  onValueChange={(value) => {
                    if (value === "all" || value === "active" || value === "paused")
                      setStatus(value);
                  }}
                >
                  {(["all", "active", "paused"] as const).map((value) => (
                    <MenuRadioItem key={value} value={value}>
                      <CheckedLabel>{STATUS_LABELS[value]}</CheckedLabel>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuCheckboxItem
                  checked={scopeRef !== null}
                  disabled={threadRef === null && scopeRef === null}
                  onCheckedChange={setScope}
                >
                  Only this thread
                </MenuCheckboxItem>
              </MenuPopup>
            </Menu>
          ) : null
        }
        actions={
          <>
            <SideToolUtcToggle utc={utc} onChange={setUtc} />
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Automation settings"
                    onClick={openSettings}
                  />
                }
              >
                <SettingsIcon />
              </TooltipTrigger>
              <TooltipPopup>Open automations in Settings</TooltipPopup>
            </Tooltip>
            <Menu>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <MenuTrigger
                      disabled={!canCreate}
                      render={
                        <Button variant="ghost" size="icon-sm" aria-label="New from template" />
                      }
                    />
                  }
                >
                  <LayoutTemplateIcon />
                </TooltipTrigger>
                <TooltipPopup>New from template</TooltipPopup>
              </Tooltip>
              <MenuPopup align="end">{templateItems}</MenuPopup>
            </Menu>
            <Button variant="outline" size="sm" disabled={!canCreate} onClick={() => openNew()}>
              <PlusIcon />
              New
            </Button>
          </>
        }
        overflowActions={
          <>
            <MenuItem disabled={!canCreate} onClick={() => openNew()}>
              New automation
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger disabled={!canCreate}>New from template</MenuSubTrigger>
              <MenuSubPopup>{templateItems}</MenuSubPopup>
            </MenuSub>
            <MenuCheckboxItem checked={utc} onCheckedChange={setUtc}>
              Show times in UTC
            </MenuCheckboxItem>
            <MenuItem onClick={openSettings}>Open in Settings</MenuItem>
          </>
        }
      />
      {tab === "rules" ? (
        rules
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2.5">
          {connected.length === 0 ? (
            <SideToolEmpty>Connect to a server to see automation runs.</SideToolEmpty>
          ) : null}
          {connected
            .toSorted((a, b) => Number(b === runsFirst) - Number(a === runsFirst))
            .map((environmentId) => (
              <EnvironmentAutomationHistory
                key={environmentId}
                environmentId={environmentId}
                grouped={multipleEnvironments}
                chosen={runsOf.get(environmentId) ?? null}
                onChoose={(taskId) => setRunsOf(new Map(runsOf).set(environmentId, taskId))}
              />
            ))}
        </div>
      )}
      {editor ? (
        <Suspense fallback={null}>
          <ScheduledTaskEditorDialog
            key={`${editor.environmentId}:${editor.task?.id ?? "new"}`}
            initialEnvironmentId={editor.environmentId}
            task={editor.task}
            preset={editor.preset}
            onClose={() => setEditor(null)}
            onCreated={showCreated}
          />
        </Suspense>
      ) : null}
    </Tabs.Root>
  );
}

/**
 * Messages the user scheduled are not automations either; they are listed with their thread and
 * time so they can be cancelled here as well as above their thread's composer.
 */
function ScheduledMessagesList({ entries }: { entries: ReadonlyArray<AutomationEntry> }) {
  const messages = pendingScheduledMessages(entries);
  const titles = useThreadTitles(messages.map((entry) => entry.thread));
  const nowMs = minuteTickMs(useNowMinute());
  if (messages.length === 0) return null;
  return (
    <section aria-label="Scheduled messages" className="flex flex-col px-2.5 py-2">
      <h3 className="py-1 text-xs font-medium text-muted-foreground">Scheduled messages</h3>
      {messages.map((entry) => (
        <ScheduledMessageRow
          key={automationRowKey(entry.environmentId, entry.task.id)}
          entry={entry}
          title={titles.get(scopedThreadKey(entry.thread)) ?? "Untitled thread"}
          nowMs={nowMs}
        />
      ))}
    </section>
  );
}

function ScheduledMessageRow(props: {
  entry: ReturnType<typeof pendingScheduledMessages>[number];
  title: string;
  nowMs: number;
}) {
  const { task, thread, environmentId } = props.entry;
  const actions = useAutomationActions(environmentId);
  const when =
    task.nextRunAt === null
      ? `Not sent${task.lastRunError ? `: ${task.lastRunError}` : ""}`
      : untilLabel(Date.parse(task.nextRunAt), props.nowMs);
  return (
    <div className="flex min-w-0 items-center gap-2 py-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <ThreadTitle thread={thread}>{props.title}</ThreadTitle>
        <Tooltip>
          <TooltipTrigger render={<span className="truncate text-xs text-muted-foreground" />}>
            {when} · {readableMessageText(task.prompt)}
          </TooltipTrigger>
          <TooltipPopup className="max-w-80 whitespace-pre-wrap">
            {readableMessageText(task.message?.text ?? task.prompt)}
          </TooltipPopup>
        </Tooltip>
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Cancel scheduled message"
              disabled={actions.busy || !actions.canOperate}
              onClick={() => void actions.cancelWake(task)}
            />
          }
        >
          <XIcon />
        </TooltipTrigger>
        <TooltipPopup>Cancel</TooltipPopup>
      </Tooltip>
    </div>
  );
}

/** Agents' wakes are not automations, so the tool only counts them and names their threads. */
function PendingWakesNote({ entries }: { entries: ReadonlyArray<AutomationEntry> }) {
  const { count, threads } = pendingWakes(entries);
  const titles = useThreadTitles(threads);
  if (count === 0) return null;
  const names = threads.map((thread) => titles.get(scopedThreadKey(thread)) ?? "Untitled thread");
  const label = `${count} agent ${count === 1 ? "wake" : "wakes"} pending on ${
    threads.length === 1 ? "1 thread" : `${threads.length} threads`
  }`;
  return (
    <Tooltip>
      <TooltipTrigger render={<p className="px-2.5 py-2 text-muted-foreground" />}>
        {label}
      </TooltipTrigger>
      <TooltipPopup>
        <span className="flex flex-col gap-0.5">
          {threads.map((thread, index) => (
            <ThreadTitle key={scopedThreadKey(thread)} thread={thread}>
              {names[index]}
            </ThreadTitle>
          ))}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}
