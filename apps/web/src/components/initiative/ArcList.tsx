import { useAtomValue } from "@effect/atom-react";
import { goalAskDetail, type GoalAsk } from "@weave/client-runtime/goal-brief";
import { goalSettled, goalStale } from "@weave/client-runtime/goals";
import type { EnvironmentId } from "@weave/contracts";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { WORK_STATUS } from "@weave/client-runtime/work-status";
import { ChevronDownIcon, ChevronRightIcon, ClockIcon } from "lucide-react";
import { memo, useId, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { useNowMinute } from "../../hooks/useNowMinute";
import { ArcMarks, ArcName, SidebarNeedLine } from "../sidebar/SidebarArcs";
import { arcNeedsText } from "../sidebar/sidebarArcs.logic";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkStatusMark } from "../WorkStatusMark";
import { latestArcChanges } from "./arcChanges.logic";
import { arcProgress } from "./arcPage.logic";
import { listedGoals, type ArcLine, type ArcView, type GoalNote } from "./arcView.logic";
import { GoalAge, useOpenAsk } from "./GoalAnswers";
import type { FoundReason, InitiativeSection } from "./initiativeBrowser.logic";
import { openReviewsOf } from "./goalReviews";
import { ReviewMark, reviewsLabel } from "./ReviewMark";
import { groupTimeline } from "./state";

/** Names a row in the list, for focus: an arc's own, or a line under it. */
export const arcRowId = (arc: string, line = "") => `${arc}${line && ` ${line}`}`;

const INDENT_REM = 1.625;
/** Deeper goals keep this indent, so names stay readable in a narrow panel. */
const MAX_INDENT_DEPTH = 3;

/** A row's own press reaches it through its marks. */
const passOn = () => {};

/** One arc and, while it is open, its goals in the order they are recorded in. */
export const ArcBranch = memo(function ArcBranch({
  view,
  computer,
  open,
  matching,
  finishedShown,
  digest,
  detailed,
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
  /** Its computer in as few letters as tell it apart; absent while there is one. */
  computer: string | undefined;
  open: boolean;
  /** The goals a search found, finished ones among them, and why; null while nothing is searched. */
  matching: {
    readonly goals: ReadonlySet<string>;
    readonly reasons: ReadonlyMap<string, FoundReason>;
  } | null;
  finishedShown: boolean;
  /** Sums the arc up under its name, where no other side does. */
  digest: boolean;
  /** Reads its questions in full. A search shows those it finds by their first words. */
  detailed: boolean;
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
  const { key, initiative, rows, environmentLabel } = section;
  const progress = arcProgress(rows);
  const finished = rows.filter(({ goal }) => goalSettled(goal)).length;
  const listed = listedGoals(view, {
    matching: matching?.goals ?? null,
    finishedShown,
    selected,
  });
  const { needsYou: asks, blocked, stop } = view;
  const asksText = `${unsure ? "at least " : ""}${arcNeedsText(asks)}`;
  const standing = [
    asks > 0 && asksText,
    blocked > 0 && `${blocked} blocked`,
    stop !== null && stop.text,
    progress.text,
  ].filter((text) => text !== false);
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
          ...standing,
          doubt && "questions may be missing",
        ]
          .filter(Boolean)
          .join(", ")}
        onPress={() => onArc(section)}
        note={
          open && own.length > 0 ? (
            <NoteLine note={{ kind: "ask", asks: own, need: null }} detailed={detailed} />
          ) : (
            stop && <NoteLine note={{ kind: "halted", text: stop.text }} detailed={detailed} />
          )
        }
      >
        <Tooltip>
          <TooltipTrigger render={<span className="flex min-w-0" />}>
            <ArcName>{initiative.name}</ArcName>
          </TooltipTrigger>
          <TooltipPopup side="bottom" className="max-w-80 break-words">
            <p className="font-medium">{initiative.name}</p>
            {environmentLabel && <p>On {environmentLabel}</p>}
          </TooltipPopup>
        </Tooltip>
        {/* Only what the arc's name leaves free. One that does not fit wraps out of sight whole. */}
        <span className="flex h-6 min-w-0 flex-1 basis-0 flex-wrap overflow-hidden text-2xs leading-6 text-muted-foreground">
          <span className="h-6 w-0" />
          <span className="whitespace-nowrap">{computer}</span>
        </span>
        {doubt && (
          <Tooltip>
            <TooltipTrigger
              render={<span className="shrink-0 text-2xs leading-6 text-muted-foreground" />}
            >
              can't check all
            </TooltipTrigger>
            <TooltipPopup>
              Some threads here can't be checked, so questions may be missing.
            </TooltipPopup>
          </Tooltip>
        )}
        <span className="flex h-6 min-w-0 shrink-0 items-center gap-1.5">
          <ReviewMark
            environmentId={section.environmentId}
            goals={rows.map(({ goal }) => goal)}
            arcId={initiative.id}
          />
          <ArcMarks
            needsYou={asks}
            atLeast={unsure && asks > 0}
            needsYouText={asksText}
            blocked={blocked}
            stopped={stop?.text}
            goals={progress}
            // The ring itself says that there are no goals yet.
            status={progress.total > 0 ? standing : standing.slice(0, -1)}
            onClick={passOn}
          />
        </span>
        {/* For the pointer; the row itself folds with the keyboard. */}
        <span
          aria-hidden
          data-fold
          className="flex h-6 w-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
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
                found={matching?.reasons.get(goal.id)}
                environmentId={section.environmentId}
                detailed={detailed}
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
  const { data, error, refresh } = useEnvironmentQuery(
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
        {!latest && error !== null && (
          <>
            <span>Could not load the latest change.</span>
            <Button
              size="micro"
              variant="ghost-muted"
              onClick={(event) => {
                event.stopPropagation();
                refresh();
              }}
            >
              Retry
            </Button>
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

/** A goal found by its evidence, listed apart from its arc, which it names. */
export function EvidenceLine({
  line,
  found,
  arcName,
  ...props
}: { line: ArcLine; found: string; arcName: string; environmentId: EnvironmentId } & Pick<
  RowProps,
  "id" | "arc" | "tabbable" | "selected" | "onFocusRow" | "onPress"
>) {
  return (
    <GoalLine
      {...props}
      {...line}
      row={{ ...line.row, depth: 0 }}
      note={null}
      found={{ line: found, text: found }}
      arcName={arcName}
      detailed={false}
    />
  );
}

function GoalLine({
  environmentId,
  row,
  status,
  statusText,
  note,
  found,
  arcName,
  detailed,
  ...rowProps
}: ArcLine & {
  environmentId: EnvironmentId;
  detailed: boolean;
  /** What a search found that nothing else in the row shows. */
  found?: FoundReason | undefined;
  /** Named where the goal does not stand under its arc. */
  arcName?: string;
} & Pick<RowProps, "id" | "arc" | "tabbable" | "selected" | "onFocusRow" | "onPress">) {
  const { goal, depth } = row;
  const stale = goalStale(goal, row.activityAt, minuteTickMs(useNowMinute()));
  const shown = note?.kind === "halted" || note?.kind === "failed" ? note.text : null;
  const reason = found && found.text !== shown ? found : null;
  return (
    <Row
      {...rowProps}
      level={depth + 2}
      label={[
        goal.name,
        ...(arcName === undefined ? [] : [`in ${arcName}`]),
        WORK_STATUS[status].word.toLowerCase(),
        ...(stale ? ["stale"] : []),
        ...(openReviewsOf(goal).length > 0 ? [reviewsLabel(openReviewsOf(goal).length)] : []),
      ].join(", ")}
      note={
        (note || reason) && (
          <>
            {note && <NoteLine note={note} detailed={detailed} />}
            {reason && <QuietLine text={reason.line} />}
          </>
        )
      }
    >
      <span className="flex h-5 items-center">
        <WorkStatusMark status={status} text={statusText} />
      </span>
      <Clip
        text={goal.name}
        className={cn("line-clamp-2 min-w-0 flex-1", goalSettled(goal) && "text-muted-foreground")}
      />
      {arcName !== undefined && (
        <Clip
          text={arcName}
          className="max-w-2/5 shrink-0 truncate text-2xs leading-5 text-muted-foreground"
        />
      )}
      {stale && (
        <Tooltip>
          <TooltipTrigger
            render={<span className="flex h-5 shrink-0 items-center text-muted-foreground" />}
          >
            <ClockIcon aria-hidden className="size-3" />
          </TooltipTrigger>
          <TooltipPopup className="max-w-80">
            Not confirmed for 24 hours while the arc had activity
          </TooltipPopup>
        </Tooltip>
      )}
      <ReviewMark environmentId={environmentId} goals={[goal]} goalId={goal.id} />
    </Row>
  );
}

/** What sets a goal or an arc apart, as a thread's row in the sidebar says it. */
function NoteLine({ note, detailed }: { note: GoalNote; detailed: boolean }) {
  if (note.kind === "ask") return <AskNote {...note} detailed={detailed} />;
  if (note.kind === "failed")
    return (
      <ToldLine text={`Check failed: ${note.text}`}>
        <SidebarNeedLine
          need={{ tone: "fail", text: `Check failed: ${note.text}`, more: note.more }}
        />
      </ToldLine>
    );
  if (note.kind === "broken")
    return <SidebarNeedLine need={{ tone: "fail", text: "No longer holds", more: 0 }} />;
  return <QuietLine text={note.text} />;
}

function QuietLine({ text }: { text: string }) {
  return <Clip text={text} className="block truncate text-xs leading-4 text-muted-foreground" />;
}

function AskNote({
  asks: [ask, ...rest],
  need,
  detailed,
}: {
  asks: readonly GoalAsk[];
  need: string | null;
  detailed: boolean;
}) {
  const open = useOpenAsk();
  const question = detailed && ask?.kind === "question";
  // The list holds a question's first words; its thread holds the rest.
  const { workspace } = useThreadQuestionsWorkspace(question ? ask.thread : null, question);
  const text = ask
    ? goalAskDetail(ask, workspace?.questions).text
    : (need ?? "Marked as needing you, without saying why");
  return (
    <ToldLine text={text}>
      <SidebarNeedLine
        need={{ tone: "ask", text, more: rest.length }}
        onOpen={ask && (() => open(ask))}
      />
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
      style={level > 1 ? { paddingInlineStart: `${1.25 + depth * INDENT_REM}rem` } : undefined}
    >
      <div className="flex items-start gap-2.5">{children}</div>
      {note && (
        <div id={noteId} className={cn("min-w-0", level > 1 && "ps-6")}>
          {note}
        </div>
      )}
    </div>
  );
}

/** Text that may be cut short, with all of it on hover. */
export function Clip({ text, className }: { text: string; className: string }) {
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
