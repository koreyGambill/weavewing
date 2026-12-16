import type { OrchestrationV2Subagent, ScopedThreadRef, VcsStatusResult } from "@weave/contracts";
import { BotIcon, FlagIcon, HourglassIcon } from "lucide-react";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import { useAtomValue } from "@effect/atom-react";
import { useId, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { waitingCardsEnvironmentIdsAtom } from "~/state/threadQuestions";
import { useThreadGoals } from "../initiative/GoalsStrip";
import { MenuItem, MenuItemDetail } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";
import { useComposerToolsRowItem } from "./ComposerToolsControl";
import {
  COMPOSER_ROW_PRIORITY,
  type ComposerRowAgentsSummary,
  type ComposerRowItem,
  summarizeComposerRowAgents,
} from "./composerRowItems";
import { useComposerRowChipItems } from "./threadComposerRowChips";
import { type QuickLookKind, useComposerLocalArea } from "./composerLocalAreaState";
import { ComposerQuickLookPortal } from "./ComposerQuickLookPortal";
import { AgentsQuickLook } from "./ComposerQuickLooks";

const AGENT_DOT_CLASS: Record<ComposerRowAgentsSummary["tone"], string> = {
  working: "bg-success",
  failed: "bg-destructive",
  idle: "bg-muted-foreground/50",
};

/** The Agents control: the status of the thread's delegated agents, opening their quick look. */
function ComposerRowAgents(props: {
  summary: ComposerRowAgentsSummary;
  threadRef: ScopedThreadRef;
  agents: ReadonlyArray<OrchestrationV2Subagent> | undefined;
}) {
  const { summary, threadRef } = props;
  const { open, toggle } = useComposerLocalArea(threadRef);
  const areaId = useId();
  const expanded = open?.kind === "agents";
  return (
    <>
      <Tooltip>
        <TooltipTrigger render={<span className="flex" />}>
          <ComposerControl
            size="xs"
            aria-label={summary.description}
            aria-expanded={expanded}
            aria-controls={expanded ? areaId : undefined}
            onClick={(event) => toggle("agents", event.currentTarget)}
          >
            <BotIcon />
            <span
              aria-hidden
              className={cn("size-1.5 rounded-full", AGENT_DOT_CLASS[summary.tone])}
            />
            <span aria-hidden className="tabular-nums">
              {summary.count}
            </span>
          </ComposerControl>
        </TooltipTrigger>
        <TooltipPopup>{summary.description}</TooltipPopup>
      </Tooltip>
      <ComposerQuickLookPortal threadRef={threadRef} kind="agents">
        {(tab) => (
          <AgentsQuickLook id={areaId} threadRef={threadRef} tab={tab} agents={props.agents} />
        )}
      </ComposerQuickLookPortal>
    </>
  );
}

/**
 * Opens or closes Collaboration in the quick look: what this thread waits on the user for, by
 * kind, with its full history a click away in the Collaboration panel.
 */
function CollaborationToggle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { open, toggle } = useComposerLocalArea(threadRef);
  const shell = useQuietThreadShell(threadRef);
  const waitingCardsOn = useAtomValue(waitingCardsEnvironmentIdsAtom).includes(
    threadRef.environmentId,
  );
  const waiting = shell === null ? 0 : threadWaitingAttention(shell, waitingCardsOn).total;
  const expanded = open?.kind === "collaboration";
  const label = `Collaboration${waiting > 0 ? ` (${waiting} waiting)` : ""}`;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex" />}>
        <ComposerControl
          size="xs"
          aria-label={label}
          aria-expanded={expanded}
          onClick={(event) => toggle("collaboration", event.currentTarget)}
        >
          <HourglassIcon />
          {waiting > 0 ? (
            <span aria-hidden className="tabular-nums">
              {waiting}
            </span>
          ) : null}
        </ComposerControl>
      </TooltipTrigger>
      <TooltipPopup>Questions, answers and tasks</TooltipPopup>
    </Tooltip>
  );
}

/** Opens or closes the thread's goals in the quick look. */
function GoalsToggle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { open, toggle } = useComposerLocalArea(threadRef);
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

/** A ⋯ row that opens or closes a quick look, for a control that left the row. */
function QuickLookMenuRow({
  threadRef,
  kind,
  icon,
  label,
  detail,
}: {
  threadRef: ScopedThreadRef;
  kind: QuickLookKind;
  icon: ReactNode;
  label: string;
  detail?: ReactNode;
}) {
  const { open, toggle } = useComposerLocalArea(threadRef);
  return (
    <MenuItem onClick={() => toggle(kind, null)}>
      {icon}
      {open?.kind === kind ? `Close ${label.toLowerCase()}` : label}
      {detail === undefined ? null : <MenuItemDetail>{detail}</MenuItemDetail>}
    </MenuItem>
  );
}

/**
 * The thread's own row items: Agents, Collaboration, Goals, Tools, then the pull request,
 * automation and wake chips. Every value comes from data the thread view already holds and the app-level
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
}): ReadonlyArray<ComposerRowItem> {
  const tools = useComposerToolsRowItem(input.threadRef);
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
          <ComposerRowAgents summary={agents} threadRef={threadRef} agents={input.agents} />
        ) : null,
      renderMenuRow: () => (
        <QuickLookMenuRow
          threadRef={threadRef}
          kind="agents"
          icon={<BotIcon />}
          label="Agents"
          detail={agents?.label}
        />
      ),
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
      renderMenuRow: () => (
        <QuickLookMenuRow threadRef={threadRef} kind="goals" icon={<FlagIcon />} label="Goals" />
      ),
    },
    tools,
    ...chips,
  ];
}
