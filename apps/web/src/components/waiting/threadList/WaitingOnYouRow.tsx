import { useNavigate } from "@tanstack/react-router";
import { HourglassIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { registerCommands } from "../../../shortcuts/dispatcher";
import { openPendingDecisions } from "../../decisions/decisionReveal";
import { openThreadQuestions, openWaitingTool } from "../../questions/openThreadQuestions";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { useThreadContextSidebarStore } from "../../../threadContextSidebarStore";
import { SIDE_AREA_WIDE_MEDIA_QUERY } from "../../ToolSidebar.logic";
import { ThreadSymbol } from "../../ThreadTitle";
import { Badge } from "../../ui/badge";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../ui/sheet";
import { SidebarMenuButton, useSidebar } from "../../ui/sidebar";
import { toastManager } from "../../ui/toast";
import {
  WaitingAnswerIcon,
  WaitingDecisionIcon,
  WaitingProposalIcon,
  WAITING_KIND_ICON,
} from "../waitingKindIcon";
import {
  WAITING_KIND_LABEL,
  decisionCountLabel,
  proposalCountLabel,
  trackedAnswerCountLabel,
} from "../waitingStrip.logic";
import { registerWaitingListOpener } from "./waitingListCommand";
import { useWaitingMachines, useWaitingOnYou } from "./waitingOnYou";
import {
  NO_WAITING_THREADS,
  waitingRowLabel,
  waitingShortcutAction,
  type WaitingThread,
  type WaitingThreadItem,
  type WaitingThreads,
} from "./waitingThreads.logic";

const ITEM = "[data-waiting-list-item]";

/** Opens the narrow Waiting sheet from the thread list. */
export function WaitingOnYouRow() {
  const { threads, snoozed, visible, enabledCount } = useWaitingOnYou();
  const [open, setOpen] = useState(false);
  // Closing with nothing left keeps the list from reopening when something next waits.
  if (!visible && open) setOpen(false);
  const sidebar = useSidebar();
  const wide = useMediaQuery(SIDE_AREA_WIDE_MEDIA_QUERY);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const show = useStableCallback((): boolean => {
    if (wide && visible) {
      openWaitingView();
      return true;
    }
    const row = triggerRef.current;
    if (!visible || row === null || !row.checkVisibility()) return false;
    if (sidebar.isMobile) {
      if (!sidebar.openMobile) return false;
    } else {
      sidebar.setOpen(true);
    }
    setOpen(true);
    return true;
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Holds the shortcut handler and the palette opener while the thread list is mounted.
  useEffect(() => {
    const stopOpener = registerWaitingListOpener(show);
    const stopCommands = registerCommands({
      "waiting.show": (event) => {
        const action = waitingShortcutAction(enabledCount, visible);
        if (action === "off") return false;
        event.preventDefault();
        event.stopPropagation();
        if (action === "empty") {
          toastManager.add({ type: "info", title: "Nothing is waiting on you", timeout: 2000 });
        } else if (!show()) {
          openWaitingView();
        }
      },
    });
    return () => {
      stopOpener();
      stopCommands();
    };
  }, [show, visible, enabledCount]);

  if (wide || !visible) return null;

  const waitingCount = threads.waiting.length;
  const label = waitingRowLabel(waitingCount);
  const close = () => setOpen(false);
  const trigger = (
    <SidebarMenuButton
      ref={triggerRef}
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-waiting-on-you-row
      onClick={() => setOpen(true)}
    >
      <HourglassIcon />
      <span className="min-w-0 flex-1 truncate text-sidebar-foreground">Waiting</span>
      <span className="flex shrink-0 items-center gap-1">
        {waitingCount > 0 ? (
          <Badge variant="info" size="sm">
            {waitingCount}
          </Badge>
        ) : null}
      </span>
    </SidebarMenuButton>
  );
  return (
    <div className="pt-1">
      {trigger}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup
          ref={sheetRef}
          side="bottom"
          initialFocus={() => sheetRef.current?.querySelector<HTMLElement>(ITEM) ?? true}
          finalFocus={triggerRef}
        >
          <SheetHeader>
            <SheetTitle>Waiting</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 overflow-y-auto px-3 pb-4">
            <WaitingThreadsList threads={threads} snoozed={snoozed} onDone={close} />
          </div>
        </SheetPopup>
      </Sheet>
    </div>
  );
}

/** Opens the Waiting tool from the palette or the waiting shortcut. */
export function openWaitingView() {
  openWaitingTool();
}

/**
 * Threads with questions or tasks waiting on you, each naming what it
 * waits for, then the ones waiting on their agent. Opening a question lands on Questions.
 * Snoozed threads stay out of the counted sections and list apart only on request.
 */
export function WaitingThreadsList({
  threads,
  snoozed = NO_WAITING_THREADS,
  onDone,
}: {
  threads: WaitingThreads;
  /** Threads left out until they wake. */
  snoozed?: WaitingThreads;
  onDone?: () => void;
}) {
  const machines = useWaitingMachines();
  const openThread = useOpenWaitingThread(onDone);
  const [showSnoozed, setShowSnoozed] = useState(false);
  const snoozedThreads = [...snoozed.waiting, ...snoozed.onAgent];
  const nothingAwake = threads.waiting.length === 0 && threads.onAgent.length === 0;
  return (
    <div className="flex flex-col gap-2 px-1 py-2 text-sm" onKeyDown={moveFocus}>
      {nothingAwake ? (
        <p className="px-2 text-muted-foreground">Nothing awake is waiting on you.</p>
      ) : null}
      {threads.waiting.length > 0 ? (
        <Section title={`Threads · ${threads.waiting.length}`} spaced>
          {threads.waiting.map((thread) => (
            <ThreadEntry
              key={thread.key}
              thread={thread}
              machine={machines?.get(thread.ref.environmentId) ?? null}
              onOpen={openThread}
            />
          ))}
        </Section>
      ) : null}
      {threads.onAgent.length > 0 ? (
        <Section title="Waiting on the agent" quiet>
          {threads.onAgent.map((thread) => (
            <ThreadEntry
              key={thread.key}
              thread={thread}
              machine={machines?.get(thread.ref.environmentId) ?? null}
              quiet
              onOpen={openThread}
            />
          ))}
        </Section>
      ) : null}
      {showSnoozed && snoozedThreads.length > 0 ? (
        <Section title="Snoozed" quiet>
          {snoozedThreads.map((thread) => (
            <ThreadEntry
              key={thread.key}
              thread={thread}
              machine={machines?.get(thread.ref.environmentId) ?? null}
              quiet
              onOpen={openThread}
            />
          ))}
        </Section>
      ) : null}
      {snoozedThreads.length > 0 ? (
        <button
          type="button"
          data-waiting-list-item=""
          className="self-start rounded-md px-2 py-1 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={() => setShowSnoozed(!showSnoozed)}
        >
          {showSnoozed ? "Hide snoozed threads" : `Show snoozed threads (${snoozedThreads.length})`}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Opens a waiting thread on what it waits for: its Questions view for a question, its Checklist's
 * answers for a tracked answer to read, its Checklist for a task, or its Decisions for a decision
 * or record proposal to confirm.
 */
function useOpenWaitingThread(onDone?: () => void) {
  const navigate = useNavigate();
  const sidebar = useSidebar();
  return (thread: WaitingThread, item?: WaitingThreadItem) => {
    onDone?.();
    if (sidebar.isMobile) sidebar.setOpenMobile(false);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(thread.ref) });
    const waits = (kind: WaitingThreadItem["kind"]) =>
      thread.counts.some((entry) => entry.kind === kind && entry.count > 0);
    const target =
      item !== undefined
        ? item.kind
        : waits("question")
          ? "question"
          : thread.answersToRead
            ? "answer"
            : waits("task")
              ? "task"
              : thread.decisions > 0 || thread.proposals > 0
                ? "decision"
                : null;
    if (target === "question") openThreadQuestions(thread.ref, true);
    else if (target === "decision") openPendingDecisions(thread.ref, true);
    else if (target !== null)
      useThreadContextSidebarStore.getState().show("checklist", {
        thread: thread.ref,
        arriving: true,
        ...(target === "answer" ? { section: "checklist:answers" as const } : {}),
      });
  };
}

/** Arrow keys, Home and End move between the list's rows. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ITEM));
  if (items.length === 0) return;
  const index = items.findIndex((item) => item === document.activeElement);
  const next =
    event.key === "ArrowDown"
      ? items[(index + 1) % items.length]
      : event.key === "ArrowUp"
        ? items[(index - 1 + items.length) % items.length]
        : event.key === "Home"
          ? items[0]
          : event.key === "End"
            ? items.at(-1)
            : undefined;
  if (!next) return;
  event.preventDefault();
  next.focus();
}

function Section({
  title,
  quiet = false,
  spaced = false,
  children,
}: {
  title: string;
  quiet?: boolean;
  /** Spaces out bordered thread entries. */
  spaced?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <h3
        className={
          quiet
            ? "px-2 pb-0.5 text-xs text-muted-foreground/80"
            : "px-2 pb-0.5 text-xs font-medium text-muted-foreground"
        }
      >
        {title}
      </h3>
      <ul className={spaced ? "space-y-1.5" : undefined}>{children}</ul>
    </section>
  );
}

function ThreadEntry({
  thread,
  machine,
  quiet = false,
  onOpen,
}: {
  thread: WaitingThread;
  /** Shown beside the title while more than one machine is connected. */
  machine: string | null;
  quiet?: boolean;
  onOpen: (thread: WaitingThread, item?: WaitingThreadItem) => void;
}) {
  const spoken = [
    ...thread.counts.map(
      ({ kind, count }) =>
        `${count} ${count === 1 ? WAITING_KIND_LABEL[kind].one : WAITING_KIND_LABEL[kind].many}`,
    ),
    ...(thread.discussing > 0 ? [`${thread.discussing} discussing`] : []),
    ...(thread.answersToRead ? [trackedAnswerCountLabel(thread.answersToRead, "to read")] : []),
    ...(thread.owedAnswers ? [trackedAnswerCountLabel(thread.owedAnswers, "owed")] : []),
    ...(thread.decisions > 0 ? [decisionCountLabel(thread.decisions)] : []),
    ...(thread.proposals > 0 ? [proposalCountLabel(thread.proposals)] : []),
  ].join(", ");
  const total = thread.counts.reduce((sum, entry) => sum + entry.count, 0);
  const more = total - thread.items.reduce((sum, item) => sum + item.rows, 0);
  const header = (
    <button
      type="button"
      data-waiting-list-item=""
      aria-label={`${thread.title}${machine ? ` on ${machine}` : ""}: ${spoken}`}
      className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={() => onOpen(thread)}
    >
      <ThreadSymbol thread={thread.ref} className="size-4 shrink-0" />
      <span
        className={
          quiet
            ? "min-w-0 flex-1 break-words text-muted-foreground"
            : "min-w-0 flex-1 break-words font-medium"
        }
      >
        {thread.title}
        {machine ? <span className="text-xs text-muted-foreground"> · {machine}</span> : null}
      </span>
      {thread.counts.map(({ kind, count }) => {
        const Icon = WAITING_KIND_ICON[kind];
        return (
          <span
            key={kind}
            className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums"
          >
            <Icon aria-hidden className="size-3.5" />
            {count}
          </span>
        );
      })}
      {thread.discussing > 0 ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          {thread.discussing} discussing
        </span>
      ) : null}
      {thread.answersToRead ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums">
          <WaitingAnswerIcon aria-hidden="true" className="size-3.5" />
          {thread.answersToRead}
        </span>
      ) : null}
      {thread.owedAnswers ? (
        <span className="shrink-0 text-xs text-muted-foreground">{thread.owedAnswers} owed</span>
      ) : null}
      {thread.decisions > 0 ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums">
          <WaitingDecisionIcon aria-hidden="true" className="size-3.5" />
          {thread.decisions}
        </span>
      ) : null}
      {thread.proposals > 0 ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums">
          <WaitingProposalIcon aria-hidden="true" className="size-3.5" />
          {thread.proposals}
        </span>
      ) : null}
    </button>
  );
  if (quiet || thread.items.length === 0) return <li>{header}</li>;
  return (
    <li className="rounded-lg border border-border bg-card">
      {header}
      <ul className="pb-1">
        {thread.items.map((item) => {
          const Icon = WAITING_KIND_ICON[item.kind];
          return (
            <li key={item.key}>
              <button
                type="button"
                data-waiting-list-item=""
                className="flex w-full min-w-0 items-baseline gap-1.5 rounded-md px-2 py-1 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => onOpen(thread, item)}
              >
                <Icon aria-hidden className="size-3.5 shrink-0 self-center text-info-foreground" />
                <span className="shrink-0 font-medium text-info-foreground">{item.ref}</span>
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
              </button>
            </li>
          );
        })}
        {more > 0 ? (
          <li className="px-2 py-0.5 text-xs text-muted-foreground">+{more} more</li>
        ) : null}
      </ul>
    </li>
  );
}
