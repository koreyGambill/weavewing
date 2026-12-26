import type {
  EnvironmentId,
  ScopedThreadRef,
  WaitingCounts,
  WaitingItemKind,
  WaitingItemSummary,
} from "@weave/contracts";

import { collapseWaitingGroups } from "@weave/client-runtime/design-groups";
import { effectiveSnoozed } from "@weave/client-runtime/state/thread-settled";
import {
  byWaitingUrgency,
  threadRequest,
  threadWaitingAttention,
  type ThreadRequest,
  type ThreadRequestSource,
} from "@weave/client-runtime/waiting-attention";
import { waitingStripSummary } from "../waitingStrip.logic";

/** The few shell fields the list reads, so streaming fields never reach it. */
export interface WaitingThreadSource extends ThreadRequestSource {
  readonly environmentId: EnvironmentId;
  readonly id: ScopedThreadRef["threadId"];
  readonly title: string;
  /** ISO time of the thread's last change. */
  readonly updatedAt: string;
  readonly archivedAt: unknown;
  readonly waiting?: ReadonlyArray<WaitingItemSummary> | undefined;
  readonly waitingCounts?: WaitingCounts | undefined;
  /**
   * When the thread's own snooze ends, unless it has raised its hand since; null or absent while
   * it is not snoozed. Whether that time has passed is left to the reader's clock.
   */
  readonly snoozedUntil?: string | null | undefined;
}

export interface WaitingThread {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  /** What it has stopped on until the user approves or answers. */
  readonly request: ThreadRequest | null;
  readonly counts: ReadonlyArray<{ readonly kind: WaitingItemKind; readonly count: number }>;
  /** The first items waiting on the user, so a row can say what it waits for. */
  readonly items: ReadonlyArray<WaitingThreadItem>;
  readonly discussing: number;
  readonly answersToRead?: number;
  readonly owedAnswers?: number;
  readonly updatedAtMs: number;
  /** Its thread's snooze, as {@link WaitingThreadSource.snoozedUntil}; null while not snoozed. */
  readonly snoozedUntil: string | null;
}

export interface WaitingThreadItem {
  readonly kind: WaitingItemKind;
  readonly ref: string;
  readonly key: string;
  readonly title: string;
  /** How many waiting rows the item stands for: every listed choice of a design group, else one. */
  readonly rows: number;
}

/** The most waiting items a thread entry names; its counts still cover every one. */
const WAITING_THREAD_ITEMS_SHOWN = 3;

// A design group is one item standing for several counted rows, which `rows` carries.
const itemsWaitingOnUser = (
  waiting: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<WaitingThreadItem> =>
  collapseWaitingGroups(
    (waiting ?? []).filter((item) => item.state === "open" && item.sent !== true),
  )
    .slice(0, WAITING_THREAD_ITEMS_SHOWN)
    .map((item) => ({
      kind: item.kind,
      ref: item.ref,
      key: item.key,
      title: item.title,
      rows: item.members?.length ?? 1,
    }));

export interface WaitingThreads {
  /** Threads with something waiting on the user: stopped ones first, then the newest change. */
  readonly waiting: ReadonlyArray<WaitingThread>;
  /** Threads where nothing waits on the user but something is being discussed. */
  readonly onAgent: ReadonlyArray<WaitingThread>;
}

export const NO_WAITING_THREADS: WaitingThreads = { waiting: [], onAgent: [] };

/**
 * Sorts the unarchived threads into those waiting on the user and those only waiting on the
 * agent: a thread stopped on a request always counts, questions, tasks and answers where waiting
 * cards are on. It reads each thread's exact counts as the strip does, so capped rows never change
 * a number.
 */
export function selectWaitingThreads(
  threads: ReadonlyArray<WaitingThreadSource>,
  enabledEnvironmentIds: ReadonlyArray<EnvironmentId>,
): WaitingThreads {
  const waiting: WaitingThread[] = [];
  const onAgent: WaitingThread[] = [];
  const enabled = new Set(enabledEnvironmentIds);
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const cardsOn = enabled.has(thread.environmentId);
    const attention = threadWaitingAttention(thread, cardsOn);
    const summary = cardsOn ? waitingStripSummary(thread.waiting, thread.waitingCounts) : null;
    if (summary === null && attention.total === 0) continue;
    const entry: WaitingThread = {
      key: `${thread.environmentId}:${thread.id}`,
      ref: { environmentId: thread.environmentId, threadId: thread.id },
      title: thread.title,
      request: attention.request === null ? null : threadRequest(thread),
      counts: summary?.counts ?? [],
      items: cardsOn ? itemsWaitingOnUser(thread.waiting) : [],
      discussing: summary?.discussing ?? 0,
      ...(summary?.answersToRead ? { answersToRead: summary.answersToRead } : {}),
      ...(summary?.owedAnswers ? { owedAnswers: summary.owedAnswers } : {}),
      updatedAtMs: Date.parse(thread.updatedAt),
      snoozedUntil: thread.snoozedUntil ?? null,
    };
    (attention.total > 0 ? waiting : onAgent).push(entry);
  }
  const urgency = (thread: WaitingThread) => ({
    stopped: thread.request !== null,
    updatedAtMs: thread.updatedAtMs,
  });
  const inOrder = (a: WaitingThread, b: WaitingThread) => byWaitingUrgency(urgency(a), urgency(b));
  return { waiting: waiting.sort(inOrder), onAgent: onAgent.sort(inOrder) };
}

const sameThread = (a: WaitingThread, b: WaitingThread) =>
  a.key === b.key &&
  a.title === b.title &&
  a.request?.kind === b.request?.kind &&
  a.request?.text === b.request?.text &&
  a.request?.more === b.request?.more &&
  a.discussing === b.discussing &&
  a.answersToRead === b.answersToRead &&
  a.owedAnswers === b.owedAnswers &&
  a.updatedAtMs === b.updatedAtMs &&
  a.snoozedUntil === b.snoozedUntil &&
  a.items.length === b.items.length &&
  a.items.every(
    (item, index) =>
      item.key === b.items[index]!.key &&
      item.ref === b.items[index]!.ref &&
      item.rows === b.items[index]!.rows &&
      item.title === b.items[index]!.title,
  ) &&
  a.counts.length === b.counts.length &&
  a.counts.every(
    (entry, index) =>
      entry.kind === b.counts[index]!.kind && entry.count === b.counts[index]!.count,
  );

const sameList = (a: ReadonlyArray<WaitingThread>, b: ReadonlyArray<WaitingThread>) =>
  a.length === b.length && a.every((entry, index) => sameThread(entry, b[index]!));

export const sameWaitingThreads = (a: WaitingThreads, b: WaitingThreads) =>
  sameList(a.waiting, b.waiting) && sameList(a.onAgent, b.onAgent);

/**
 * The threads awake at `now`, and apart those still snoozed then. With nothing snoozed, `awake`
 * is `threads` itself.
 */
export function splitSnoozedWaitingThreads(
  threads: WaitingThreads,
  now: string,
): { readonly awake: WaitingThreads; readonly snoozed: WaitingThreads } {
  const snoozed = (thread: WaitingThread) =>
    thread.snoozedUntil !== null &&
    effectiveSnoozed(
      { snoozedUntil: thread.snoozedUntil, hasPendingApprovals: false, hasPendingUserInput: false },
      { now },
    );
  if (!threads.waiting.some(snoozed) && !threads.onAgent.some(snoozed)) {
    return { awake: threads, snoozed: NO_WAITING_THREADS };
  }
  const part = (keep: boolean): WaitingThreads => ({
    waiting: threads.waiting.filter((thread) => snoozed(thread) !== keep),
    onAgent: threads.onAgent.filter((thread) => snoozed(thread) !== keep),
  });
  return { awake: part(true), snoozed: part(false) };
}

/** Labels the Waiting row with the number of threads that need attention. */
export function waitingRowLabel(threads: number): string {
  return threads === 0
    ? "Waiting"
    : `Waiting: ${threads} ${threads === 1 ? "thread" : "threads"} waiting on you`;
}

/**
 * Each enabled machine's name, marked while it is offline, since its threads still list from
 * their last known shells; null while only one machine is enabled and names add nothing.
 */
export function machineLabels(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly enabled: boolean;
    readonly connected: boolean;
  }>,
): ReadonlyMap<EnvironmentId, string> | null {
  const enabled = environments.filter((environment) => environment.enabled);
  return enabled.length > 1
    ? new Map(
        enabled.map((environment) => [
          environment.environmentId,
          environment.connected ? environment.label : `${environment.label} (offline)`,
        ]),
      )
    : null;
}

/**
 * What the waiting shortcut does: open the list, say nothing waits, or decline while waiting
 * cards are off on every machine and nothing else waits, so the key reaches whatever else it is
 * bound to.
 */
export function waitingShortcutAction(
  enabledEnvironments: number,
  visible: boolean,
): "open" | "empty" | "off" {
  if (enabledEnvironments === 0 && !visible) return "off";
  return visible ? "open" : "empty";
}
