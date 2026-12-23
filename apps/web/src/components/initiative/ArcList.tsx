import {
  goalAskDetail,
  goalsAsks,
  goalWorkStatus,
  goalWorkStatusText,
  type GoalAsk,
} from "@weave/client-runtime/goal-brief";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import {
  goalFinished,
  goalLinkedThreads,
  goalReason,
  visibleGoalRows,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { WORK_STATUS, type WorkStatus } from "@weave/client-runtime/work-status";
import { ChevronDownIcon } from "lucide-react";
import { memo, useId, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { SidebarNeedLine } from "../sidebar/SidebarArcs";
import { SidebarArcMark } from "../sidebar/SidebarHeadingMarks";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkStatusMark } from "../WorkStatusMark";
import { arcOwnAsks, arcProgress } from "./arcPage.logic";
import type { InitiativeSection } from "./initiativeBrowser.logic";
import { useLinkedThreadFamilies } from "./state";

/** Names a row in the list, for focus: an arc's own, or a line under it. */
export const arcRowId = (arc: string, line = "") => `${arc}${line && ` ${line}`}`;

/** Marks a folded arc shows, most pressing first. Open and finished goals say nothing there. */
const FOLDED_MARKS: readonly WorkStatus[] = [
  "needs you",
  "blocked",
  "working",
  "waiting",
  "paused",
];

const INDENT_REM = 1.625;
/** Deeper goals keep this indent, so names stay readable in a narrow panel. */
const MAX_INDENT_DEPTH = 3;

/** One arc and, while it is open, its goals in the order they are recorded in. */
export const ArcBranch = memo(function ArcBranch({
  section,
  open,
  matching,
  selected,
  tabRow,
  threads,
  scope,
  onArc,
  onFold,
  onGoal,
  onSummary,
  onFocusRow,
}: {
  section: InitiativeSection;
  open: boolean;
  /** The goals a search found, finished ones among them; null while nothing is searched. */
  matching: ReadonlySet<string> | null;
  /** What the other side shows of this arc: `arc` for itself, or a goal by its id. */
  selected: string | null;
  /** The row Tab reaches, when it is one of these. */
  tabRow: string | null;
  threads: readonly EnvironmentThreadShell[];
  scope: GoalRequestScope;
  onArc: (section: InitiativeSection) => void;
  onFold: (section: InitiativeSection, open: boolean) => void;
  onGoal: (section: InitiativeSection, goalId: string) => void;
  onSummary: (section: InitiativeSection) => void;
  onFocusRow: (row: string) => void;
}) {
  const { key, initiative, rows, projection, closed, environmentLabel } = section;
  const [finishedShown, setFinishedShown] = useState(false);
  useLinkedThreadFamilies(
    open ? goalLinkedThreads(projection, initiative) : [],
    threads,
    scope.live,
  );
  const context = { threads, live: scope.live };
  const lines = rows.map((row) => ({ row, status: goalWorkStatus(row, context) }));
  const own = arcOwnAsks(section, threads, scope);
  const progress = arcProgress(rows);
  const finished = rows.filter(({ goal }) => goalFinished(goal.status));
  const allFinished = finished.length === rows.length;
  const visible =
    matching ??
    new Set<string>(
      visibleGoalRows(rows, finishedShown || allFinished).map(({ row }) => row.goal.id),
    );
  const count = (status: WorkStatus) =>
    lines.filter((line) => line.status === status).length +
    (status === "needs you" && own.length > 0 ? 1 : 0);
  const rowProps = (line = "") => {
    const id = arcRowId(key, line);
    return { id, arc: key, tabbable: tabRow === id, onFocusRow };
  };
  const marks = FOLDED_MARKS.flatMap((status) => {
    const total = count(status);
    const word = WORK_STATUS[status].word.toLowerCase();
    const text = status === "needs you" && total > 1 ? `${total} need you` : `${total} ${word}`;
    return total > 0 ? [{ status, total, text }] : [];
  });
  return (
    <div role="presentation" className={cn(open && "pb-2")}>
      <Row
        {...rowProps()}
        level={1}
        expanded={open}
        selected={selected === "arc"}
        label={[
          initiative.name,
          environmentLabel && `on ${environmentLabel}`,
          progress.text,
          ...(open ? [] : marks.map(({ text }) => text)),
        ]
          .filter(Boolean)
          .join(", ")}
        onPress={() => onArc(section)}
        note={open && own.length > 0 && <AskNote asks={own} />}
      >
        <span className="flex h-5 items-center">
          <SidebarArcMark goals={progress} onClick={() => {}} />
        </span>
        <span className="min-w-0 flex-1">
          <Clip
            text={initiative.name}
            className={cn("line-clamp-2 font-semibold", closed && "text-muted-foreground")}
          />
          {environmentLabel && (
            <span className="block truncate text-2xs text-muted-foreground">
              {environmentLabel}
            </span>
          )}
        </span>
        {!open && marks.length > 0 && (
          <span className="flex h-5 shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
            {marks.map(({ status, total, text }) => (
              <span key={status} className="flex items-center gap-1">
                <WorkStatusMark status={status} text={text} />
                {total > 1 && total}
              </span>
            ))}
          </span>
        )}
        {/* For the pointer; the row itself folds with the keyboard. */}
        <span
          aria-hidden
          data-fold
          className="flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            onFold(section, !open);
          }}
        >
          <ChevronDownIcon className={cn("size-3.5", !open && "-rotate-90")} />
        </span>
      </Row>
      {open &&
        lines.map(({ row, status }) => {
          const { goal } = row;
          if (!visible.has(goal.id) && goal.id !== selected) return null;
          return (
            <GoalLine
              key={goal.id}
              {...rowProps(goal.id)}
              {...{ row, status }}
              asks={status === "needs you" ? goalsAsks([row], context) : []}
              selected={goal.id === selected}
              onPress={() => onGoal(section, goal.id)}
            />
          );
        })}
      {open && rows.length === 0 && (
        <QuietRow
          {...rowProps("summary")}
          label={`About ${initiative.name}, no goals yet`}
          onPress={() => onSummary(section)}
        >
          No goals yet
        </QuietRow>
      )}
      {open && finished.length > 0 && !allFinished && matching === null && (
        <QuietRow
          {...rowProps("finished")}
          label={`${finishedShown ? "Hide" : "Show"} ${finished.length} finished`}
          onPress={() => setFinishedShown(!finishedShown)}
        >
          {finishedShown ? "Hide finished" : `${finished.length} finished`}
        </QuietRow>
      )}
      {open && rows.length > 0 && (
        // Beside the list, choosing the arc shows this; where one side fits, unfolding it does not.
        <div role="presentation" className="@min-[44rem]/arcs:hidden">
          <QuietRow
            {...rowProps("summary")}
            label={`About ${initiative.name}`}
            onPress={() => onSummary(section)}
          >
            About this arc
          </QuietRow>
        </div>
      )}
    </div>
  );
});

function GoalLine({
  row,
  status,
  asks,
  ...rowProps
}: Pick<RowProps, "id" | "arc" | "tabbable" | "selected" | "onFocusRow" | "onPress"> & {
  row: InitiativeGoalRow;
  status: WorkStatus;
  asks: readonly GoalAsk[];
}) {
  const { goal, depth } = row;
  const reason = status === "blocked" || status === "paused" ? goalReason(goal)?.reason : undefined;
  const text = goalWorkStatusText(row, status);
  return (
    <Row
      {...rowProps}
      level={depth + 2}
      label={`${goal.name}, ${WORK_STATUS[status].word.toLowerCase()}`}
      note={
        status === "needs you" ? (
          <AskNote asks={asks} />
        ) : (
          reason && (
            <Clip
              text={reason}
              className="block truncate text-xs leading-4 text-muted-foreground"
            />
          )
        )
      }
    >
      <span className="flex h-5 items-center">
        <WorkStatusMark status={status} text={text} />
      </span>
      <Clip
        text={goal.name}
        className={cn(
          "line-clamp-2 min-w-0 flex-1",
          goalFinished(goal.status) && "text-muted-foreground",
        )}
      />
    </Row>
  );
}

/** What a goal or an arc asks, as a thread's row in the sidebar says it. */
function AskNote({ asks: [ask, ...rest] }: { asks: readonly GoalAsk[] }) {
  const question = ask?.kind === "question";
  // The list holds a question's first words; its thread holds the rest.
  const { workspace } = useThreadQuestionsWorkspace(question ? ask.thread : null, question);
  const text = ask
    ? goalAskDetail(ask, workspace?.questions).text
    : "Marked as needing you, without saying why";
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex min-w-0" />}>
        <SidebarNeedLine need={{ tone: "ask", text, more: rest.length }} />
      </TooltipTrigger>
      <TooltipPopup className="max-w-80 break-words">{text}</TooltipPopup>
    </Tooltip>
  );
}

function QuietRow({
  label,
  children,
  ...rowProps
}: Pick<RowProps, "id" | "arc" | "tabbable" | "onFocusRow" | "onPress"> & {
  label: string;
  children: string;
}) {
  return (
    <Row {...rowProps} level={2} selected={false} label={label}>
      <span className="ps-6 text-xs leading-5 text-muted-foreground">{children}</span>
    </Row>
  );
}

interface RowProps {
  readonly id: string;
  readonly arc: string;
  readonly level: number;
  readonly label: string;
  readonly selected: boolean;
  readonly tabbable: boolean;
  /** Absent on a row that holds nothing. */
  readonly expanded?: boolean;
  /** A line under the name, which describes the row. */
  readonly note?: ReactNode;
  readonly onFocusRow: (row: string) => void;
  readonly onPress: () => void;
  readonly children: ReactNode;
}

/** Brings a row that something else chose, such as a link, into view. */
const intoView = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

function Row({
  id,
  arc,
  level,
  label,
  selected,
  tabbable,
  expanded,
  note,
  onFocusRow,
  onPress,
  children,
}: RowProps) {
  const noteId = useId();
  const depth = Math.min(level - 2, MAX_INDENT_DEPTH);
  return (
    <div
      ref={selected ? intoView : undefined}
      role="treeitem"
      data-row={id}
      data-arc={arc}
      aria-level={level}
      aria-label={label}
      aria-describedby={note ? noteId : undefined}
      aria-selected={selected}
      aria-expanded={expanded}
      tabIndex={tabbable ? 0 : -1}
      onFocus={() => onFocusRow(id)}
      onClick={onPress}
      className={cn(
        "cursor-pointer rounded-lg py-1.5 pe-2 ps-2.5 text-sm leading-5 outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:py-3",
        // The fill marks what stands beside the list, so it leaves with that side.
        selected ? "hover:bg-accent @min-[44rem]/arcs:bg-primary/12" : "hover:bg-accent",
      )}
      style={level > 1 ? { paddingInlineStart: `${2.25 + depth * INDENT_REM}rem` } : undefined}
    >
      <div className="flex items-start gap-2.5">{children}</div>
      {note && (
        <div id={noteId} className={cn("min-w-0", level > 1 ? "ps-6" : "ps-6.5")}>
          {note}
        </div>
      )}
    </div>
  );
}

/** Text that may be cut short, with all of it on hover. */
function Clip({ text, className }: { text: string; className: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={cn("wrap-anywhere", className)} />}>
        {text}
      </TooltipTrigger>
      <TooltipPopup side="bottom" className="max-w-80 break-words">
        {text}
      </TooltipPopup>
    </Tooltip>
  );
}
