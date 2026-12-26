import type { OrchestrationV2Subagent, ScopedThreadRef, VcsStatusResult } from "@weave/contracts";
import { BotIcon, HourglassIcon } from "lucide-react";
import { threadWaitingAttention, waitingCards } from "@weave/client-runtime/waiting-attention";
import { useAtomValue } from "@effect/atom-react";
import { useId, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShell, useThreadRelationshipShells } from "~/state/entities";
import { waitingCardsEnvironmentIdsAtom } from "~/state/threadQuestions";
import { MenuItem, MenuItemDetail } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";
import { useComposerToolsRowItem } from "./ComposerToolsControl";
import {
  type ComposerRowAgentsSummary,
  type ComposerRowItem,
  type ComposerRowMenuRow,
  hasRelatedChats,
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

/**
 * The Agents control: the status of the thread's delegated agents, opening their quick look. A
 * thread with only a parent, forks or side chats shows the icon alone.
 */
function ComposerRowAgents(props: {
  summary: ComposerRowAgentsSummary | null;
  threadRef: ScopedThreadRef;
  agents: ReadonlyArray<OrchestrationV2Subagent> | undefined;
  hasRelated: boolean;
}) {
  const { summary, threadRef } = props;
  const description = summary?.description ?? "Agents: related chats";
  const { open, toggle } = useComposerLocalArea(threadRef);
  const areaId = useId();
  const expanded = open?.kind === "agents";
  return (
    <>
      <Tooltip>
        <TooltipTrigger render={<span className="flex" />}>
          <ComposerControl
            size="xs"
            aria-label={description}
            aria-expanded={expanded}
            aria-controls={expanded ? areaId : undefined}
            onClick={(event) => toggle("agents", event.currentTarget)}
          >
            <BotIcon />
            {summary === null ? null : (
              <>
                <span
                  aria-hidden
                  className={cn("size-1.5 rounded-full", AGENT_DOT_CLASS[summary.tone])}
                />
                <span aria-hidden className="tabular-nums">
                  {summary.count}
                </span>
              </>
            )}
          </ComposerControl>
        </TooltipTrigger>
        <TooltipPopup>{description}</TooltipPopup>
      </Tooltip>
      <ComposerQuickLookPortal threadRef={threadRef} kind="agents">
        {(tab) => (
          <AgentsQuickLook
            id={areaId}
            threadRef={threadRef}
            tab={tab}
            agents={props.agents}
            hasRelated={props.hasRelated}
          />
        )}
      </ComposerQuickLookPortal>
    </>
  );
}

/**
 * Opens or closes Collaboration in the quick look: what this thread waits on the user for, by
 * kind, with its full history a click away in the Collaboration panel. Open flags hold up no
 * agent, so they add a quiet dot rather than to the count.
 */
function CollaborationToggle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { open, toggle } = useComposerLocalArea(threadRef);
  const shell = useQuietThreadShell(threadRef);
  const waitingCardsOn = useAtomValue(waitingCardsEnvironmentIdsAtom).includes(
    threadRef.environmentId,
  );
  // The request this thread has stopped on shows above the composer, not in the quick look.
  const waiting = shell === null ? 0 : waitingCards(threadWaitingAttention(shell, waitingCardsOn));
  const flagged = waitingCardsOn
    ? (shell?.waitingFlags?.filter((flag) => flag.state === "open").length ?? 0)
    : 0;
  const expanded = open?.kind === "collaboration";
  const counts = [
    waiting > 0 ? `${waiting} waiting` : null,
    flagged > 0 ? `${flagged} flagged` : null,
  ].filter((part) => part !== null);
  // The side panel's button is named Collaboration, so this one says what it opens.
  const label = `Collaboration quick look${counts.length > 0 ? ` (${counts.join(", ")})` : ""}`;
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
          {flagged > 0 ? <span aria-hidden className="size-1.5 rounded-full bg-info" /> : null}
        </ComposerControl>
      </TooltipTrigger>
      <TooltipPopup>Questions, answers, tasks and flags</TooltipPopup>
    </Tooltip>
  );
}

/** A ⋯ row that opens or closes a quick look, for a control that left the row. */
function QuickLookMenuRow({
  threadRef,
  kind,
  icon,
  label,
  detail,
  menu,
}: {
  threadRef: ScopedThreadRef;
  menu: ComposerRowMenuRow;
  kind: QuickLookKind;
  icon: ReactNode;
  label: string;
  detail?: ReactNode;
}) {
  const { open, toggle } = useComposerLocalArea(threadRef);
  return (
    <MenuItem onClick={() => toggle(kind, menu.openQuickLook())}>
      {icon}
      {open?.kind === kind ? `Close ${label.toLowerCase()}` : label}
      {detail === undefined ? null : <MenuItemDetail>{detail}</MenuItemDetail>}
    </MenuItem>
  );
}

/**
 * The thread's own row items: Agents, Collaboration, Tools, then the pull request,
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
  const relationshipShells = useThreadRelationshipShells(threadRef);
  if (threadRef === null) return chips;
  const agents = summarizeComposerRowAgents(input.agents);
  const hasRelated = hasRelatedChats(threadRef.threadId, relationshipShells);
  return [
    {
      id: "agents",
      priority: null,
      hidden: agents === null && !hasRelated,
      renderRowItem: () => (
        <ComposerRowAgents
          summary={agents}
          threadRef={threadRef}
          agents={input.agents}
          hasRelated={hasRelated}
        />
      ),
      renderMenuRow: (menu) => (
        <QuickLookMenuRow
          menu={menu}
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
    tools,
    ...chips,
  ];
}
