import { ChevronDownIcon, HistoryIcon, PanelRightOpenIcon, PlusIcon } from "lucide-react";
import type { EnvironmentId, GroupId } from "@weave/contracts";
import { prioritizeGoalRows } from "@weave/client-runtime/goal-runtime";
import {
  goalSettled,
  goalLinkedThreads,
  goalStatusLabel,
  visibleGoalRows,
} from "@weave/client-runtime/goals";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useId, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { RelativeTime } from "../RelativeTime";
import { arcNeedsText } from "../sidebar/sidebarArcs.logic";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import { useArcAttention } from "../../state/threadStandings";
import { GoalFlagList } from "../flags/GoalFlagList";
import { SideToolEmpty } from "../SideToolFrame";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { GoalHistory } from "./GoalHistory";
import { GoalEditor, GoalRow } from "./GoalRows";
import { useEvidenceSearch } from "./evidenceSearch";
import {
  evidenceRows,
  filterInitiatives,
  initiativeKey,
  recentInitiativeGoals,
  type FoundReason,
  type InitiativeFilter,
  type InitiativeSection,
} from "./initiativeBrowser.logic";
import { useCanEditGoals, useLinkedThreadFamilies } from "./state";

const filters = [
  { value: "all", label: "All statuses" },
  { value: "needs you", label: "Needs you" },
  { value: "working", label: "Working" },
  { value: "finished", label: "Finished" },
] as const;

export function StatusFilter({
  value,
  onChange,
}: {
  value: InitiativeFilter;
  onChange: (value: InitiativeFilter) => void;
}) {
  return (
    <Select
      items={filters}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger size="xs" variant="ghost" aria-label="Filter by status">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {filters.map(({ value, label }) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** What a list says when the choices leave nothing in it. */
export const nothingListed = (filter: InitiativeFilter, query: string, noun: string) =>
  filter === "needs you" && query === "" ? "Nothing needs you." : `No matching ${noun}.`;

/** What the reader chose to see in the browser, and the arcs that leaves. */
export function useInitiativeBrowserView(
  sections: readonly InitiativeSection[],
  viewOf: Parameters<typeof filterInitiatives>[4],
) {
  const [mode, setMode] = useState<"grouped" | "recent">("grouped");
  const [onlyThread, setOnlyThread] = useState(false);
  const [filter, setFilter] = useState<InitiativeFilter>("all");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = filterInitiatives(sections, onlyThread, filter, query, viewOf);
  const evidence = useEvidenceSearch(query);
  return {
    mode,
    setMode,
    onlyThread,
    setOnlyThread,
    filter,
    setFilter,
    search,
    setSearch,
    query,
    matches,
    /** Goals only their evidence matches, within the same choices. */
    evidence: evidenceRows(
      evidence.hits.length === 0 ? [] : filterInitiatives(sections, onlyThread, filter, "", viewOf),
      matches,
      evidence.hits,
    ),
    searching: evidence.searching,
    /** Whether the arc has a row of its own in this view. */
    listed: (key: string) =>
      mode === "grouped" && matches.some(({ section }) => section.key === key),
  };
}

export function InitiativeBrowser({
  view,
  sections,
  threads,
  scope,
  scoped,
  initialKey,
  focusedGoal,
  onSelect,
  empty,
}: {
  view: ReturnType<typeof useInitiativeBrowserView>;
  sections: readonly InitiativeSection[];
  threads: readonly EnvironmentThreadShell[];
  scope: GoalRequestScope;
  scoped: boolean;
  initialKey?: string | undefined;
  focusedGoal?: string | undefined;
  onSelect: (environmentId: EnvironmentId, groupId: GroupId) => void;
  empty: ReactNode;
}) {
  const { mode, setMode, onlyThread, setOnlyThread, filter, setFilter, search, setSearch } = view;
  const { query, matches, evidence, searching } = view;
  const [disclosures, setDisclosures] = useState(new Map<string, boolean>());
  const [recentGoal, setRecentGoal] = useState<string>();
  const defaultExpanded = query !== "" || filter !== "all";
  const grouped = matches.map(({ section, rows, reasons }) => ({
    section,
    rows,
    reasons,
    expanded: disclosures.get(section.key) ?? (defaultExpanded || section.key === initialKey),
    loadThreads: disclosures.get(section.key) ?? section.key === initialKey,
  }));
  const recent = mode === "recent" ? recentInitiativeGoals(matches) : [];
  const revealed = [...recent, ...evidence].find(
    ({ section, row }) => initiativeKey(section.environmentId, row.goal) === recentGoal,
  );
  useLinkedThreadFamilies(
    [
      ...(mode === "grouped"
        ? grouped.flatMap(({ section, loadThreads }) =>
            loadThreads ? goalLinkedThreads(section.projection, section.initiative) : [],
          )
        : []),
      ...(revealed?.row.assignments.map(({ link }) => link.thread) ?? []),
    ],
    threads,
    scope.live,
  );
  const scopes = [
    { value: "all", label: `All arcs (${sections.length})` },
    {
      value: "thread",
      label: `This thread (${sections.filter(({ relation }) => relation !== null).length})`,
    },
  ] as const;

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1.5">
        <div role="group" aria-label="Goal view" className="flex flex-wrap items-center gap-0.5">
          <Toggle
            size="segmented"
            variant="segmented"
            pressed={mode === "grouped"}
            onPressedChange={() => setMode("grouped")}
          >
            By arc
          </Toggle>
          <Toggle
            size="segmented"
            variant="segmented"
            pressed={mode === "recent"}
            onPressedChange={() => setMode("recent")}
          >
            Recent goals
          </Toggle>
        </div>
        {scoped && (
          <Select
            items={scopes}
            value={onlyThread ? "thread" : "all"}
            onValueChange={(value) => setOnlyThread(value === "thread")}
          >
            <SelectTrigger size="xs" variant="ghost" aria-label="Arc scope">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {scopes.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        <StatusFilter
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setDisclosures(new Map());
          }}
        />
        <div className="min-w-28 max-w-56 flex-1">
          <Input
            type="search"
            size="compact"
            aria-label="Search arcs and goals"
            placeholder="Search arcs and goals"
            maxLength={512}
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setDisclosures(new Map());
            }}
          />
        </div>
      </div>
      <div className="@container/browser min-h-0 flex-1 overflow-y-auto pb-2">
        {sections.length === 0 ? (
          <SideToolEmpty>{empty}</SideToolEmpty>
        ) : mode === "recent" ? (
          recent.length === 0 ? (
            evidence.length === 0 && (
              <SideToolEmpty>
                {searching ? "Searching…" : nothingListed(filter, query, "goals")}
              </SideToolEmpty>
            )
          ) : (
            <ul aria-label="Recent goals" className="divide-y divide-border">
              {recent.map(({ section, row, found }) => {
                const key = initiativeKey(section.environmentId, row.goal);
                return (
                  <GoalRow
                    key={key}
                    row={row}
                    initiative={section.initiative}
                    environmentId={section.environmentId}
                    threads={threads}
                    line={{
                      found: found?.line,
                      expanded: recentGoal === key,
                      onToggle: () => setRecentGoal(recentGoal === key ? undefined : key),
                      attribution: (
                        <>
                          {section.initiative.name}
                          {section.environmentLabel && <> · {section.environmentLabel}</>}
                          {" · "}
                          <RelativeTime timestamp={row.goal.updatedAt} />
                        </>
                      ),
                    }}
                  />
                );
              })}
            </ul>
          )
        ) : grouped.length === 0 ? (
          evidence.length === 0 && (
            <SideToolEmpty>
              {searching
                ? "Searching…"
                : onlyThread && !query && filter === "all"
                  ? "This thread has no linked arcs."
                  : nothingListed(filter, query, "arcs")}
            </SideToolEmpty>
          )
        ) : (
          <ul aria-label="Arcs" className="divide-y divide-border">
            {grouped.map(({ section, rows, reasons, expanded, loadThreads }) => (
              <li key={section.key}>
                <section aria-label={section.initiative.name}>
                  <InitiativeSummary
                    section={section}
                    expanded={expanded}
                    onToggle={() =>
                      setDisclosures(new Map(disclosures).set(section.key, !expanded))
                    }
                    onSelect={() => onSelect(section.environmentId, section.initiative.id)}
                  />
                  {expanded && (
                    <GroupedGoals
                      section={section}
                      rows={rows}
                      reasons={reasons}
                      threads={threads}
                      focusedGoal={section.key === initialKey ? focusedGoal : undefined}
                      showMatches={defaultExpanded}
                      live={scope.live}
                      loadThreads={!loadThreads}
                    />
                  )}
                </section>
              </li>
            ))}
          </ul>
        )}
        {evidence.length > 0 && (
          <section aria-label="Found in evidence">
            <p className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">
              Found in evidence
            </p>
            <ul className="divide-y divide-border">
              {evidence.map(({ section, row, line }) => {
                const key = initiativeKey(section.environmentId, row.goal);
                return (
                  <GoalRow
                    key={key}
                    row={row}
                    initiative={section.initiative}
                    environmentId={section.environmentId}
                    threads={threads}
                    line={{
                      found: line,
                      expanded: recentGoal === key,
                      onToggle: () => setRecentGoal(recentGoal === key ? undefined : key),
                      attribution: section.initiative.name,
                    }}
                  />
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

function ArcCount({ status, text }: { status: WorkStatus; text: string }) {
  return (
    <span className={cn("flex items-center gap-1 font-medium", workStatusTextClass(status))}>
      <WorkStatusMark status={status} size="xs" decorative />
      {text}
    </span>
  );
}

function InitiativeSummary({
  section,
  expanded,
  onToggle,
  onSelect,
}: {
  section: InitiativeSection;
  expanded: boolean;
  onToggle: () => void;
  onSelect: () => void;
}) {
  const { initiative, rows, counts, done, dropped, relation, working, activity, environmentLabel } =
    section;
  const description = useId();
  const asks = useArcAttention(section.environmentId, initiative.id);
  const [needsYou, blocked] = [asks.needsYou.length, asks.blocked.length];
  return (
    <div className="flex items-start gap-1 px-2 py-1">
      <button
        type="button"
        aria-label={initiative.name}
        aria-describedby={description}
        aria-expanded={expanded}
        className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md px-1.5 py-1 text-start hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onToggle}
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("mt-0.5 size-3.5 shrink-0", !expanded && "-rotate-90")}
        />
        <span className="min-w-0 flex-1">
          <span className="block wrap-anywhere text-xs font-medium">{initiative.name}</span>
          <span
            id={description}
            className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground"
          >
            {rows.length > 0 && (
              <span aria-hidden className="flex h-1 w-10 overflow-hidden rounded-full bg-muted">
                <span className="bg-success" style={{ width: `${(100 * done) / rows.length}%` }} />
                <span
                  className="bg-muted-foreground"
                  style={{ width: `${(100 * dropped) / rows.length}%` }}
                />
              </span>
            )}
            <span>
              {counts.open} open · {done} done{dropped > 0 && ` · ${dropped} dropped`}
            </span>
            {asks.stop ? (
              <span className="flex items-center gap-1">
                <WorkStatusMark status="paused" size="xs" decorative />
                {asks.stop.text}
              </span>
            ) : (
              <span className="capitalize">{goalStatusLabel(initiative.status) ?? "Active"}</span>
            )}
            {relation && <span>{relation}</span>}
            {environmentLabel && <span className="wrap-anywhere">{environmentLabel}</span>}
            {working > 0 && (
              <span className="font-medium text-info-foreground">{working} working</span>
            )}
            {needsYou > 0 && <ArcCount status="needs you" text={arcNeedsText(needsYou)} />}
            {blocked > 0 && <ArcCount status="blocked" text={`${blocked} blocked`} />}
            {/* At rest because it waits is not idle. */}
            {activity && !(activity === "Idle" && needsYou + blocked > 0) && (
              <span>{activity}</span>
            )}
          </span>
        </span>
      </button>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Open details for ${initiative.name}`}
              onClick={onSelect}
            />
          }
        >
          <PanelRightOpenIcon />
        </TooltipTrigger>
        <TooltipPopup>Open arc details</TooltipPopup>
      </Tooltip>
    </div>
  );
}

function GroupedGoals({
  section,
  rows,
  reasons,
  threads,
  focusedGoal,
  showMatches,
  live,
  loadThreads,
}: {
  section: InitiativeSection;
  rows: InitiativeSection["rows"];
  reasons: ReadonlyMap<string, FoundReason>;
  threads: readonly EnvironmentThreadShell[];
  focusedGoal: string | undefined;
  showMatches: boolean;
  live: ReadonlySet<EnvironmentId>;
  loadThreads: boolean;
}) {
  const { initiative, environmentId } = section;
  const [expanded, setExpanded] = useState(focusedGoal);
  const finished = rows.filter(({ goal }) => goalSettled(goal));
  const [showFinished, setShowFinished] = useState(
    section.counts.open === 0 || finished.some(({ goal }) => goal.id === focusedGoal),
  );
  const visible = visibleGoalRows(rows, showMatches || showFinished);
  const context = new Set(visible.filter((item) => item.context).map((item) => item.row));
  const prioritized = prioritizeGoalRows(visible.map(({ row }) => row));
  const [history, setHistory] = useState(false);
  const [adding, setAdding] = useState(false);
  const canEdit = useCanEditGoals(environmentId);
  const revealed =
    loadThreads && !history ? prioritized.find(({ goal }) => goal.id === expanded) : undefined;
  useLinkedThreadFamilies(
    revealed?.assignments.map(({ link }) => link.thread) ?? [],
    threads,
    live,
  );

  return (
    <div className="@container mb-1.5 @min-[28rem]/browser:ms-3 @min-[28rem]/browser:border-s @min-[28rem]/browser:ps-1">
      {history ? (
        <GoalHistory environmentId={environmentId} initiativeId={initiative.id} threads={threads} />
      ) : (
        <>
          <ul className="m-0 p-0">
            {prioritized.map((row) => (
              <GoalRow
                key={row.goal.id}
                {...{ row, initiative, environmentId, threads }}
                context={context.has(row)}
                line={{
                  found: reasons.get(row.goal.id)?.line,
                  expanded: expanded === row.goal.id,
                  onToggle: () => setExpanded(expanded === row.goal.id ? undefined : row.goal.id),
                }}
              />
            ))}
          </ul>
          {rows.length === 0 && (
            <p className="px-2 py-1 text-xs text-muted-foreground">No goals to show.</p>
          )}
          <div className="px-2.5 empty:hidden">
            <GoalFlagList
              environmentId={environmentId}
              groupId={initiative.id}
              goalThreadIds={[
                ...(initiative.leadThread?.environmentId === environmentId
                  ? [initiative.leadThread.threadId]
                  : []),
                ...section.rows.flatMap((row) =>
                  row.assignments
                    .filter(({ link }) => link.thread.environmentId === environmentId)
                    .map(({ link }) => link.thread.threadId),
                ),
              ]}
            />
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-1 px-1 pt-1">
        {!history && !showMatches && finished.length > 0 && (
          <Toggle
            size="segmented"
            variant="segmented"
            pressed={showFinished}
            onPressedChange={setShowFinished}
          >
            {finished.length} {finished.length === 1 ? "finished goal" : "finished goals"}
          </Toggle>
        )}
        <span className="flex-1" />
        {canEdit && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Add goal to ${initiative.name}`}
                  onClick={() => setAdding(true)}
                />
              }
            >
              <PlusIcon />
            </TooltipTrigger>
            <TooltipPopup>Add goal</TooltipPopup>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-toggle"
                aria-pressed={history}
                aria-label={`History of ${initiative.name}`}
                onClick={() => setHistory(!history)}
              />
            }
          >
            <HistoryIcon />
          </TooltipTrigger>
          <TooltipPopup>Arc history</TooltipPopup>
        </Tooltip>
      </div>
      {adding && (
        <GoalEditor
          environmentId={environmentId}
          initiative={initiative}
          onClose={() => {
            setAdding(false);
            setHistory(false);
          }}
        />
      )}
    </div>
  );
}
