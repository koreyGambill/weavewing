import { assignmentIsLive } from "@weave/client-runtime/goal-runtime";
import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import {
  GOAL_NEWS_KINDS,
  goalMovedAt,
  goalNews,
  type GoalNews,
  type GoalNewsKind,
} from "@weave/client-runtime/goal-news";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import type { EnvironmentId, GroupId } from "@weave/contracts";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { WorkStatusMark } from "../WorkStatusMark";
import { beginArcVisit, newsSince, rememberArcVisit } from "./arcVisit";
import { GoalAge } from "./GoalAnswers";
import { groupTimeline } from "./state";

const GROUPS: Record<GoalNewsKind, { readonly label: string; readonly status: WorkStatus }> = {
  wrong: { label: "Went wrong", status: "broken" },
  stuck: { label: "Stuck", status: "blocked" },
  works: { label: "Works now", status: "done" },
  progress: { label: "In progress", status: "working" },
  dropped: { label: "Dropped", status: "dropped" },
};
/** For a goal whose newest report says nothing itself: its name stands alone, with this below. */
const PLAIN: Record<GoalNewsKind, string> = {
  wrong: "Something went wrong here",
  stuck: "It cannot go on",
  works: "It works now",
  progress: "There is a new report",
  dropped: "Given up",
};
const SHOWN_AT_FIRST = 3;
const failedAt = ({ assignments }: InitiativeGoalRow) => {
  const members = assignments.filter(({ relation }) => relation === "member");
  if (members.some(({ state }) => assignmentIsLive(state))) return null;
  return (
    members
      .flatMap(({ state, at }) => (state === "failed" && at !== null ? [at] : []))
      .toSorted()
      .at(-1) ?? null
  );
};

/** What happened on an arc since it was last opened on this device: one sentence per goal. */
export function ArcNews({
  environmentId,
  arcId,
  goals,
  blockedAbove,
  onGoal,
  quiet,
}: {
  environmentId: EnvironmentId;
  arcId: GroupId;
  goals: readonly InitiativeGoalRow[];
  /** Goals that a narrow page lists as blocked right above, so it does not call them stuck too. */
  blockedAbove: ReadonlySet<string>;
  onGoal: (goalId: string, report?: number) => void;
  /** The last changes, offered when nothing happened since then or its reports are unknown. */
  quiet: ReactNode;
}) {
  const id = useId();
  const [visit] = useState(() => beginArcVisit(environmentId, arcId, Date.now()));
  const [showsLast, setShowsLast] = useState(false);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const since = newsSince(visit);
  const reportsSince = new Date(since).toISOString();
  const moved = goals.filter(({ goal }) => goalMovedAt(goal) > since);
  // A quiet arc reads nothing.
  const {
    data: page,
    error,
    isPending,
  } = useEnvironmentQuery(
    moved.length > 0
      ? groupTimeline({ environmentId, input: { initiativeId: arcId, reportsSince } })
      : null,
  );
  const loading = moved.length > 0 && page === null && error === null;
  const unread = moved.length > 0 && !loading && page?.reportsSince === undefined;
  const cut =
    !unread &&
    page !== null &&
    (page.reportsSince !== reportsSince || page.nextBeforeSequence !== null);
  const seen = !loading && !unread && !isPending && error === null;
  const newest = Math.max(
    ...goals.flatMap(({ goal }) => [goalMovedAt(goal), Date.parse(goal.createdAt)]),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps in the browser's storage what was on screen, also when the window shows again
  useEffect(() => {
    if (!seen) return;
    const until = Number.isFinite(newest) ? newest : null;
    const remember = () => {
      if (document.visibilityState === "visible")
        rememberArcVisit(environmentId, arcId, { ...visit, until, seenAt: Date.now() });
    };
    remember();
    document.addEventListener("visibilitychange", remember);
    return () => {
      document.removeEventListener("visibilitychange", remember);
      remember();
    };
  }, [environmentId, arcId, visit, seen, newest]);
  const news = goalNews(
    moved.map((row) => ({ goal: row.goal, failedAt: failedAt(row) })),
    page?.entries ?? [],
    since,
  );
  const told = ({ kind, goal }: GoalNews) => kind === "stuck" && blockedAbove.has(goal.id);
  const allTold = news.length > 0 && !loading && !unread && news.every(told);
  const open = ({ goal, sequence }: GoalNews) => onGoal(goal.id, sequence ?? undefined);
  const lastChanges = showsLast ? (
    quiet
  ) : (
    <Button size="xs" variant="ghost-muted" onClick={() => setShowsLast(true)}>
      Show the last changes
    </Button>
  );
  const when = formatDayAwareTimestamp(reportsSince, timestampFormat);
  if (news.length === 0 && !loading && !unread)
    return (
      <section aria-labelledby={id} className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-2">
          <h3 id={id} className="text-sm text-muted-foreground">
            {visit.since === null
              ? "Nothing has happened in the last 24 hours."
              : `Nothing new since ${when}.`}
          </h3>
          {!showsLast && lastChanges}
        </div>
        {showsLast && lastChanges}
      </section>
    );
  return (
    <section
      aria-labelledby={id}
      aria-busy={loading || undefined}
      className={allTold ? "hidden @min-[44rem]/arcs:block" : undefined}
    >
      <h3 id={id} className="pb-2 text-sm font-semibold">
        {visit.since === null ? "In the last 24 hours" : `Since ${when}`}
      </h3>
      {loading ? (
        <p role="status" className="border-t border-border/60 pt-2.5 text-sm text-muted-foreground">
          Reading what happened…
        </p>
      ) : (
        GOAL_NEWS_KINDS.map((kind) => {
          const entries = news.filter((entry) => entry.kind === kind);
          const rest = entries.filter((entry) => !told(entry));
          if (rest.length === entries.length)
            return <NewsGroup key={kind} kind={kind} news={entries} onOpen={open} />;
          return (
            <Fragment key={kind}>
              <div className="hidden @min-[44rem]/arcs:block">
                <NewsGroup kind={kind} news={entries} onOpen={open} />
              </div>
              <div className="@min-[44rem]/arcs:hidden">
                <NewsGroup kind={kind} news={rest} onOpen={open} />
              </div>
            </Fragment>
          );
        })
      )}
      {unread && (
        <div className="space-y-2 pt-2">
          <p role="status" className="text-sm text-muted-foreground">
            Could not read the reports, so only the names of the goals are here.
          </p>
          {lastChanges}
        </div>
      )}
      {cut && <p className="pt-2 text-sm text-muted-foreground">Older news isn't shown.</p>}
    </section>
  );
}

function NewsGroup({
  kind,
  news,
  onOpen,
}: {
  kind: GoalNewsKind;
  news: readonly GoalNews[];
  onOpen: (news: GoalNews) => void;
}) {
  const id = useId();
  const [all, setAll] = useState(false);
  if (news.length === 0) return null;
  const { label, status } = GROUPS[kind];
  const shown = all ? news : news.slice(0, SHOWN_AT_FIRST);
  return (
    <div className="gap-x-3.5 border-t border-border/60 py-2 @min-[34rem]/detail:grid @min-[34rem]/detail:grid-cols-[7.5rem_minmax(0,1fr)]">
      <h4 id={id} className="flex h-5.5 items-center gap-2 text-sm font-semibold">
        <WorkStatusMark status={status} decorative />
        {label}
      </h4>
      <ul aria-labelledby={id}>
        {shown.map((entry) => (
          <li key={entry.goal.id}>
            <button
              type="button"
              className="group -mx-1.5 flex w-[calc(100%+0.75rem)] cursor-pointer flex-col rounded-md px-1.5 pb-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onOpen(entry)}
            >
              <span className="text-pretty text-sm leading-5.5 wrap-anywhere">
                {entry.text ?? entry.goal.name}
              </span>
              <span className="text-xs text-muted-foreground wrap-anywhere">
                {entry.text === null ? PLAIN[entry.kind] : entry.goal.name}{" "}
                <span className="whitespace-nowrap">
                  · <GoalAge at={entry.at} />
                </span>
              </span>
            </button>
          </li>
        ))}
        {news.length > shown.length && (
          <li>
            <Button size="xs" variant="ghost-muted" onClick={() => setAll(true)}>
              {news.length - shown.length} more
            </Button>
          </li>
        )}
      </ul>
    </div>
  );
}
