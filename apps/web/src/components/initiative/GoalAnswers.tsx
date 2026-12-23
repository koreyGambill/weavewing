import type { EnvironmentId, GoalCheck } from "@weave/contracts";
import {
  GOAL_ASK_ACTION,
  GOAL_BRIEF_STATUS_LABEL,
  goalAskDetail,
  goalCheckDetail,
  goalLeadingChecks,
  goalProofLabel,
  type GoalAsk,
  type GoalBrief,
  type GoalBriefStatus,
} from "@weave/client-runtime/goal-brief";
import { assignmentStateLabel } from "@weave/client-runtime/goal-runtime";
import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
  CircleMinusIcon,
  CirclePauseIcon,
  CircleQuestionMarkIcon,
  MinusIcon,
  OctagonXIcon,
  XIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { RelativeTime } from "../RelativeTime";
import { ThreadOpenLink, useOpenThread } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { LiveElapsed } from "./GoalAssignments";
import { useGoalDoubts, useOpenGoalRequest } from "./GoalRequestList";

const STATUS_ICON = {
  "needs you": { icon: CircleQuestionMarkIcon, tone: "text-warning" },
  blocked: { icon: OctagonXIcon, tone: "text-destructive" },
  paused: { icon: CirclePauseIcon, tone: "text-muted-foreground" },
  open: { icon: CircleDashedIcon, tone: "text-muted-foreground" },
  done: { icon: CircleCheckIcon, tone: "text-success" },
  dropped: { icon: CircleMinusIcon, tone: "text-muted-foreground" },
} as const;

/** An opened goal's one status, told apart by shape as well as color. */
export function GoalStatusMark({ status }: { status: GoalBriefStatus }) {
  const label = GOAL_BRIEF_STATUS_LABEL[status];
  if (status === "working")
    return (
      <span className="inline-flex shrink-0 text-info">
        <Spinner size="sm" aria-label={label} />
      </span>
    );
  const { icon: Icon, tone } = STATUS_ICON[status];
  return <Icon role="img" aria-label={label} className={cn("size-3.5 shrink-0", tone)} />;
}

const CHECK_ICON = {
  passed: { label: "Passed", icon: CheckIcon, tone: "text-success" },
  failed: { label: "Failed", icon: XIcon, tone: "text-destructive" },
  pending: { label: "Not checked yet", icon: CircleIcon, tone: "text-muted-foreground" },
  waived: { label: "Waived", icon: MinusIcon, tone: "text-muted-foreground" },
  skipped: { label: "Skipped", icon: MinusIcon, tone: "text-muted-foreground" },
} as const;

function CheckMark({ status }: { status: GoalCheck["status"] }) {
  if (status === "running")
    return (
      <span className="inline-flex shrink-0 text-info">
        <Spinner size="xs" aria-label="Being checked" />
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
      <TooltipPopup>{new Date(at).toLocaleString()}</TooltipPopup>
    </Tooltip>
  );
}

/** What a check leaves behind to look at: its commit, a link, or nothing. */
export function CheckEvidenceLink({ check }: { check: GoalCheck }) {
  const { revision, url } = check;
  const commit = revision !== undefined && /^[0-9a-f]{7,64}$/i.test(revision);
  const label = revision === undefined ? "Open" : commit ? revision.slice(0, 7) : revision;
  const look = cn(
    "max-w-32 shrink-0 truncate text-2xs text-muted-foreground",
    commit && "font-mono",
  );
  if (!url) return revision === undefined ? null : <span className={look}>{label}</span>;
  return (
    <a
      className={cn(look, "underline decoration-border underline-offset-2 hover:text-foreground")}
      href={url}
      target="_blank"
      rel="noreferrer"
      aria-label={`${label}, evidence for ${check.title}`}
    >
      {label}
    </a>
  );
}

function useOpenAsk() {
  const openRequest = useOpenGoalRequest();
  const openThread = useOpenThread();
  return (ask: GoalAsk) => {
    if (ask.kind === "question") openRequest(ask.request);
    else openThread(ask.thread);
  };
}

function AskAnswer({ ask }: { ask: GoalAsk }) {
  const open = useOpenAsk();
  const question = ask.kind === "question";
  const { workspace } = useThreadQuestionsWorkspace(question ? ask.thread : null, question);
  const { text, suggestion } = goalAskDetail(ask, workspace?.questions);
  const action = GOAL_ASK_ACTION[ask.kind];
  const from = question ? `${ask.request.ref} · ${ask.request.threadTitle}` : null;
  return (
    <Answer
      end={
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
          <TooltipPopup className="max-w-80 break-words">{from ?? "Opens the thread"}</TooltipPopup>
        </Tooltip>
      }
    >
      <span className="line-clamp-6">
        <span className="font-medium text-foreground">{text}</span>{" "}
        {suggestion && <span className="text-muted-foreground">Suggested: {suggestion} · </span>}
        <GoalAge at={ask.at} />
      </span>
    </Answer>
  );
}

function RunningThreads({ threads }: Pick<GoalBrief, "threads">) {
  const [first] = threads;
  if (!first) return null;
  const rest = threads.length - 1;
  return (
    <span className="text-muted-foreground">
      <ThreadOpenLink
        className="text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
        thread={first.link.thread}
      >
        {first.shell?.title ?? "A thread"}
      </ThreadOpenLink>
      {first.state !== "running" && ` ${assignmentStateLabel(first.state)}`}
      {rest > 0 && ` and ${rest}\u00a0more\u00a0${rest === 1 ? "thread" : "threads"}`}
      {first.at && (
        <span className="whitespace-nowrap tabular-nums">
          {"\u00a0· "}
          <LiveElapsed environmentId={first.link.thread.environmentId} at={first.at} />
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

function AnswerRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3 text-xs leading-5">
      <dt className="w-10 shrink-0 text-muted-foreground">{label}</dt>
      <div className="min-w-0 flex-1 space-y-1.5">{children}</div>
    </div>
  );
}

/** Asks listed before the rest fold behind a count. */
const ASK_LIMIT = 2;

function You({ row, brief, environmentId, flagged, onClearMark }: Omit<GoalAnswersProps, "proof">) {
  const { asks, unexplained, unsure } = brief;
  const [all, setAll] = useState(false);
  const doubts = useGoalDoubts({ environmentId, ...row });
  const hidden = asks.length - ASK_LIMIT;
  const [doubt] = doubts;
  return (
    <AnswerRow label="You">
      {(all ? asks : asks.slice(0, ASK_LIMIT)).map((ask) => (
        <AskAnswer key={ask.id} ask={ask} />
      ))}
      {hidden > 0 && (
        <dd className="-ms-2">
          <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `${hidden} more for you`}
          </Button>
        </dd>
      )}
      {unexplained && (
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
          <span className="text-muted-foreground">
            Marked as needing you, without saying why <GoalAge at={row.goal.statusChangedAt} />
          </span>
        </Answer>
      )}
      {flagged && flagged.count > 0 && (
        <Answer
          end={
            <Button size="xs" variant="ghost" onClick={flagged.onRead}>
              Read
            </Button>
          }
        >
          {flagged.count === 1
            ? "1 passage flagged for you"
            : `${flagged.count} passages flagged for you`}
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
        !unexplained &&
        !flagged?.count && (
          <Answer>
            <span className="text-muted-foreground">Nothing needed</span>
          </Answer>
        )
      )}
    </AnswerRow>
  );
}

function Proof({ row, brief }: Pick<GoalAnswersProps, "row" | "brief">) {
  const { checks, passed, failed, required, closed } = brief;
  const [all, setAll] = useState(false);
  const listId = useId();
  const leading = goalLeadingChecks(brief);
  const expandable =
    checks.length > leading.length ||
    leading.some((check) => goalCheckDetail(check, true) !== goalCheckDetail(check, false));
  const shown = all ? checks : leading;
  const width = (count: number) => ({ width: `${(100 * count) / required}%` });
  const label = (
    <>
      {required > 0 && (
        <span
          aria-hidden
          className="mt-2 flex h-1 w-10 shrink-0 overflow-hidden rounded-full bg-muted"
        >
          <span className="bg-success" style={width(passed)} />
          <span className="bg-destructive" style={width(failed)} />
        </span>
      )}
      <span className={closed && required > 0 ? "text-foreground" : "text-muted-foreground"}>
        {goalProofLabel(brief, row.goal)}
        {expandable && (
          <>
            {"\u00a0"}
            <ChevronDownIcon aria-hidden className={cn("inline size-3", !all && "-rotate-90")} />
          </>
        )}
      </span>
    </>
  );
  return (
    <AnswerRow label="Proof">
      <dd className="space-y-0.5">
        {expandable ? (
          <button
            type="button"
            aria-expanded={all}
            aria-controls={listId}
            className="-mx-1 flex cursor-pointer items-start gap-2 rounded-sm px-1 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setAll(!all)}
          >
            {label}
          </button>
        ) : (
          <span className="flex items-start gap-2">{label}</span>
        )}
        <ul id={listId} aria-label="Checks" className="space-y-0.5 empty:hidden">
          {shown.map((check) => {
            const detail = goalCheckDetail(check, all);
            return (
              <li key={check.id} className="flex min-w-0 items-start gap-1.5">
                <span className="flex h-5 items-center">
                  <CheckMark status={check.status} />
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {check.title}
                  {detail && <span className="text-muted-foreground"> · {detail}</span>}
                </span>
                <CheckEvidenceLink check={check} />
              </li>
            );
          })}
        </ul>
      </dd>
    </AnswerRow>
  );
}

interface GoalAnswersProps {
  readonly row: InitiativeGoalRow;
  readonly brief: GoalBrief;
  readonly environmentId: EnvironmentId;
  /** Passages flagged for the user, and how to read them; absent where the host shows them itself. */
  readonly flagged?: { readonly count: number; readonly onRead: () => void } | undefined;
  /** Absent when the user cannot change the goal. */
  readonly onClearMark?: (() => void) | undefined;
  /** False where the host shows the goal's checks itself. */
  readonly proof?: boolean;
}

/** An opened goal in three answers: what is happening, what it needs from you, what proves it. */
export function GoalAnswers({ proof = true, ...props }: GoalAnswersProps) {
  const { brief } = props;
  const { now, earlier, threads } = brief;
  if (proof && brief.blank && !props.flagged?.count)
    return (
      <p className="text-xs leading-5 text-muted-foreground">No note, checks or questions yet</p>
    );
  return (
    <dl className="m-0 space-y-2">
      <AnswerRow label={brief.closed ? "Result" : "Now"}>
        <Answer end={now?.at && <GoalAge at={now.at} />}>
          {now && (
            <span
              className={cn(
                "line-clamp-4",
                now.quiet ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {now.text}
            </span>
          )}
          <RunningThreads threads={threads} />
          {earlier && (
            <span className="line-clamp-2 text-muted-foreground">
              Last note <GoalAge at={earlier.at} />: {earlier.text}
            </span>
          )}
        </Answer>
      </AnswerRow>
      {!brief.closed && <You {...props} />}
      {proof && <Proof {...props} />}
    </dl>
  );
}
