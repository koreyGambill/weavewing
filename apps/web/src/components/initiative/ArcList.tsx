import { useAtomValue } from "@effect/atom-react";
import { goalAskDetail, type GoalAsk } from "@weave/client-runtime/goal-brief";
import { goalFinished } from "@weave/client-runtime/goals";
import { WORK_STATUS, type WorkStatus } from "@weave/client-runtime/work-status";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { memo, useId, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { SidebarNeedLine } from "../sidebar/SidebarArcs";
import { SidebarArcMark } from "../sidebar/SidebarHeadingMarks";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkStatusMark } from "../WorkStatusMark";
import { latestArcChanges } from "./arcChanges.logic";
import { arcProgress } from "./arcPage.logic";
import {
  arcAskCount,
  listedGoals,
  type ArcLine,
  type ArcView,
  type GoalNote,
} from "./arcView.logic";
import { GoalAge } from "./GoalAnswers";
import type { InitiativeSection } from "./initiativeBrowser.logic";
import { groupTimeline } from "./state";

/** Names a row in the list, for focus: an arc's own, or a line under it. */
export const arcRowId = (arc: string, line = "") => `${arc}${line && ` ${line}`}`;

/** Marks a folded arc counts goals by, most pressing first. Questions are counted apart. */
const FOLDED_MARKS: readonly WorkStatus[] = ["blocked", "working", "waiting", "paused"];

const INDENT_REM = 1.625;
/** Deeper goals keep this indent, so names stay readable in a narrow panel. */
const MAX_INDENT_DEPTH = 3;

interface Mark {
  readonly status: WorkStatus;
  readonly count: string;
  readonly text: string;
}

function askMark(count: number, unsure: boolean): Mark {
  const number = `${count}${unsure ? "+" : ""}`;
  return {
    status: "needs you",
    count: count > 1 || unsure ? number : "",
    text: `${unsure ? "at least " : ""}${count} waiting for you`,
  };
}

/** One arc and, while it is open, its goals in the order they are recorded in. */
export const ArcBranch = memo(function ArcBranch({
  view,
  open,
  matching,
  finishedShown,
  digest,
  selected,
  tabRow,
  onArc,
  onFold,
  onGoal,
  onSummary,
  onFinished,
  onFocusRow,
}: {
  view: ArcView;
  open: boolean;
  /** The goals a search found, finished ones among them; null while nothing is searched. */
  matching: ReadonlySet<string> | null;
  finishedShown: boolean;
  /** Sums the arc up under its name, where no other side does. */
  digest: boolean;
  /** What the other side shows of this arc: `arc` for itself, or a goal by its id. */
  selected: string | null;
  /** The row Tab reaches, when it is one of these. */
  tabRow: string | null;
  onArc: (section: InitiativeSection) => void;
  onFold: (section: InitiativeSection, open: boolean) => void;
  onGoal: (section: InitiativeSection, goalId: string) => void;
  onSummary: (section: InitiativeSection) => void;
  onFinished: (section: InitiativeSection, shown: boolean) => void;
  onFocusRow: (row: string) => void;
}) {
  const { section, lines, own, unsure } = view;
  const { key, initiative, rows, closed, environmentLabel } = section;
  const progress = arcProgress(rows);
  const finished = rows.filter(({ goal }) => goalFinished(goal.status)).length;
  const listed = listedGoals(view, { matching, finishedShown, selected });
  const asks = arcAskCount(view);
  const hidesAsk = lines.some(({ row, note }) => note?.kind === "ask" && !listed.has(row.goal.id));
  const marks: Mark[] = [
    ...(asks > 0 && (!open || hidesAsk) ? [askMark(asks, unsure)] : []),
    ...(open ? [] : FOLDED_MARKS).flatMap((status): Mark[] => {
      const total = lines.filter((line) => line.status === status).length;
      const text = `${total} ${WORK_STATUS[status].word.toLowerCase()}`;
      return total > 0 ? [{ status, count: total > 1 ? String(total) : "", text }] : [];
    }),
  ];
  // With nothing known to wait, an arc must not look clear when that cannot be known.
  const doubt = asks === 0 && unsure && !open;
  const rowProps = (line = "") => {
    const id = arcRowId(key, line);
    return { id, arc: key, tabbable: tabRow === id, onFocusRow };
  };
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
          ...marks.map(({ text }) => text),
          doubt && "questions may be missing",
        ]
          .filter(Boolean)
          .join(", ")}
        onPress={() => onArc(section)}
        note={open && own.length > 0 && <NoteLine note={{ kind: "ask", asks: own }} />}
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
        {doubt && (
          <Tooltip>
            <TooltipTrigger
              render={<span className="shrink-0 text-2xs leading-5 text-muted-foreground" />}
            >
              can't check all
            </TooltipTrigger>
            <TooltipPopup>
              Some threads here can't be checked, so questions may be missing.
            </TooltipPopup>
          </Tooltip>
        )}
        {marks.length > 0 && (
          <span className="flex h-5 shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
            {marks.map(({ status, count, text }) => (
              <span key={status} className="flex items-center gap-1">
                <WorkStatusMark status={status} text={text} />
                {count}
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
      {open && digest && (
        <Row
          {...rowProps("summary")}
          level={2}
          selected={false}
          follows={selected === "arc"}
          label={`About ${initiative.name}`}
          onPress={() => onSummary(section)}
        >
          <ArcDigest view={view} progress={progress.text} />
        </Row>
      )}
      {open &&
        lines.map((line) => {
          const { goal } = line.row;
          return (
            listed.has(goal.id) && (
              <GoalLine
                key={goal.id}
                {...rowProps(goal.id)}
                {...line}
                selected={goal.id === selected}
                onPress={() => onGoal(section, goal.id)}
              />
            )
          );
        })}
      {open && rows.length === 0 && !digest && (
        <QuietRow
          {...rowProps("summary")}
          label={`About ${initiative.name}, no goals yet`}
          onPress={() => onSummary(section)}
        >
          No goals yet
        </QuietRow>
      )}
      {open && finished > 0 && finished < rows.length && matching === null && (
        <QuietRow
          {...rowProps("finished")}
          label={`${finishedShown ? "Hide" : "Show"} ${finished} finished`}
          onPress={() => onFinished(section, !finishedShown)}
        >
          {finishedShown ? "Hide finished" : `${finished} finished`}
        </QuietRow>
      )}
    </div>
  );
});

/** An arc's aim, how far it is and what happened last, in three lines that open the whole of it. */
function ArcDigest({ view, progress }: { view: ArcView; progress: string }) {
  const { initiative, rows, environmentId } = view.section;
  const canRead = useAtomValue(groupTimeline.permissionAtom(environmentId));
  const { data } = useEnvironmentQuery(
    canRead
      ? groupTimeline({ environmentId, input: { initiativeId: initiative.id, limit: 100 } })
      : null,
  );
  const [latest] = latestArcChanges(
    data?.entries ?? [],
    [initiative, ...rows.map(({ goal }) => goal)],
    1,
  );
  const unsure = view.unsure || (view.unloaded && !view.section.closed);
  return (
    <span className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
      {initiative.notes.trim() !== "" && (
        <span className="line-clamp-2 wrap-anywhere">{initiative.notes}</span>
      )}
      <span className="flex items-center justify-between gap-2">
        <span className="inline-block first-letter:uppercase">{progress}</span>
        <span className="flex shrink-0 items-center font-medium text-foreground">
          Summary
          <ChevronRightIcon aria-hidden className="size-3.5" />
        </span>
      </span>
      {/* It holds its line while the changes load, so the goals below stay where they are. */}
      <span className="flex min-h-5 items-baseline gap-1.5">
        {latest && (
          <>
            <span className="min-w-0 truncate">
              {latest.lead}
              {latest.group.kind === "goal" && `: ${latest.group.name}`}
            </span>
            <GoalAge at={latest.at} />
          </>
        )}
      </span>
      {unsure && (
        <span className="block">
          Some threads here can't be checked, so questions may be missing.
        </span>
      )}
    </span>
  );
}

function GoalLine({
  row,
  status,
  statusText,
  note,
  ...rowProps
}: ArcLine & Pick<RowProps, "id" | "arc" | "tabbable" | "selected" | "onFocusRow" | "onPress">) {
  const { goal, depth } = row;
  return (
    <Row
      {...rowProps}
      level={depth + 2}
      label={`${goal.name}, ${WORK_STATUS[status].word.toLowerCase()}`}
      note={note && <NoteLine note={note} />}
    >
      <span className="flex h-5 items-center">
        <WorkStatusMark status={status} text={statusText} />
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

/** What sets a goal or an arc apart, as a thread's row in the sidebar says it. */
function NoteLine({ note }: { note: GoalNote }) {
  if (note.kind === "ask") return <AskNote asks={note.asks} />;
  if (note.kind === "failed")
    return (
      <ToldLine text={`Check failed: ${note.text}`}>
        <SidebarNeedLine
          need={{ tone: "fail", text: `Check failed: ${note.text}`, more: note.more }}
        />
      </ToldLine>
    );
  return (
    <Clip text={note.text} className="block truncate text-xs leading-4 text-muted-foreground" />
  );
}

function AskNote({ asks: [ask, ...rest] }: { asks: readonly GoalAsk[] }) {
  const question = ask?.kind === "question";
  // The list holds a question's first words; its thread holds the rest.
  const { workspace } = useThreadQuestionsWorkspace(question ? ask.thread : null, question);
  const text = ask
    ? goalAskDetail(ask, workspace?.questions).text
    : "Marked as needing you, without saying why";
  return (
    <ToldLine text={text}>
      <SidebarNeedLine need={{ tone: "ask", text, more: rest.length }} />
    </ToldLine>
  );
}

function ToldLine({ text, children }: { text: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex min-w-0" />}>{children}</TooltipTrigger>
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
  /** Comes into view with the row it belongs to. */
  readonly follows?: boolean;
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
  follows = false,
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
      ref={selected || follows ? intoView : undefined}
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
