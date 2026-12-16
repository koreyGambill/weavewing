import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { OrchestrationV2Subagent, ScopedThreadRef, ScheduledTaskId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { BotIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { minuteTickMs } from "@weave/client-runtime/clock";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { compactScheduleLabel } from "../automations/automationsView.logic";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Input } from "../ui/input";
import { AgentElapsed } from "./AgentElapsed";
import { ComposerLocalArea } from "./ComposerLocalArea";
import {
  type ComposerRowAutomation,
  automationNextPhrase,
  automationRelationLabel,
} from "./composerRowChips.logic";
import { type ComposerAgentSessionGroup, composerAgentSessions } from "./composerRowItems";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const AGENT_GROUP_LABEL: Record<ComposerAgentSessionGroup, string> = {
  running: "Running",
  previous: "Previous",
  failed: "Failed",
};

const AGENT_TABS = ["running", "previous", "failed", "related"] as const;

const AGENT_STATUS_LABEL: Record<OrchestrationV2Subagent["status"], string> = {
  idle: "Idle",
  pending: "Starting",
  running: "Working",
  waiting: "Waiting",
  completed: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

/**
 * The thread's delegated agents: working, previous and failed, each opening its own thread. Its
 * parent, forks and side chats sit under Related, apart from the agents' counts, and open in a
 * tile beside the chat.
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
  const [query, setQuery] = useState("");
  const sessions = composerAgentSessions(agents);
  const groups = ["running", "previous", "failed"] as const;
  const current =
    AGENT_TABS.find((entry) => entry === tab) ??
    groups.find((group) => sessions[group].length > 0) ??
    (hasRelated ? "related" : "running");
  const needle = query.trim().toLowerCase();
  const rows =
    current === "related"
      ? []
      : current === "previous" && needle !== ""
        ? sessions.previous.filter(({ name }) => name.toLowerCase().includes(needle))
        : sessions[current];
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
          ...groups.map((group) => ({
            value: group,
            label: (
              <>
                {AGENT_GROUP_LABEL[group]}
                <span className="ms-1 font-semibold tabular-nums">{sessions[group].length}</span>
              </>
            ),
          })),
          { value: "related", label: "Related" },
        ],
      }}
      onOpenInPanel={() =>
        useThreadContextSidebarStore
          .getState()
          .show("work-map", { thread: threadRef, section: "work-map:activity" })
      }
    >
      {current === "previous" && sessions.previous.length > 0 ? (
        <div className="px-2 pb-1.5">
          <Input
            size="sm"
            type="search"
            aria-label="Search previous agents"
            placeholder="Search previous agents"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : null}
      {current === "related" ? (
        <ThreadRelationshipsPanel
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          showLineage
          showSideChats
          showAgents={false}
          empty={
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              No parent, forks or side chats.
            </p>
          }
        />
      ) : rows.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          {needle !== "" && current === "previous"
            ? "No previous agents match."
            : `No ${AGENT_GROUP_LABEL[current].toLowerCase()} agents in this thread.`}
        </p>
      ) : (
        <ul aria-label={`${AGENT_GROUP_LABEL[current]} agents`} className="flex flex-col">
          {rows.map(({ agent, name }) => {
            const detail = (
              <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums">
                {AGENT_STATUS_LABEL[agent.status]}
                {agent.model ? <span>· {agent.model}</span> : null}
                <AgentElapsed
                  agent={{
                    status: agent.status,
                    startedAt: agent.startedAt && DateTime.formatIso(agent.startedAt),
                    completedAt: agent.completedAt && DateTime.formatIso(agent.completedAt),
                  }}
                  compact
                />
              </span>
            );
            const label = <span className="min-w-0 flex-1 break-words">{name}</span>;
            const rowClass = "flex items-start gap-2 rounded-md px-2 py-1.5 text-xs";
            return (
              <li key={agent.id}>
                {agent.childThreadId ? (
                  <ThreadOpenLink
                    thread={scopeThreadRef(threadRef.environmentId, agent.childThreadId)}
                    hint={{ subagent: true, title: name }}
                    className={`${rowClass} hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring`}
                  >
                    {label}
                    {detail}
                  </ThreadOpenLink>
                ) : (
                  <div className={rowClass}>
                    {label}
                    {detail}
                  </div>
                )}
              </li>
            );
          })}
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
export function openThreadAutomations(threadRef: ScopedThreadRef) {
  const sidebar = useThreadContextSidebarStore.getState();
  sidebar.selectAutomation(null);
  sidebar.setAutomationTab("rules");
  sidebar.show("automations", { thread: threadRef });
}

/** The automations that reach the thread: what triggers each and when it fires next. */
export function AutomationsQuickLook({
  id,
  threadRef,
  automations,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly automations: ReadonlyArray<ComposerRowAutomation>;
}) {
  const nowMs = minuteTickMs(useNowMinute());
  return (
    <ComposerLocalArea
      threadRef={threadRef}
      id={id}
      label="Automations"
      regionLabel="Automations on this thread"
      icon={<ZapIcon />}
      onOpenInPanel={() => openThreadAutomations(threadRef)}
    >
      {automations.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          No automations reach this thread. Open the panel to add one.
        </p>
      ) : (
        <ul aria-label="Automations on this thread" className="flex flex-col">
          {automations.map((automation) => {
            const trigger =
              (automation.schedule && compactScheduleLabel(automation.schedule)) ??
              automationRelationLabel({ relation: automation.relation, enabled: true });
            const next = automation.enabled
              ? (automationNextPhrase(automation.next, nowMs) ?? "no run scheduled")
              : "paused";
            return (
              <li key={automation.id}>
                <button
                  type="button"
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => openAutomation(threadRef, automation.id)}
                >
                  <span className="min-w-0 flex-1 break-words">{automation.title}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {trigger} · {next}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </ComposerLocalArea>
  );
}
