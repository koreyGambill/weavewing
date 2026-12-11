import type {
  EnvironmentId,
  MessageFollowUp,
  OrchestrationV2Subagent,
  ProviderTurnContextBreakdown,
  ScopedThreadRef,
  ThreadId,
  VcsStatusResult,
} from "@weave/contracts";
import { BookmarkIcon, BotIcon, MessagesSquareIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useThreadFollowUpList } from "../reviews/FollowUps";
import { orderBookmarks } from "../reviews/bookmarks.logic";
import { MenuItem, MenuItemDetail } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";
import { useComposerToolsRowItem } from "./ComposerToolsControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  type ComposerRowAgentsSummary,
  type ComposerRowItem,
  summarizeComposerRowAgents,
} from "./composerRowItems";
import { sideAreaDetailsRowItem } from "../sideAreaDetailsRowItem";
import { bookmarkListSummary, ThreadBookmarkList } from "./ThreadBookmarkList";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { useComposerRowChipItems } from "./threadComposerRowChips";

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
              <span className="@max-md/composer-surface:hidden"> {summary.word}</span>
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
 * The thread's own row items: Agents, Tools, and the pull request and automation chips, then the
 * ⋯-only side chat and bookmarks. Every value comes from data the thread view already holds and
 * the app-level scheduled-task list.
 */
export function useThreadComposerRowItems(input: {
  /** Null for a draft or embedded view, which gets none of these items. */
  readonly threadRef: ScopedThreadRef | null;
  /** The thread whose bookmarks the list shows. */
  readonly bookmarksThreadRef: ScopedThreadRef | null;
  /** The thread or draft the chips describe; null for an embedded view. */
  readonly chipsThreadRef: ScopedThreadRef | null;
  /** The ref the thread works on and its checkout's status, for a PR the shell lacks. */
  readonly branch: string | null;
  readonly gitStatus: Pick<VcsStatusResult, "refName" | "pr" | "sourceControlProvider"> | null;
  readonly agents: ReadonlyArray<OrchestrationV2Subagent> | undefined;
  /** Claude's latest measurement, for the Tools control's per-server costs. */
  readonly contextBreakdown: ProviderTurnContextBreakdown | null;
  readonly onOpenSideChat: (() => void) | undefined;
  readonly onRevealBookmark: (bookmark: MessageFollowUp) => void;
}): ReadonlyArray<ComposerRowItem> {
  const bookmarks = orderBookmarks(useThreadFollowUpList(input.bookmarksThreadRef));
  const tools = useComposerToolsRowItem(input.threadRef, input.contextBreakdown);
  const details = sideAreaDetailsRowItem(input.threadRef);
  const chips = useComposerRowChipItems({
    threadRef: input.chipsThreadRef,
    branch: input.branch,
    gitStatus: input.gitStatus,
  });
  const { threadRef, bookmarksThreadRef, onOpenSideChat, onRevealBookmark } = input;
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
    tools,
    ...chips,
    {
      id: "side-chat",
      priority: null,
      hidden: onOpenSideChat === undefined,
      renderMenuRow: () => (
        <MenuItem onClick={() => onOpenSideChat?.()}>
          <MessagesSquareIcon />
          Open a side chat
        </MenuItem>
      ),
    },
    {
      id: "bookmarks",
      priority: null,
      hidden: bookmarksThreadRef === null || bookmarks.length === 0,
      renderMenuRow: ({ openPopover }) => (
        <MenuItem onClick={() => openPopover()} aria-label={bookmarkListSummary(bookmarks)}>
          <BookmarkIcon />
          Bookmarks
          <MenuItemDetail>{bookmarks.length}</MenuItemDetail>
        </MenuItem>
      ),
      popover: {
        label: "Bookmarks",
        render: (close) =>
          bookmarksThreadRef ? (
            <ThreadBookmarkList
              threadRef={bookmarksThreadRef}
              bookmarks={bookmarks}
              onReveal={(bookmark) => {
                close();
                onRevealBookmark(bookmark);
              }}
            />
          ) : null,
      },
    },
    details,
  ];
}
