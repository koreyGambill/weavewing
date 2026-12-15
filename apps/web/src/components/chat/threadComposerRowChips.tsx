import type {
  EnvironmentId,
  ScheduledTaskId,
  ScopedThreadRef,
  VcsStatusResult,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { parseScopedThreadKey, scopedThreadKey } from "@weave/client-runtime/environment";
import { Atom } from "effect/reactivity";
import { HourglassIcon, ZapIcon } from "lucide-react";
import { type MouseEvent, type Ref, useImperativeHandle, useRef, useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell } from "~/state/entities";
import { scheduledTaskSummariesByEnvironmentAtom } from "~/state/scheduledTasks";
import { environmentThreadShells } from "~/state/threads";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import {
  resolveThreadPullRequestBadgePresentation,
  ThreadPullRequestBadgeControl,
  useThreadDisplayedPullRequest,
} from "../ThreadStatusIndicators";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";
import { useComposerRowItemPlacement } from "./ComposerRow";
import { composerFloatingLayerProps } from "./composerEventScope";
import { COMPOSER_ROW_PRIORITY, type ComposerRowItem } from "./composerRowItems";
import { composerRowPickerBranchAtom } from "./composerRowPickerBranch";
import { useAutomationActions, useThreadContext } from "../automations/useAutomations";
import {
  resolveThreadWakes,
  summarizeThreadWakes,
  type ThreadWake,
  wakeWaitsOnDetail,
} from "@weave/client-runtime/thread-wakes";
import {
  automationNextPhrase,
  automationRelationLabel,
  type ComposerRowAutomation,
  countActiveAutomations,
  resolveComposerRowBranchPullRequest,
  resolveComposerRowPullRequestText,
  resolveThreadAutomations,
  summarizeComposerRowAutomations,
} from "./composerRowChips.logic";

const NO_AUTOMATIONS: ReadonlyArray<ComposerRowAutomation> = [];
const NO_WAKES: ReadonlyArray<ThreadWake> = [];
const NO_PICKER_BRANCH_ATOM = Atom.make<string | null | undefined>(undefined);

/**
 * The automations that reach a thread, from the app-level scheduled-task summaries, so a thread
 * view opens no subscription of its own.
 */
function useThreadAutomations(
  threadRef: ScopedThreadRef | null,
  startedByTaskId: ScheduledTaskId | null | undefined,
): ReadonlyArray<ComposerRowAutomation> {
  const tasks = useAtomValue(scheduledTaskSummariesByEnvironmentAtom, (byEnvironment) =>
    threadRef === null ? null : (byEnvironment.get(threadRef.environmentId) ?? null),
  );
  const thread = useThreadContext(threadRef);
  if (threadRef === null) return NO_AUTOMATIONS;
  return resolveThreadAutomations({ threadId: threadRef.threadId, startedByTaskId, tasks, thread });
}

/** A thread's wakes, naming each thread a wake waits on by the title this client holds for it. */
const threadWakesAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => {
    const ref = parseScopedThreadKey(threadKey);
    if (ref === null) return NO_WAKES;
    const tasks = get(scheduledTaskSummariesByEnvironmentAtom).get(ref.environmentId) ?? null;
    const wakes = resolveThreadWakes(
      ref.threadId,
      // Scheduled messages have their own row above the composer.
      tasks?.filter((task) => task.message === undefined) ?? null,
      (threadId) =>
        get(
          environmentThreadShells.quietThreadShellAtom({
            environmentId: ref.environmentId,
            threadId,
          }),
        )?.title ?? null,
    );
    // The same empty list each time, so other threads' automation changes do not re-render.
    return wakes.length === 0 ? NO_WAKES : wakes;
  }),
);
const NO_WAKES_ATOM = Atom.make(NO_WAKES);

function useThreadWakes(threadRef: ScopedThreadRef | null): ReadonlyArray<ThreadWake> {
  return useAtomValue(
    threadRef === null ? NO_WAKES_ATOM : threadWakesAtom(scopedThreadKey(threadRef)),
  );
}

function openAutomation(environmentId: EnvironmentId, taskId: ScheduledTaskId) {
  const sidebar = useThreadContextSidebarStore.getState();
  sidebar.selectAutomation({ environmentId, taskId });
  sidebar.show("automations");
}

/** Opens Automations listing only the rules that reach this thread. */
function openThreadAutomations(threadRef: ScopedThreadRef) {
  const sidebar = useThreadContextSidebarStore.getState();
  sidebar.selectAutomation(null);
  sidebar.setAutomationTab("rules");
  sidebar.show("automations", { thread: threadRef });
}

interface AutomationListHandle {
  readonly open: () => void;
}

/** Automations: how many automations reaching the thread are active, and a list of them. */
function ComposerRowAutomationChip({
  ref,
  ...props
}: {
  ref: Ref<AutomationListHandle>;
  threadRef: ScopedThreadRef;
  automations: ReadonlyArray<ComposerRowAutomation>;
}) {
  const rowPlacement = useComposerRowItemPlacement();
  const [open, setOpen] = useState(false);
  const nowMs = minuteTickMs(useNowMinute());
  useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), []);
  const summary = summarizeComposerRowAutomations(props.automations, nowMs);
  const active = countActiveAutomations(props.automations);
  const description = summary?.description ?? "Automations: none on this thread";
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger render={<span className="flex min-w-0" />}>
          <MenuTrigger render={<ComposerControl size="xs" aria-label={description} />}>
            <ZapIcon aria-hidden />
            <span className="font-medium text-foreground @max-[44rem]/composer-surface:sr-only">
              Automations
            </span>
            {active > 0 ? (
              <span aria-hidden className="tabular-nums">
                {active}
              </span>
            ) : null}
          </MenuTrigger>
        </TooltipTrigger>
        <TooltipPopup>{description}</TooltipPopup>
      </Tooltip>
      <MenuPopup
        side="top"
        align="end"
        className="w-[min(28rem,calc(100vw-2rem))]"
        {...composerFloatingLayerProps}
        {...(rowPlacement?.inMenu
          ? { anchor: rowPlacement.anchor, finalFocus: rowPlacement.finalFocus }
          : {})}
      >
        {props.automations.length > 0 ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>Automations on this thread</MenuGroupLabel>
              {props.automations.map((automation) => (
                <MenuItem
                  key={automation.id}
                  onClick={() => openAutomation(props.threadRef.environmentId, automation.id)}
                >
                  <ZapIcon />
                  <span className="min-w-0 flex-1 truncate">{automation.title}</span>
                  <MenuItemDetail>
                    {automation.enabled
                      ? (automationNextPhrase(automation.next, nowMs) ??
                        automationRelationLabel(automation))
                      : "paused"}
                  </MenuItemDetail>
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
          </>
        ) : null}
        <MenuItem onClick={() => openThreadAutomations(props.threadRef)}>Open Automations</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** The wakes chip: how many wakes agents set on this thread, and what the soonest waits on. */
export function ComposerRowWakeChip({
  ref,
  ...props
}: {
  ref: Ref<AutomationListHandle>;
  threadRef: ScopedThreadRef;
  wakes: ReadonlyArray<ThreadWake>;
}) {
  const rowPlacement = useComposerRowItemPlacement();
  const [open, setOpen] = useState(false);
  const nowMs = minuteTickMs(useNowMinute());
  const { timestampFormat } = useEnvironmentSettings(props.threadRef.environmentId);
  const actions = useAutomationActions(props.threadRef.environmentId);
  useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), []);
  const summary = summarizeThreadWakes(props.wakes, nowMs);
  if (summary === null) return null;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger render={<span className="flex min-w-0" />}>
          <MenuTrigger render={<ComposerControl size="xs" aria-label={summary.description} />}>
            <HourglassIcon aria-hidden />
            <span className="tabular-nums">{summary.count}</span>
            <span className="max-w-48 truncate text-muted-foreground">· {summary.next}</span>
          </MenuTrigger>
        </TooltipTrigger>
        <TooltipPopup>{summary.description}</TooltipPopup>
      </Tooltip>
      <MenuPopup
        side="top"
        align="end"
        className="w-[min(28rem,calc(100vw-2rem))]"
        {...composerFloatingLayerProps}
        {...(rowPlacement?.inMenu
          ? { anchor: rowPlacement.anchor, finalFocus: rowPlacement.finalFocus }
          : {})}
      >
        <MenuGroup>
          <MenuGroupLabel>Wakes on this thread</MenuGroupLabel>
          {props.wakes.map((wake) => (
            <MenuSub key={wake.id}>
              <MenuSubTrigger>
                <HourglassIcon />
                <span className="min-w-0 flex-1 truncate">{wake.title}</span>
                <MenuItemDetail truncate>{wakeWaitsOnDetail(wake, nowMs)}</MenuItemDetail>
              </MenuSubTrigger>
              <MenuSubPopup className="w-[min(24rem,calc(100vw-2rem))]">
                <div className="flex flex-col gap-0.5 px-2 py-1.5 text-sm">
                  <span className="break-words">{wake.title}</span>
                  <span className="break-words text-muted-foreground text-xs">
                    {wake.failed ??
                      (wake.at === null
                        ? wake.event
                        : `Wakes ${formatUpcomingTimestamp(wake.at, timestampFormat, nowMs)}`)}
                  </span>
                </div>
                <MenuSeparator />
                <MenuItem
                  variant="destructive"
                  disabled={!actions.canOperate || actions.busy}
                  onClick={() => void actions.cancelWake(wake)}
                >
                  {wake.failed === null ? "Cancel wake" : "Dismiss"}
                </MenuItem>
              </MenuSubPopup>
            </MenuSub>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

/**
 * The pull request, automation and wake chips. Values come from the thread shell, the VCS status the
 * thread view already holds, and the app-level scheduled-task list.
 */
export function useComposerRowChipItems(input: {
  /** Null for an embedded view, which gets neither chip. A draft's ref finds no shell. */
  readonly threadRef: ScopedThreadRef | null;
  /** The ref the thread works on, matched against `gitStatus` for a PR the shell lacks. */
  readonly branch: string | null;
  readonly gitStatus: Pick<VcsStatusResult, "refName" | "pr" | "sourceControlProvider"> | null;
}): ReadonlyArray<ComposerRowItem> {
  const { threadRef, branch, gitStatus } = input;
  const shell = useQuietThreadShell(threadRef);
  const pickerBranch = useAtomValue(
    threadRef === null
      ? NO_PICKER_BRANCH_ATOM
      : composerRowPickerBranchAtom(scopedThreadKey(threadRef)),
  );
  const branchPr = resolveComposerRowBranchPullRequest({
    threadBranch: branch,
    pickerBranch,
    gitStatus,
  });
  const displayed = useThreadDisplayedPullRequest(
    threadRef?.environmentId ?? null,
    shell,
    branchPr,
    gitStatus?.sourceControlProvider,
  );
  const openPrLink = useOpenPrLink(threadRef ?? undefined);
  const automations = useThreadAutomations(threadRef, shell?.automationTaskId);
  const automationListRef = useRef<AutomationListHandle>(null);
  const wakes = useThreadWakes(threadRef);
  const wakeListRef = useRef<AutomationListHandle>(null);
  const nowMs = minuteTickMs(useNowMinute());
  if (threadRef === null) return [];

  const { badge, number, url, status } = displayed;
  const presentation = resolveThreadPullRequestBadgePresentation({ badge, number, url, status });
  const prText = resolveComposerRowPullRequestText({ badge, number });
  const opensList = badge !== null && (badge.kind === "stack" || badge.others > 0);
  const openList = () => useRightPanelStore.getState().open(threadRef, "pull-requests");
  const openPullRequest = (event: MouseEvent<HTMLElement>, targetUrl = url) => {
    if (targetUrl) openPrLink(event, targetUrl);
  };
  const automationSummary = summarizeComposerRowAutomations(automations, nowMs);
  const activeAutomations = countActiveAutomations(automations);
  const wakeSummary = summarizeThreadWakes(wakes, nowMs);

  return [
    {
      id: "pull-request",
      priority: COMPOSER_ROW_PRIORITY.pullRequest,
      hidden: presentation === null || prText === null,
      renderRowItem: () =>
        presentation && prText ? (
          <ThreadPullRequestBadgeControl
            render={<ComposerControl size="xs" />}
            badge={badge}
            pullRequests={shell?.pullRequests ?? []}
            number={number}
            url={url}
            status={status}
            presentation={{ ...presentation, text: prText.value }}
            onOpenList={openList}
            onOpenPullRequest={openPullRequest}
          />
        ) : null,
      renderMenuRow: ({ openPopover }) =>
        presentation && prText ? (
          <MenuItem
            aria-label={presentation.label}
            onClick={(event) =>
              openPopover(() => (opensList ? openList() : openPullRequest(event)))
            }
          >
            <presentation.Icon className={presentation.toneClassName} />
            <span className="min-w-0 flex-1 truncate tabular-nums">{prText.value}</span>
            <MenuItemDetail>Pull request</MenuItemDetail>
          </MenuItem>
        ) : null,
    },
    {
      id: "automation",
      priority: COMPOSER_ROW_PRIORITY.automation,
      // A draft has no automations yet; a saved thread always offers the button.
      hidden: shell === null,
      renderRowItem: () => (
        <ComposerRowAutomationChip
          ref={automationListRef}
          threadRef={threadRef}
          automations={automations}
        />
      ),
      renderMenuRow: ({ openPopover }) => (
        <MenuItem
          aria-label={automationSummary?.description ?? "Automations: none on this thread"}
          onClick={() => openPopover(() => automationListRef.current?.open())}
        >
          <ZapIcon />
          Automations
          <MenuItemDetail>{activeAutomations > 0 ? activeAutomations : null}</MenuItemDetail>
        </MenuItem>
      ),
    },
    {
      id: "wake",
      priority: COMPOSER_ROW_PRIORITY.wake,
      hidden: wakeSummary === null,
      renderRowItem: () => (
        <ComposerRowWakeChip ref={wakeListRef} threadRef={threadRef} wakes={wakes} />
      ),
      renderMenuRow: ({ openPopover }) =>
        wakeSummary ? (
          <MenuItem
            aria-label={wakeSummary.description}
            onClick={() => openPopover(() => wakeListRef.current?.open())}
          >
            <HourglassIcon />
            <span className="min-w-0 flex-1 truncate">{wakeSummary.next}</span>
            <MenuItemDetail>
              {wakeSummary.count === 1 ? "Wake" : `${wakeSummary.count} wakes`}
            </MenuItemDetail>
          </MenuItem>
        ) : null,
    },
  ];
}
