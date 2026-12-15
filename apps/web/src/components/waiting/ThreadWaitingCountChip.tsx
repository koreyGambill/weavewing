import {
  waitingAttentionParts,
  type ThreadWaitingAttention,
  type WaitingAttentionKind,
} from "@weave/client-runtime/waiting-attention";
import type {
  ScopedThreadRef,
  TrackedAnswerWaitingRow,
  WaitingCounts,
  WaitingItemSummary,
} from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { buildThreadRouteParams } from "../../threadRoutes";
import { openPendingDecisions } from "../decisions/decisionReveal";
import { openThreadQuestions } from "../questions/openThreadQuestions";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WAITING_KIND_ICON, WaitingAnswerIcon, WaitingDecisionIcon } from "./waitingKindIcon";
import {
  WAITING_KIND_HEADING,
  groupWaitingItems,
  waitingAttentionLabel,
  waitingStripSummary,
} from "./waitingStrip.logic";

/** The composer's icon for each kind, so a row and its thread's buttons read alike. */
const ATTENTION_ICON: Record<WaitingAttentionKind, LucideIcon> = {
  questions: WAITING_KIND_ICON.question,
  answers: WaitingAnswerIcon,
  tasks: WAITING_KIND_ICON.task,
  decisions: WaitingDecisionIcon,
};

/** Opens Collaboration beside the thread on the chosen tab. */
function openAttention(threadRef: ScopedThreadRef, kind: WaitingAttentionKind) {
  if (kind === "decisions") openPendingDecisions(threadRef, true);
  else if (kind === "questions") openThreadQuestions(threadRef, true);
  else openThreadQuestions(threadRef, true, { tab: kind });
}

// Everything listed but not counted says why.
const stateNote = (item: WaitingItemSummary) =>
  item.sent === true ? "answer queued" : STATE_NOTE[item.state];
const STATE_NOTE: Partial<Record<WaitingItemSummary["state"], string>> = {
  deferred: "deferred",
  discussing: "discussing",
};

/**
 * A row's icons for what waits on the user, one per kind with its count when more than one.
 * Hovering lists the thread's waiting items by kind from the row's own data, so a hover reads
 * nothing from the server. Each icon opens its own tab in Collaboration.
 */
export function ThreadWaitingCountChip({
  attention,
  counts,
  waiting,
  answers,
  threadRef,
}: {
  readonly attention: ThreadWaitingAttention;
  /** Absent where waiting cards are off, so only decisions show. */
  readonly counts: WaitingCounts | undefined;
  readonly waiting: ReadonlyArray<WaitingItemSummary> | undefined;
  readonly answers?: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
  readonly threadRef: ScopedThreadRef;
}) {
  const navigate = useNavigate();
  const parts = waitingAttentionParts(attention);
  const label = waitingAttentionLabel(attention);
  const groups = counts === undefined ? [] : groupWaitingItems(waiting);
  // The row carries a capped list, so a long backlog ends with how many it left out.
  const unlisted =
    counts === undefined
      ? 0
      : (waitingStripSummary(waiting, counts, answers?.length)?.unlisted ?? 0);
  const answered =
    counts === undefined ? [] : (answers ?? []).filter((row) => row.state === "answered");
  if (parts.length === 0) return null;
  const open = (event: MouseEvent, kind: WaitingAttentionKind) => {
    event.preventDefault();
    event.stopPropagation();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
    openAttention(threadRef, kind);
  };
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="info" size="sm" role="group" aria-label={label} />}>
        {parts.map(({ kind, count }) => {
          const Icon = ATTENTION_ICON[kind];
          return (
            <button
              key={kind}
              type="button"
              data-attention-kind={kind}
              aria-label={`Open ${kind[0]!.toUpperCase()}${kind.slice(1)} (${count})`}
              onClick={(event) => open(event, kind)}
              onPointerDown={(event) => event.stopPropagation()}
              className="inline-flex h-full cursor-pointer items-center gap-px rounded-sm px-0.5 hover:bg-info/15 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon aria-hidden />
              {count > 1 ? (
                <span
                  className={
                    parts.length > 1
                      ? "tabular-nums @max-[18rem]/thread-list:hidden"
                      : "tabular-nums"
                  }
                >
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-80">
        <p className="font-medium">{label}</p>
        {groups.map((group) => (
          <section key={group.kind} className="mt-1.5">
            <h4 className="text-muted-foreground">{WAITING_KIND_HEADING[group.kind]}</h4>
            <ul className="mt-0.5 space-y-0.5">
              {group.items.map((item) => (
                <li key={item.key} className="flex min-w-0 gap-1.5">
                  <span className="shrink-0 font-medium tabular-nums">{item.ref}</span>
                  <span className="min-w-0 break-words">
                    {item.title}
                    {stateNote(item) ? (
                      <span className="text-muted-foreground"> ({stateNote(item)})</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {answered.length > 0 ? (
          <section className="mt-1.5">
            <h4 className="text-muted-foreground">Answers</h4>
            <ul className="mt-0.5 space-y-0.5">
              {answered.map((row) => (
                <li key={row.ref} className="flex min-w-0 gap-1.5">
                  <span className="shrink-0 font-medium tabular-nums">{row.ref}</span>
                  <span className="min-w-0 break-words">{row.title}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {counts?.owed ? (
          <p className="mt-1 text-muted-foreground">
            {counts.owed} {counts.owed === 1 ? "answer owed" : "answers owed"}
          </p>
        ) : null}
        {unlisted > 0 ? <p className="mt-1 text-muted-foreground">and {unlisted} more</p> : null}
      </TooltipPopup>
    </Tooltip>
  );
}
