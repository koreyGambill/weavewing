import type {
  EnvironmentId,
  OrchestrationV2Subagent,
  ProviderTurnContextBreakdown,
  ScopedThreadRef,
  ThreadId,
  VcsStatusResult,
} from "@weave/contracts";
import { BotIcon, FlagIcon, HourglassIcon } from "lucide-react";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { waitingCardsEnvironmentIdsAtom } from "~/state/threadQuestions";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { useThreadGoals } from "../initiative/GoalsStrip";
import { useSelectedThreadRef } from "../threadToolsHost";
import { MenuItem, MenuItemDetail } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";
import { useComposerToolsRowItem } from "./ComposerToolsControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  COMPOSER_ROW_PRIORITY,
  type ComposerRowAgentsSummary,
  type ComposerRowItem,
  summarizeComposerRowAgents,
} from "./composerRowItems";
import { sideAreaDetailsRowItem } from "../sideAreaDetailsRowItem";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { useComposerRowChipItems } from "./threadComposerRowChips";
import { useComposerLocalArea } from "./composerLocalAreaState";

const AGENT_DOT_CLASS: Record<ComposerRowAgentsSummary["tone"], string> = {
  working: "bg-success",
  failed: "bg-destructive",
  idle: "bg-muted-foreground/50",
};

function AgentsList(props: { environmentId: EnvironmentId; threadId: ThreadId }) {
  return (
    <ThreadRelationshipsPanel
      environmentId={props.environmentId}
      threadId={props.threadId}
      showLineage
      showSideChats
      empty={<p className="px-3 py-2 text-xs text-muted-foreground">No related threads yet.</p>}
    />
  );
}

function ComposerRowAgents(props: {
  summary: ComposerRowAgentsSummary;
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const [open, setOpen] = useState(false);
  const { summary } = props;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger render={<span className="flex" />}>
          <PopoverTrigger render={<ComposerControl size="xs" aria-label={summary.description} />}>
            <BotIcon />
            <span
              aria-hidden
              className={cn("size-1.5 rounded-full", AGENT_DOT_CLASS[summary.tone])}
            />
            <span aria-hidden className="tabular-nums">
              {summary.count}
            </span>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipPopup>{summary.description}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        aria-label="Agents"
        width="md"
        padding="none"
        side="top"
        align="end"
        {...composerFloatingLayerProps}
      >
        {/* Mounted only while open, so elapsed times tick only while someone reads them. */}
        {open ? <AgentsList environmentId={props.environmentId} threadId={props.threadId} /> : null}
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Opens or closes Collaboration beside this thread: everything it holds for the user, including
 * what is snoozed, discussed, owed or done, which the buttons above the composer leave out.
 */
function CollaborationToggle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const selected = useSelectedThreadRef();
  const pressed = useToolSidebarStore((state) => {
    const shown = state.locked ?? selected;
    return (
      state.open &&
      state.view === "questions" &&
      shown?.environmentId === threadRef.environmentId &&
      shown.threadId === threadRef.threadId
    );
  });
  const shell = useQuietThreadShell(threadRef);
  const waitingCardsOn = useAtomValue(waitingCardsEnvironmentIdsAtom).includes(
    threadRef.environmentId,
  );
  const waiting = shell === null ? 0 : threadWaitingAttention(shell, waitingCardsOn).total;
  const label = `${pressed ? "Close" : "Open"} Collaboration${waiting > 0 ? ` (${waiting} waiting)` : ""}`;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex" />}>
        <ComposerControl
          size="xs"
          aria-label={label}
          aria-pressed={pressed}
          aria-controls="side-area"
          onClick={() =>
            useToolSidebarStore
              .getState()
              .dispatch({ type: "toggleView", view: "questions", thread: threadRef })
          }
        >
          <HourglassIcon />
          {waiting > 0 ? (
            <span aria-hidden className="tabular-nums">
              {waiting}
            </span>
          ) : null}
        </ComposerControl>
      </TooltipTrigger>
      <TooltipPopup>Questions, answers, tasks and decisions, with their history</TooltipPopup>
    </Tooltip>
  );
}

/** Opens or closes the thread's goals in the area above the composer. */
function GoalsToggle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const goals = useThreadGoals(threadRef);
  const { open, toggle } = useComposerLocalArea(
    threadRef,
    goals?.kind === "lead" ? goals.focusedGoal : undefined,
  );
  return (
    <ComposerControl
      size="xs"
      aria-expanded={open?.kind === "goals"}
      onClick={(event) => toggle("goals", event.currentTarget)}
    >
      <FlagIcon />
      <span className="@max-[44rem]/composer-surface:sr-only">Goals</span>
    </ComposerControl>
  );
}

function GoalsMenuRow({ threadRef }: { threadRef: ScopedThreadRef }) {
  const goals = useThreadGoals(threadRef);
  const { open, toggle } = useComposerLocalArea(
    threadRef,
    goals?.kind === "lead" ? goals.focusedGoal : undefined,
  );
  return (
    <MenuItem onClick={() => toggle("goals", null)}>
      <FlagIcon />
      {open?.kind === "goals" ? "Close goals" : "Goals"}
    </MenuItem>
  );
}

/**
 * The thread's own row items: Agents, Collaboration, Goals, Tools, the pull request and automation chips, then the
 * Context toggle. Every value comes from data the thread view already holds and the app-level
 * scheduled-task list.
 */
export function useThreadComposerRowItems(input: {
  /** Null for a draft or embedded view, which gets none of these items. */
  readonly threadRef: ScopedThreadRef | null;
  /** The thread or draft the chips describe; null for an embedded view. */
  readonly chipsThreadRef: ScopedThreadRef | null;
  /** The ref the thread works on and its checkout's status, for a PR the shell lacks. */
  readonly branch: string | null;
  readonly gitStatus: Pick<VcsStatusResult, "refName" | "pr" | "sourceControlProvider"> | null;
  readonly agents: ReadonlyArray<OrchestrationV2Subagent> | undefined;
  /** Claude's latest measurement, for the Tools control's per-server costs. */
  readonly contextBreakdown: ProviderTurnContextBreakdown | null;
}): ReadonlyArray<ComposerRowItem> {
  const tools = useComposerToolsRowItem(input.threadRef, input.contextBreakdown);
  const details = sideAreaDetailsRowItem(input.threadRef);
  const chips = useComposerRowChipItems({
    threadRef: input.chipsThreadRef,
    branch: input.branch,
    gitStatus: input.gitStatus,
  });
  const { threadRef } = input;
  const hasGoals = useThreadGoals(threadRef) !== null;
  if (threadRef === null) return chips;
  const agents = summarizeComposerRowAgents(input.agents);
  return [
    {
      id: "agents",
      priority: null,
      hidden: agents === null,
      renderRowItem: () =>
        agents ? (
          <ComposerRowAgents
            summary={agents}
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
          />
        ) : null,
      renderMenuRow: ({ openPopover }) => (
        <MenuItem onClick={() => openPopover()}>
          <BotIcon />
          Agents
          <MenuItemDetail>{agents?.label}</MenuItemDetail>
        </MenuItem>
      ),
      popover: {
        label: "Agents",
        render: () => (
          <AgentsList environmentId={threadRef.environmentId} threadId={threadRef.threadId} />
        ),
      },
    },
    {
      id: "collaboration",
      priority: null,
      renderRowItem: () => <CollaborationToggle threadRef={threadRef} />,
    },
    {
      id: "goals",
      priority: COMPOSER_ROW_PRIORITY.goals,
      hidden: !hasGoals,
      renderRowItem: () => <GoalsToggle threadRef={threadRef} />,
      renderMenuRow: () => <GoalsMenuRow threadRef={threadRef} />,
    },
    tools,
    ...chips,
    details,
  ];
}
