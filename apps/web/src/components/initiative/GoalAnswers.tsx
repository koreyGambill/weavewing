import { ExactTime } from "../ExactTime";
import type { EnvironmentId, GoalCheck } from "@weave/contracts";
import {
  GOAL_ASK_ACTION,
  goalAskDetail,
  goalAskExcerpt,
  goalCheckDetail,
  goalHiddenAsksLabel,
  goalLeadingAsks,
  goalRevisionLabel,
  goalTestedElsewhere,
  type GoalAsk,
  type GoalBrief,
} from "@weave/client-runtime/goal-brief";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { assignmentStateLabel } from "@weave/client-runtime/goal-runtime";
import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import { CheckIcon, CircleIcon, ClockIcon, MinusIcon, XIcon } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { makeRoomBesideSideArea } from "../../toolSidebarStore";
import { RelativeTime } from "../RelativeTime";
import { openThreadQuestions } from "../questions/openThreadQuestions";
import { revealApprovalInChat } from "../questions/questionReveal";
import { ThreadOpenLink, useOpenThread } from "../ThreadOpenLink";
import { ThreadSymbol } from "../ThreadTitle";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { workStatusTextClass } from "../WorkStatusMark";
import { noteArcPlace } from "./arcHistory";
import { LiveElapsed } from "./GoalAssignments";
import { useGoalDoubts, useOpenGoalRequest } from "./GoalRequestList";
import { openReviewsOf } from "./goalReviews";
import { OfferedReviews } from "./ReviewMark";

/** A thread's symbol in running text, before the name it belongs to. */
const NAME_SYMBOL = "me-1 inline-block size-3.5 align-text-bottom";

const CHECK_ICON = {
  passed: { label: "Passed", icon: CheckIcon, tone: "text-success" },
  failed: { label: "Failed", icon: XIcon, tone: "text-destructive" },
  pending: { label: "Not checked yet", icon: CircleIcon, tone: "text-muted-foreground" },
  waived: { label: "Waived", icon: MinusIcon, tone: "text-muted-foreground" },
  skipped: { label: "Skipped", icon: MinusIcon, tone: "text-muted-foreground" },
} as const;

/** Only a check a thread may be working on now turns; one merely marked in progress is still. */
function CheckMark({ status, active }: { status: GoalCheck["status"]; active: boolean }) {
  if (status === "running")
    return (
      <span className="inline-flex shrink-0 text-info">
        {active ? (
          <Spinner size="xs" aria-label="Being checked" />
        ) : (
          <ClockIcon role="img" aria-label="In progress" className="size-3" />
        )}
      </span>
    );
  const { label, icon: Icon, tone } = CHECK_ICON[status];
  return <Icon role="img" aria-label={label} className={cn("size-3 shrink-0", tone)} />;
}

export function GoalAge({ at }: { at: string | null }) {
  if (at === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={at}
            className="shrink-0 whitespace-nowrap text-2xs tabular-nums text-muted-foreground"
          />
        }
      >
        <RelativeTime timestamp={at} />
      </TooltipTrigger>
      <TooltipPopup>
        <ExactTime at={at} />
      </TooltipPopup>
    </Tooltip>
  );
}

/** What a check leaves behind to look at: its commit, a link, or nothing. */
export function CheckEvidenceLink({ check }: { check: GoalCheck }) {
  const { revision, url } = check;
  const label = revision === undefined ? "See evidence" : goalRevisionLabel(revision);
  const look = cn(
    "max-w-32 shrink-0 truncate text-2xs text-muted-foreground",
    revision !== undefined && "font-mono",
  );
  if (!url) return revision === undefined ? null : <span className={look}>{label}</span>;
  return (
    <a
      className={cn(look, "underline decoration-border underline-offset-2 hover:text-foreground")}
      href={url}
      target="_blank"
      rel="noreferrer"
      aria-label={
        revision === undefined
          ? `${label} for ${check.title}`
          : `${label}, evidence for ${check.title}`
      }
    >
      {label}
    </a>
  );
}

/** Opens what an ask waits on: its question, its task, its exact approval, or its thread. */
export function useOpenAsk() {
  const openRequest = useOpenGoalRequest();
  const openThread = useOpenThread();
  const router = useRouter();
  return (ask: GoalAsk) => {
    if (ask.kind === "question") {
      openRequest(ask.request);
      return;
    }
    noteArcPlace(router);
    makeRoomBesideSideArea();
    openThread(ask.thread);
    if (ask.kind === "task")
      openThreadQuestions(ask.thread, true, { tab: "tasks", key: ask.rowKey });
    if (ask.kind === "approval" && ask.requestId !== null)
      revealApprovalInChat(scopedThreadKey(ask.thread), ask.requestId);
  };
}

function useAskDetail(ask: GoalAsk) {
  const question = ask.kind === "question";
  const { workspace } = useThreadQuestionsWorkspace(question ? ask.thread : null, question);
  return goalAskDetail(ask, workspace?.questions);
}

/** Opens what an ask waits on, named after what that is: Answer, Review, Open or Reply. */
export function AskButton({ ask }: { ask: GoalAsk }) {
  const open = useOpenAsk();
  const { text } = useAskDetail(ask);
  const action = GOAL_ASK_ACTION[ask.kind];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="xs"
            variant="warning-outline"
            aria-label={`${action}: ${text}`}
            onClick={() => open(ask)}
          />
        }
      >
        {action}
      </TooltipTrigger>
      <TooltipPopup className="max-w-80 break-words">
        {ask.kind === "question"
          ? `${ask.request.ref} · ${ask.request.threadTitle}`
          : "Opens the thread"}
      </TooltipPopup>
    </Tooltip>
  );
}

/** An ask in its own words, with the answer its agent suggests and its age. */
export function AskText({ ask, amber }: { ask: GoalAsk; amber: boolean }) {
  const { text, suggestion } = useAskDetail(ask);
  const [whole, setWhole] = useState(false);
  const excerpt = goalAskExcerpt(text);
  return (
    <>
      <span
        className={cn(
          "font-medium whitespace-pre-line",
          amber ? workStatusTextClass("needs you") : "text-foreground",
        )}
      >
        {ask.kind !== "question" && <ThreadSymbol thread={ask.thread} className={NAME_SYMBOL} />}
        {excerpt === null || whole ? text : excerpt}
      </span>{" "}
      {excerpt !== null && (
        <>
          <Button size="micro" variant="ghost-muted" onClick={() => setWhole(!whole)}>
            {whole ? "Show less" : "Show all"}
          </Button>{" "}
        </>
      )}
      {suggestion && <span className="text-muted-foreground">Suggested: {suggestion} · </span>}
      <GoalAge at={ask.at} />
    </>
  );
}

/** An ask at a glance: the start of its words, then what its agent suggests, on a line of its own. */
export function AskGlance({ ask }: { ask: GoalAsk }) {
  const { text, suggestion } = useAskDetail(ask);
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <p
              className={cn(
                "line-clamp-3 font-medium wrap-anywhere",
                workStatusTextClass("needs you"),
              )}
            />
          }
        >
          {text}
        </TooltipTrigger>
        <TooltipPopup className="max-w-80 break-words">{text}</TooltipPopup>
      </Tooltip>
      {suggestion && <p className="text-muted-foreground wrap-anywhere">Suggested: {suggestion}</p>}
    </>
  );
}

function AskAnswer({ ask, amber }: { ask: GoalAsk; amber: boolean }) {
  return (
    <Answer end={<AskButton ask={ask} />}>
      <AskText ask={ask} amber={amber} />
    </Answer>
  );
}

export function RunningThreads({ threads }: Pick<GoalBrief, "threads">) {
  const [first] = threads;
  if (!first) return null;
  const rest = threads.length - 1;
  return (
    <span className="text-muted-foreground">
      <ThreadOpenLink
        className="text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
        thread={first.thread}
      >
        <ThreadSymbol thread={first.thread} className={NAME_SYMBOL} />
        {first.title}
      </ThreadOpenLink>
      {first.state !== "running" && ` ${assignmentStateLabel(first.state)}`}
      {rest > 0 && ` and ${rest}\u00a0more\u00a0${rest === 1 ? "thread" : "threads"}`}
      {first.at && (
        <span className="whitespace-nowrap tabular-nums">
          {"\u00a0· "}
          {first.state === "running" || first.state === "starting" ? (
            <LiveElapsed environmentId={first.thread.environmentId} at={first.at} />
          ) : (
            <GoalAge at={first.at} />
          )}
        </span>
      )}
    </span>
  );
}

function Answer({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <dd className="flex min-w-0 items-start gap-3">
      <div className="min-w-0 flex-1 wrap-anywhere">{children}</div>
      {end && <div className="flex min-h-5 shrink-0 items-center">{end}</div>}
    </dd>
  );
}

export function AnswerRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3 text-xs leading-5">
      <dt className="w-10 shrink-0 text-muted-foreground">{label}</dt>
      <div className="min-w-0 flex-1 space-y-1.5">{children}</div>
    </div>
  );
}

export function GoalYou({
  row,
  brief,
  environmentId,
  flagged = 0,
  onOpenMore,
  onClearMark,
  everyAsk = false,
  onlyWaiting = false,
}: GoalAnswersProps) {
  const { asks, need, unexplained, unsure } = brief;
  const marked = need !== null || unexplained;
  const [all, setAll] = useState(false);
  const doubts = useGoalDoubts({ environmentId, ...row });
  const leading = everyAsk ? asks : goalLeadingAsks(asks);
  const hidden = everyAsk ? null : goalHiddenAsksLabel(asks);
  const [doubt] = doubts;
  const reviews = openReviewsOf(row.goal).length;
  if (
    onlyWaiting &&
    asks.length === 0 &&
    !marked &&
    flagged === 0 &&
    reviews === 0 &&
    !(unsure && doubt)
  )
    return null;
  return (
    <AnswerRow label="You">
      {(all ? asks : leading).map((ask) => (
        <AskAnswer key={ask.id} ask={ask} amber={onlyWaiting} />
      ))}
      {hidden && (
        <dd className="-ms-2">
          <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : hidden}
          </Button>
        </dd>
      )}
      {/* Offers come after what waits, and never in its colour. */}
      {reviews > 0 && <OfferedReviews environmentId={environmentId} goal={row.goal} />}
      {marked && (
        <Answer
          end={
            onClearMark && (
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Clear the needs-you mark on ${row.goal.name}`}
                onClick={onClearMark}
              >
                Clear mark
              </Button>
            )
          }
        >
          {need === null ? (
            <span className="text-muted-foreground">
              Marked as needing you, without saying why <GoalAge at={row.goal.statusChangedAt} />
            </span>
          ) : (
            <span className={cn("wrap-anywhere", workStatusTextClass("needs you"))}>
              {need} <GoalAge at={row.goal.statusChangedAt} />
            </span>
          )}
        </Answer>
      )}
      {flagged > 0 && (
        <Answer
          end={
            <Button size="xs" variant="ghost" onClick={() => onOpenMore?.("flagged")}>
              Read
            </Button>
          }
        >
          {flagged === 1 ? "1 passage flagged for you" : `${flagged} passages flagged for you`}
        </Answer>
      )}
      {unsure && doubt ? (
        <Answer>
          <span className="text-muted-foreground first-letter:uppercase">
            {doubt}
            {doubts.length > 1 && `, and ${doubts.length - 1} more`}, so questions may be missing
          </span>
        </Answer>
      ) : (
        asks.length === 0 &&
        !marked &&
        reviews === 0 &&
        flagged === 0 && (
          <Answer>
            <span className="text-muted-foreground">Nothing needed</span>
          </Answer>
        )
      )}
    </AnswerRow>
  );
}

/** The goal's recorded checks, most pressing first, each with what it left behind to look at. */
export function GoalChecks({ brief }: Pick<GoalAnswersProps, "brief">) {
  return (
    <ul aria-label="Checks">
      {brief.checks.map((check) => {
        const detail = goalCheckDetail(check, true);
        const tested = goalTestedElsewhere(check);
        return (
          <li key={check.id} className="flex min-w-0 items-start gap-2 py-1">
            <span className="flex h-5 items-center">
              <CheckMark status={check.status} active={brief.active} />
            </span>
            <span className="min-w-0 flex-1 wrap-anywhere">
              {check.title}
              {tested && (
                <span className="text-muted-foreground">
                  {" · tested on "}
                  <code>{goalRevisionLabel(tested)}</code>
                </span>
              )}
              {detail && <span className="text-muted-foreground"> · {detail}</span>}
            </span>
            <CheckEvidenceLink check={check} />
            <GoalAge at={check.recordedAt} />
          </li>
        );
      })}
    </ul>
  );
}

interface GoalAnswersProps {
  readonly row: InitiativeGoalRow;
  readonly brief: GoalBrief;
  readonly environmentId: EnvironmentId;
  /** Passages flagged for the user; left out where the host shows them itself. */
  readonly flagged?: number;
  /** Opens a section of the goal's More; absent where the host has none. */
  readonly onOpenMore?: ((section: "note" | "flagged") => void) | undefined;
  /** Absent when the user cannot change the goal. */
  readonly onClearMark?: (() => void) | undefined;
  /** Lists every ask, where there is room for them. */
  readonly everyAsk?: boolean;
  /** Says nothing at all while nothing waits for the user. */
  readonly onlyWaiting?: boolean;
}

/** An opened goal in two answers: what is happening and what it needs from you. */
export function GoalAnswers(props: GoalAnswersProps) {
  const { brief } = props;
  const { now, ran, note, threads } = brief;
  const { onOpenMore } = props;
  const wholeNote = note?.partial && onOpenMore && (
    <>
      {" "}
      <button
        type="button"
        aria-label="More of this note"
        className="cursor-pointer rounded-sm text-muted-foreground underline decoration-border underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => onOpenMore("note")}
      >
        more
      </button>
    </>
  );
  return (
    <dl className="m-0 space-y-2">
      <AnswerRow label={brief.closed ? "Result" : "Now"}>
        <Answer end={now?.at && <GoalAge at={now.at} />}>
          {now && (
            <span className={cn("block", now.quiet ? "text-muted-foreground" : "text-foreground")}>
              {now.text}
            </span>
          )}
          {/* A current note leads; one that later work overtook follows that work. */}
          {note && !note.last && (
            <span className="block text-foreground">
              {note.text}
              {wholeNote} <GoalAge at={note.at} />
            </span>
          )}
          <RunningThreads threads={threads} />
          {ran && (
            <span className="block text-muted-foreground">
              <ThreadOpenLink
                className="text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
                thread={ran.thread}
              >
                <ThreadSymbol thread={ran.thread} className={NAME_SYMBOL} />
                {ran.title}
              </ThreadOpenLink>{" "}
              <span className={cn(ran.failed && "text-destructive-foreground")}>{ran.label}</span>{" "}
              <GoalAge at={ran.at} />
            </span>
          )}
          {note?.last && (
            <span className="block text-muted-foreground">
              Last note <GoalAge at={note.at} />:{" "}
              <span className={cn(!note.overtaken && "text-foreground")}>{note.text}</span>
              {wholeNote}
            </span>
          )}
        </Answer>
      </AnswerRow>
      {(!brief.closed || brief.asks.length > 0 || openReviewsOf(props.row.goal).length > 0) && (
        <GoalYou {...props} />
      )}
    </dl>
  );
}
