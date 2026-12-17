import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type ScheduledTaskId,
  type ScopedThreadRef,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import {
  BotIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleEllipsisIcon,
  CircleIcon,
  CirclePauseIcon,
  CircleStopIcon,
  CircleXIcon,
  type LucideIcon,
  ZapIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { create } from "zustand";

import { minuteTickMs } from "@weave/client-runtime/clock";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { scheduledTaskSummariesByEnvironmentAtom } from "../../state/scheduledTasks";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { lastRunLabel } from "../automations/automationsTool.logic";
import { compactScheduleLabel } from "../automations/automationsView.logic";
import { useAutomationActions, useThreadContext } from "../automations/useAutomations";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { NESTED_TAB_COUNT_CLASS } from "../../views/viewTabs";
import { SideToolSearch } from "../SideToolFrame";
import { CheckedLabel, ToolFilterMenuTrigger } from "../ToolFilterMenuTrigger";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem } from "../ui/menu";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentElapsed } from "./AgentElapsed";
import { ComposerLocalArea } from "./ComposerLocalArea";
import { useComposerLocalArea, useComposerQuickLookState } from "./composerLocalAreaState";
import {
  type BrowsableThreadAutomation,
  type ComposerRowAutomation,
  automationNextPhrase,
  automationRelationLabel,
  countActiveAutomations,
  resolveBrowsableThreadAutomations,
} from "./composerRowChips.logic";
import {
  type ComposerAgentHistoryFilter,
  type ComposerAgentSession,
  composerAgentSessions,
  filterComposerAgentHistory,
} from "./composerRowItems";
import { NativeSubagentRow, ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const AGENT_TABS = ["running", "history", "related"] as const;
type AgentTab = (typeof AGENT_TABS)[number];

/**
 * Each status has its own shape as well as its tone, and its name beside it, so the list reads
 * without color. The meaning explains it on hover when the agent reports nothing newer.
 */
const AGENT_STATUS: Record<
  OrchestrationV2Subagent["status"],
  {
    readonly label: string;
    readonly meaning: string;
    readonly Icon: LucideIcon;
    readonly tone: string;
  }
> = {
  pending: {
    label: "Starting",
    meaning: "Its session is starting.",
    Icon: CircleDashedIcon,
    tone: "text-info",
  },
  running: { label: "Working", meaning: "Running now.", Icon: CircleDotIcon, tone: "text-info" },
  waiting: {
    label: "Waiting",
    meaning: "Waiting on an answer or on work it started.",
    Icon: CircleEllipsisIcon,
    tone: "text-warning",
  },
  idle: {
    label: "Idle",
    meaning: "Its thread is open with nothing running.",
    Icon: CircleIcon,
    tone: "text-muted-foreground",
  },
  completed: {
    label: "Completed",
    meaning: "Finished and reported its result.",
    Icon: CircleCheckIcon,
    tone: "text-success",
  },
  failed: {
    label: "Failed",
    meaning: "Ended with an error.",
    Icon: CircleXIcon,
    tone: "text-destructive",
  },
  cancelled: {
    label: "Stopped",
    meaning: "Stopped before it finished.",
    Icon: CircleStopIcon,
    tone: "text-muted-foreground",
  },
  interrupted: {
    label: "Interrupted",
    meaning: "Cut off before it finished, such as by a restart.",
    Icon: CircleStopIcon,
    tone: "text-muted-foreground",
  },
};

const HISTORY_FILTERS: ReadonlyArray<{
  readonly value: ComposerAgentHistoryFilter;
  readonly label: string;
}> = [
  { value: "all", label: "All" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "stopped", label: "Stopped" },
];

interface AgentHistoryFilterState {
  readonly outcome: ComposerAgentHistoryFilter;
  readonly query: string;
}

const NO_HISTORY_FILTER: AgentHistoryFilterState = { outcome: "all", query: "" };

/** History's outcome and search per thread, kept for the session so reopening Agents finds them. */
const useAgentHistoryFilterStore = create<{
  readonly byThread: Readonly<Record<string, AgentHistoryFilterState>>;
}>(() => ({ byThread: {} }));

function setAgentHistoryFilter(threadKey: string, change: Partial<AgentHistoryFilterState>) {
  useAgentHistoryFilterStore.setState((state) => ({
    byThread: {
      ...state.byThread,
      [threadKey]: { ...(state.byThread[threadKey] ?? NO_HISTORY_FILTER), ...change },
    },
  }));
}

function StatusIcon({ Icon, tone }: { readonly Icon: LucideIcon; readonly tone: string }) {
  return <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", tone)} />;
}

/**
 * What an agent's status means right now: its own progress while it works, its error once it
 * fails, or else what the status itself means, and where it runs when that is another machine.
 */
function AgentStatusTooltip({
  agent,
  reachable,
}: {
  readonly agent: OrchestrationV2Subagent;
  readonly reachable: boolean;
}) {
  const status = AGENT_STATUS[agent.status];
  const reported = isOrchestrationV2WorkActive(agent.status)
    ? agent.progress
    : agent.status === "failed"
      ? agent.result
      : null;
  const machine = agent.remoteChild?.label;
  return (
    <span className="flex max-w-72 flex-col gap-0.5">
      <span className={cn("flex items-center gap-1 font-medium", status.tone)}>
        <status.Icon aria-hidden className="size-3 shrink-0" />
        {status.label}
      </span>
      <span className="line-clamp-4 whitespace-pre-wrap wrap-anywhere">
        {reported?.trim() || status.meaning}
      </span>
      {machine === undefined ? null : (
        <span className="text-muted-foreground">
          {reachable
            ? `Runs on ${machine}`
            : `Runs on ${machine}. Connect to it to open the thread there.`}
        </span>
      )}
    </span>
  );
}

const AGENT_ROW_CLASS = "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-xs";

/**
 * An agent opens its own thread beside the chat, here or on the machine it runs on. One with no
 * thread, or on a machine this client cannot reach, stays in place.
 */
function AgentRow({
  threadRef,
  session: { agent, name },
}: {
  readonly threadRef: ScopedThreadRef;
  readonly session: ComposerAgentSession<OrchestrationV2Subagent>;
}) {
  const { remoteChild } = agent;
  const remoteEnvironment = useEnvironment(remoteChild?.environmentId ?? null);
  const reachable = remoteChild === undefined || remoteEnvironment !== null;
  const status = AGENT_STATUS[agent.status];
  const content = (
    <>
      <StatusIcon Icon={status.Icon} tone={status.tone} />
      <span className="flex min-w-0 flex-1 flex-wrap items-start gap-x-2 gap-y-0.5 text-left whitespace-normal">
        <span className="max-w-full min-w-0 flex-[1_0_12rem] wrap-anywhere">{name}</span>
        <span className="flex max-w-full flex-wrap items-center gap-x-1 text-muted-foreground tabular-nums">
          <span className={cn(agent.status === "failed" && "text-destructive")}>
            {status.label}
          </span>
          {remoteChild ? <span className="max-w-28 truncate">· on {remoteChild.label}</span> : null}
          {agent.model ? <span className="max-w-40 truncate">· {agent.model}</span> : null}
          <AgentElapsed
            agent={{
              status: agent.status,
              startedAt: agent.startedAt && DateTime.formatIso(agent.startedAt),
              completedAt: agent.completedAt && DateTime.formatIso(agent.completedAt),
            }}
            compact
          />
        </span>
      </span>
    </>
  );
  const tooltip = <AgentStatusTooltip agent={agent} reachable={reachable} />;
  const thread = remoteChild
    ? scopeThreadRef(remoteChild.environmentId, remoteChild.threadId)
    : agent.childThreadId && scopeThreadRef(threadRef.environmentId, agent.childThreadId);
  if (!thread) {
    return (
      <NativeSubagentRow agent={agent} tooltip={tooltip}>
        {content}
      </NativeSubagentRow>
    );
  }
  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            reachable ? (
              <ThreadOpenLink
                thread={thread}
                hint={{ subagent: true, title: name }}
                className={cn(
                  AGENT_ROW_CLASS,
                  "hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                )}
              />
            ) : (
              <button
                type="button"
                aria-disabled
                className={cn(
                  AGENT_ROW_CLASS,
                  "cursor-not-allowed focus-visible:outline-2 focus-visible:outline-ring",
                )}
              />
            )
          }
        >
          {content}
        </TooltipTrigger>
        <TooltipPopup side="left">{tooltip}</TooltipPopup>
      </Tooltip>
    </li>
  );
}

function QuickLookEmpty({ children }: { readonly children: ReactNode }) {
  return <p className="px-2 py-1.5 text-xs text-muted-foreground">{children}</p>;
}

function TabLabel({ label, count }: { readonly label: string; readonly count?: number }) {
  return (
    <>
      {label}
      {count === undefined ? null : <span className={NESTED_TAB_COUNT_CLASS}>{count}</span>}
    </>
  );
}

/**
 * The thread's delegated agents: Running, then History with every ended one, searchable and
 * filtered by outcome, each opening its own thread. Its parent, forks and side chats sit under
 * Related, apart from the agents' counts, and open in a tile beside the chat.
 */
export function AgentsQuickLook({
  id,
  threadRef,
  tab,
  agents,
  hasRelated,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly tab: string | null;
  readonly agents: ReadonlyArray<OrchestrationV2Subagent> | undefined;
  /** The thread has a parent, a fork or a side chat. */
  readonly hasRelated: boolean;
}) {
  const threadKey = scopedThreadKey(threadRef);
  const filter = useAgentHistoryFilterStore(
    (state) => state.byThread[threadKey] ?? NO_HISTORY_FILTER,
  );
  const sessions = composerAgentSessions(agents);
  const current: AgentTab =
    AGENT_TABS.find((entry) => entry === tab) ??
    (sessions.running.length > 0
      ? "running"
      : sessions.history.length > 0
        ? "history"
        : hasRelated
          ? "related"
          : "running");
  const history = filterComposerAgentHistory(sessions.history, filter);
  const filtered = filter.outcome !== "all" || filter.query.trim() !== "";
  const outcomeLabel = HISTORY_FILTERS.find((entry) => entry.value === filter.outcome)?.label;
  const historyControls =
    current === "history" && sessions.history.length > 0 ? (
      <>
        <SideToolSearch
          label="Search agent history"
          value={filter.query}
          onChange={(query) => setAgentHistoryFilter(threadKey, { query })}
        />
        <Menu>
          <ToolFilterMenuTrigger
            label={`Outcome: ${outcomeLabel}`}
            active={filter.outcome !== "all"}
          />
          <MenuPopup align="end">
            <MenuRadioGroup
              value={filter.outcome}
              onValueChange={(next) => {
                const outcome = HISTORY_FILTERS.find((entry) => entry.value === next);
                if (outcome) setAgentHistoryFilter(threadKey, { outcome: outcome.value });
              }}
            >
              {HISTORY_FILTERS.map((entry) => (
                <MenuRadioItem key={entry.value} value={entry.value} closeOnClick>
                  <CheckedLabel>{entry.label}</CheckedLabel>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      </>
    ) : null;
  return (
    <ComposerLocalArea
      threadRef={threadRef}
      id={id}
      label="Agents"
      regionLabel="Agents in this thread"
      icon={<BotIcon />}
      tabs={{
        label: "Agent sessions",
        value: current,
        items: [
          {
            value: "running",
            label: <TabLabel label="Running" count={sessions.running.length} />,
          },
          {
            value: "history",
            label: <TabLabel label="History" count={sessions.history.length} />,
          },
          { value: "related", label: <TabLabel label="Related" /> },
        ],
        trailing: historyControls,
      }}
      onOpenInPanel={() =>
        useThreadContextSidebarStore
          .getState()
          .show("work-map", { thread: threadRef, section: "work-map:activity" })
      }
    >
      {current === "related" ? (
        <ThreadRelationshipsPanel
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          showLineage
          showSideChats
          showAgents={false}
          labelRows
          empty={<QuickLookEmpty>No parent, forks or side chats.</QuickLookEmpty>}
        />
      ) : current === "running" ? (
        sessions.running.length === 0 ? (
          <QuickLookEmpty>No agents are working in this thread.</QuickLookEmpty>
        ) : (
          <ul aria-label="Running agents" className="flex flex-col">
            {sessions.running.map((session) => (
              <AgentRow key={session.agent.id} threadRef={threadRef} session={session} />
            ))}
          </ul>
        )
      ) : sessions.history.length === 0 ? (
        <QuickLookEmpty>No agents have finished in this thread.</QuickLookEmpty>
      ) : history.length === 0 ? (
        <QuickLookEmpty>
          {filtered ? "No agents match this filter." : "No agents have finished."}
        </QuickLookEmpty>
      ) : (
        <ul aria-label="Agent history" className="flex flex-col">
          {history.map((session) => (
            <AgentRow key={session.agent.id} threadRef={threadRef} session={session} />
          ))}
        </ul>
      )}
    </ComposerLocalArea>
  );
}

function openAutomation(threadRef: ScopedThreadRef, taskId: ScheduledTaskId) {
  const sidebar = useThreadContextSidebarStore.getState();
  sidebar.selectAutomation({ environmentId: threadRef.environmentId, taskId });
  sidebar.show("automations");
}

/** Opens Automations listing only the rules that reach this thread. */
function openThreadAutomations(threadRef: ScopedThreadRef) {
  const sidebar = useThreadContextSidebarStore.getState();
  sidebar.selectAutomation(null);
  sidebar.setAutomationTab("rules");
  sidebar.show("automations", { thread: threadRef });
}

const LAST_RESULT_TONE = {
  failed: "text-destructive",
  skipped: "",
  running: "text-info",
  plain: "",
} as const;

/**
 * The automations on the thread, each with its trigger, latest result and next firing, and a
 * Browse tab of the event rules matching it, which switch on or off for this thread alone.
 */
export function AutomationsQuickLook({
  id,
  threadRef,
  automations,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly automations: ReadonlyArray<ComposerRowAutomation>;
}) {
  const { environmentId } = threadRef;
  const nowMs = minuteTickMs(useNowMinute());
  const tab = useComposerQuickLookState(threadRef)?.tab;
  const { select } = useComposerLocalArea(threadRef);
  const summaries = useAtomValue(
    scheduledTaskSummariesByEnvironmentAtom,
    (byEnvironment) => byEnvironment.get(environmentId) ?? null,
  );
  const thread = useThreadContext(threadRef);
  // The full records hold each rule's latest run; the subscription lives only while this is open.
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const live = useEnvironmentQuery(
    canRead ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const actions = useAutomationActions(environmentId);
  const browsable = resolveBrowsableThreadAutomations({
    tasks: summaries,
    thread,
    startedByTaskId: automations.find((item) => item.relation === "started")?.id,
  });
  const current = tab === "browse" ? "browse" : "thread";
  const open = (taskId: ScheduledTaskId) => {
    openAutomation(threadRef, taskId);
    select(null);
  };
  const rowClass =
    "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <ComposerLocalArea
      threadRef={threadRef}
      id={id}
      label="Automations"
      regionLabel="Automations on this thread"
      icon={<ZapIcon />}
      tabs={{
        label: "Automations",
        value: current,
        items: [
          {
            value: "thread",
            label: <TabLabel label="On this thread" count={countActiveAutomations(automations)} />,
          },
          { value: "browse", label: <TabLabel label="Browse" count={browsable.length} /> },
        ],
      }}
      onOpenInPanel={() => openThreadAutomations(threadRef)}
    >
      {current === "thread" ? (
        automations.length === 0 ? (
          <QuickLookEmpty>
            No automations run on this thread.
            {browsable.length > 0 ? " Browse lists rules you can turn on here." : null}
          </QuickLookEmpty>
        ) : (
          <ul aria-label="Automations on this thread" className="flex flex-col">
            {automations.map((automation) => {
              const trigger = automation.schedule && compactScheduleLabel(automation.schedule);
              const next = automation.enabled ? automationNextPhrase(automation.next, nowMs) : null;
              const task = live.data?.tasks.find((entry) => entry.id === automation.id);
              const last = task ? lastRunLabel(task, nowMs) : null;
              return (
                <li key={automation.id}>
                  <button type="button" className={rowClass} onClick={() => open(automation.id)}>
                    {automation.enabled ? (
                      <StatusIcon Icon={CircleCheckIcon} tone="text-success" />
                    ) : (
                      <StatusIcon Icon={CirclePauseIcon} tone="text-muted-foreground" />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="break-words font-medium">{automation.title}</span>
                      <span className="break-words text-muted-foreground">
                        {[automationRelationLabel(automation), trigger].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5 text-muted-foreground tabular-nums">
                      {last ? (
                        <span className={LAST_RESULT_TONE[last.tone]}>
                          {last.text === "Never" ? "Not run yet" : `Last: ${last.text}`}
                        </span>
                      ) : null}
                      {next ? <span>Next: {next}</span> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <>
          <p className="px-2 pb-1.5 text-xs text-muted-foreground">
            Event rules that match this thread. Turning one on or off here changes this thread only.
            Rules that started or send to this thread change in Automations.
            {actions.canOperate
              ? null
              : " This connection can view automations but not change them."}
          </p>
          {browsable.length === 0 ? (
            <QuickLookEmpty>No event rules match this thread.</QuickLookEmpty>
          ) : (
            <ul aria-label="Event rules for this thread" className="flex flex-col">
              {browsable.map((rule) => (
                <BrowseRuleRow
                  key={rule.id}
                  rule={rule}
                  rowClass={rowClass}
                  disabled={!actions.canOperate || actions.busy}
                  onOpen={() => open(rule.id)}
                  onToggle={(enabled) =>
                    void actions.setThreadEnabled({ id: rule.id }, threadRef.threadId, enabled)
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
    </ComposerLocalArea>
  );
}

const BROWSE_STATE = {
  on: { label: "On here", Icon: CircleCheckIcon, tone: "text-success" },
  "off-here": { label: "Off here", Icon: CircleStopIcon, tone: "text-muted-foreground" },
  paused: { label: "Paused everywhere", Icon: CirclePauseIcon, tone: "text-muted-foreground" },
} as const;

function BrowseRuleRow({
  rule,
  rowClass,
  disabled,
  onOpen,
  onToggle,
}: {
  readonly rule: BrowsableThreadAutomation;
  readonly rowClass: string;
  readonly disabled: boolean;
  readonly onOpen: () => void;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const state = BROWSE_STATE[rule.state];
  const paused = rule.state === "paused";
  const toggle = (
    <Switch
      size="sm"
      checked={rule.state === "on"}
      disabled={paused || disabled}
      aria-label={`${rule.state === "on" ? "Turn off" : "Turn on"} ${rule.title} for this thread`}
      onCheckedChange={onToggle}
    />
  );
  return (
    <li className="flex items-center gap-1">
      <button type="button" className={rowClass} onClick={onOpen}>
        <StatusIcon Icon={state.Icon} tone={state.tone} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="break-words font-medium">{rule.title}</span>
          <span className="break-words text-muted-foreground">
            {compactScheduleLabel(rule.schedule) ?? "On event"} · {state.label}
          </span>
        </span>
      </button>
      {paused ? (
        <Tooltip>
          {/* A disabled switch takes no pointer events, so the wrapper carries the hint. */}
          <TooltipTrigger render={<span className="flex shrink-0 px-1" />}>{toggle}</TooltipTrigger>
          <TooltipPopup>Paused everywhere. Resume it in Automations to run it here.</TooltipPopup>
        </Tooltip>
      ) : (
        <span className="flex shrink-0 px-1">{toggle}</span>
      )}
    </li>
  );
}
