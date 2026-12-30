import { useAtomValue } from "@effect/atom-react";
import { goalLinkedThreads, siblingOrders } from "@weave/client-runtime/goals";
import { goalWorkStatus, goalWorkStatusText } from "@weave/client-runtime/goal-brief";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId, Group, GroupId } from "@weave/contracts";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { ChevronLeftIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useThreadShells } from "../../state/entities";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { connectedGroupReadStatesAtom } from "../../state/groups";
import { distinctEnvironmentLabels } from "@weave/client-runtime/environment-labels";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { WorkStatusMark } from "../WorkStatusMark";
import { ArcBranch, arcRowId, EvidenceLine } from "./ArcList";
import {
  arcGone,
  emptyMessage,
  missingMessage,
  unreachable,
  type ReadStates,
} from "./arcPage.logic";
import { arcPlace, arcSection, type ArcSection } from "./arcSection";
import { ArcSummary } from "./ArcSummary";
import { backToArcList, pushArcPlace } from "./arcHistory";
import { createArcViews, keepArcViews, listedGoals, type ArcView } from "./arcView.logic";
import { GoalRow } from "./GoalRows";
import { useEvidenceSearch } from "./evidenceSearch";
import { nothingListed, StatusFilter } from "./InitiativeBrowser";
import {
  evidenceRows,
  filterInitiatives,
  type InitiativeFilter,
  type InitiativeSection,
} from "./initiativeBrowser.logic";
import {
  useGoalRequestScope,
  useInitiativesEnabled,
  useLinkedThreadFamilies,
  useLiveShellEnvironments,
} from "./state";

const noConnections = Atom.make<ReadStates>([]);
/** From here on both sides show, as the `@min-[44rem]/arcs` classes say. */
const SIDE_BY_SIDE_REM = 44;

/** Every arc with its goals on one side, and the arc or goal chosen there on the other. */
export function ArcPage(props: ArcPageProps) {
  const enabled = useInitiativesEnabled();
  const connected = useAtomValue(enabled ? connectedGroupReadStatesAtom : noConnections);
  const { environments: all, isReady } = useEnvironments();
  // Two servers can share a name, and then each says what tells it apart.
  const environments = all.map((environment) => {
    const { primary, secondary, short } = distinctEnvironmentLabels(environment, all);
    return {
      ...environment,
      label: secondary ? `${primary} · ${secondary}` : primary,
      shortLabel: short || primary,
    };
  });
  const threads = useThreadShells(enabled);
  const scope = useGoalRequestScope();
  const [readViews] = useState(createArcViews);
  const [kept, setKept] = useState<readonly ArcView[]>([]);
  if (!enabled)
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Arcs are turned off.
      </p>
    );
  const several = connected.length > 1;
  const sources = connected.flatMap(({ environmentId, state }) => {
    const projection =
      state.kind === "readable" ? AsyncResult.getOrElse(state.result, () => null) : null;
    if (!projection) return [];
    const label = several
      ? environments.find((candidate) => candidate.environmentId === environmentId)?.label
      : undefined;
    return [{ environmentId, projection, label }];
  });
  const read = [...readViews(sources, threads, scope).values()];
  const arcs = read.map((view) => view.section);
  const views = keepArcViews(kept, read);
  if (views !== kept) setKept(views);
  // Choosing something renders the panes again, but must not work out every arc again.
  return (
    <ArcPanes
      {...props}
      {...{ arcs, views, connected, environments, threads, scope }}
      knowsComputers={isReady}
    />
  );
}

interface ArcPageProps {
  /** Back and Forward walk through what it shows, which only one place in a window can do. */
  inHistory: boolean;
  section: ArcSection | null;
  /** Opens with the form that adds a goal to the arc. */
  addsGoal?: boolean;
  /** Names what Back returns to, where one side shows at a time. */
  backLabel?: string;
  /** Set while a link asks for the section and its arc has not shown; without it, it is remembered. */
  onLinkShown?: (() => void) | undefined;
  onSection: (section: ArcSection | null) => void;
}

function ArcPanes({
  inHistory,
  section,
  addsGoal = false,
  backLabel = "All arcs",
  onLinkShown,
  onSection,
  arcs,
  views,
  connected,
  environments,
  knowsComputers,
  threads,
  scope,
}: ArcPageProps & {
  arcs: readonly InitiativeSection[];
  /** The same arcs as their lines show them. */
  views: readonly ArcView[];
  connected: ReadStates;
  environments: ReadonlyArray<EnvironmentPresentation & { readonly shortLabel: string }>;
  /** False until every computer this app knows is listed. */
  knowsComputers: boolean;
  threads: readonly EnvironmentThreadShell[];
  scope: GoalRequestScope;
}) {
  const router = useRouter();
  /** The report that the arc's news opened a goal at. */
  const [report, setReport] = useState<{ goalId: string; sequence: number } | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InitiativeFilter>("all");
  const [finishedShown, setFinishedShown] = useState<ReadonlySet<string>>(new Set());
  /** One side shows at a time; null until the page is measured. */
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  /** The arc last unfolded because it was chosen. */
  const [arrived, setArrived] = useState<string>();
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const named = section === null ? null : arcPlace(section);
  const chosenGoalId = named?.view.kind === "goal" ? named.view.id : null;
  const there = arcs.filter(
    ({ environmentId }) =>
      named !== null && (named.environmentId === null || environmentId === named.environmentId),
  );
  // A goal can move to another arc after it was linked to or opened.
  const chosen =
    there.find(({ rows }) => rows.some(({ goal }) => goal.id === chosenGoalId)) ??
    there.find(({ initiative }) => initiative.id === named?.groupId);
  // Nobody asked for a remembered arc, so once it is gone the page starts on the list.
  const forgotten =
    named !== null &&
    chosen === undefined &&
    onLinkShown === undefined &&
    arcGone(named, connected, environments, knowsComputers);
  const place = forgotten ? null : named;
  const chosenGoal = chosen?.rows.find(({ goal }) => goal.id === chosenGoalId);
  if (arrived !== chosen?.key) {
    setArrived(chosen?.key);
    if (chosen) setFolds(new Map(folds).set(chosen.key, true));
  }
  /** Where one side fits, whether it is the chosen thing; an arc alone stays in the list. */
  const detail = place !== null && (place.view.kind !== "list" || chosen === undefined);

  const query = search.trim().toLowerCase();
  const narrowed = query !== "" || filter !== "all";
  const viewOf = (section: InitiativeSection) =>
    views.find((view) => view.section.key === section.key)!;
  const found = narrowed ? filterInitiatives(arcs, false, filter, query, viewOf) : null;
  /** The goals to list of each arc the search and filter leave, and why; null without either. */
  const matching =
    found &&
    new Map(
      found.map(({ section, rows, reasons }) => [
        section.key,
        { goals: new Set<string>(rows.map(({ goal }) => goal.id)), reasons },
      ]),
    );
  const evidence = useEvidenceSearch(query);
  const evidenceLines = evidenceRows(
    evidence.hits.length === 0 ? [] : filterInitiatives(arcs, false, filter, "", viewOf),
    found ?? [],
    evidence.hits,
  ).flatMap(({ section, row, line }) => {
    const shown = views
      .find((view) => view.section.key === section.key)
      ?.lines.find((candidate) => candidate.row.goal.id === row.goal.id);
    return shown
      ? [{ section, line: shown, found: line, id: arcRowId(section.key, row.goal.id) }]
      : [];
  });
  const evidenceIds = new Set(evidenceLines.map(({ id }) => id));
  const matches =
    matching === null ? views : views.filter(({ section }) => matching.has(section.key));
  const listed = [
    ...matches.filter(({ section }) => !section.closed),
    ...matches.filter(({ section }) => section.closed),
  ];
  const isOpen = (key: string) => narrowed || folds.get(key) === true;
  // A search opens every arc it finds, and only the one that is chosen there reads its history.
  const digestIn = (key: string) =>
    narrow === true && !detail && (!narrowed || key === chosen?.key);
  /** Whether its side shows; the form that adds a goal opens over the list too. */
  const summed = detail || narrow === false || addsGoal;
  const chosenId = chosen && chosenGoal ? arcRowId(chosen.key, chosenGoal.goal.id) : null;
  // A goal found by its evidence stays in its place below when it is chosen.
  const chosenBelow = chosenId !== null && evidenceIds.has(chosenId);
  const selectedIn = (key: string) =>
    key === chosen?.key && !chosenBelow ? (chosenGoal?.goal.id ?? "arc") : null;
  function hasRow(row: string) {
    if (evidenceIds.has(row)) return true;
    const view = listed.find(({ section }) => row.startsWith(section.key));
    if (!view) return false;
    const { key, rows } = view.section;
    const line = row.slice(key.length + 1);
    if (line === "" || !isOpen(key)) return line === "";
    if (line === "summary") return digestIn(key) || rows.length === 0;
    if (line === "finished") return matching === null;
    return listedGoals(view, {
      matching: matching?.get(key)?.goals ?? null,
      finishedShown: finishedShown.has(key),
      selected: selectedIn(key),
    }).has(line);
  }
  const chosenRow = chosenBelow
    ? chosenId
    : chosen && listed.some(({ section }) => section.key === chosen.key)
      ? arcRowId(chosen.key, isOpen(chosen.key) ? (chosenGoal?.goal.id ?? "") : "")
      : null;
  // A row can leave while it has focus, as when its goal finishes. Tab must still reach the list.
  const tabRow =
    focusedRow !== null && hasRow(focusedRow)
      ? focusedRow
      : (chosenRow ??
        (listed[0] ? arcRowId(listed[0].section.key) : (evidenceLines[0]?.id ?? null)));
  useLinkedThreadFamilies(
    listed.flatMap(({ section }) =>
      folds.get(section.key) === true
        ? goalLinkedThreads(section.projection, section.initiative)
        : [],
    ),
    threads,
    scope.live,
  );

  const sideBySide = () =>
    panel.current?.offsetParent != null && list.current?.offsetParent != null;
  function rowElement(id: string | null) {
    return id === null
      ? null
      : list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
  }
  function focusRow() {
    (
      rowElement(focusedRow) ??
      rowElement(chosenRow) ??
      list.current?.querySelector<HTMLElement>("[data-row]")
    )?.focus();
  }
  /** Gives focus to the side that shows when the one that had it is gone. */
  function focusVisibleSide() {
    const { activeElement } = document;
    if (
      activeElement instanceof HTMLElement &&
      activeElement !== document.body &&
      activeElement.checkVisibility()
    )
      return;
    if (list.current?.offsetParent != null) focusRow();
    else panel.current?.focus();
  }
  const followSide = useStableCallback(() => {
    const { activeElement } = document;
    if (activeElement === document.body) {
      // Only a narrow page has a row for the arc's summary, which can go while it has focus.
      const arc = listed.find(({ section }) => focusedRow === arcRowId(section.key, "summary"));
      if (arc && !digestIn(arc.section.key)) rowElement(arcRowId(arc.section.key))?.focus();
    } else if (
      activeElement &&
      root.current?.contains(activeElement) &&
      !activeElement.checkVisibility()
    )
      focusVisibleSide();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Back and Forward can hide the side that has focus, and a new width can remove the row that has it
  useLayoutEffect(followSide, [detail, narrow, followSide]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the page before it is painted, which its panel, tile or window can resize
  useLayoutEffect(() => {
    const page = root.current;
    if (!page) return;
    const measure = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      setNarrow(page.clientWidth < SIDE_BY_SIDE_REM * rem);
    };
    measure();
    return observeResize(page, measure);
  }, []);

  const linkShown = chosen !== undefined && !addsGoal;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the panel's store holds the link until its arc is on screen
  useEffect(() => {
    if (linkShown) onLinkShown?.();
  }, [linkShown, onLinkShown]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the store outlives the connection that says the arc is gone, and must not bring it back without one
  useEffect(() => {
    if (forgotten) onSection(null);
  }, [forgotten, onSection]);

  function show(next: ArcSection) {
    if (inHistory && next !== section) pushArcPlace(router, next, !detail);
    flushSync(() => onSection(next));
    if (panel.current) panel.current.scrollTop = 0;
    focusVisibleSide();
  }
  function back() {
    if (sideBySide()) focusRow();
    else if (inHistory && backToArcList(router)) return;
    else if (chosen) show(arcSection(chosen.environmentId, chosen.initiative.id));
    else {
      flushSync(() => onSection(null));
      focusVisibleSide();
    }
  }

  const fold = useStableCallback(({ key }: InitiativeSection, open: boolean) => {
    setFolds(new Map(folds).set(key, open));
    if (!open && focusedRow?.startsWith(key)) setFocusedRow(arcRowId(key));
  });
  const pressArc = useStableCallback((arc: InitiativeSection) => {
    const open = isOpen(arc.key);
    const next = arcSection(arc.environmentId, arc.initiative.id);
    if (!sideBySide()) {
      // A search holds every arc open, so there a press only chooses.
      fold(arc, narrowed || !open);
      // Remembered, but still in the list, so Back has nothing to undo.
      if (narrowed || !open) onSection(next);
      return;
    }
    const shown = chosen?.key === arc.key && chosenGoalId === null;
    fold(arc, !open || !shown);
    if (!shown) show(next);
  });
  const pressGoal = useStableCallback((arc: InitiativeSection, id: string, sequence?: number) => {
    setReport(sequence === undefined ? null : { goalId: id, sequence });
    show(arcSection(arc.environmentId, arc.initiative.id, { kind: "goal", id }));
  });
  const pressSummary = useStableCallback(({ environmentId, initiative }: InitiativeSection) =>
    show(arcSection(environmentId, initiative.id, { kind: "summary" })),
  );
  const pressFinished = useStableCallback(({ key }: InitiativeSection, shown: boolean) => {
    const next = new Set(finishedShown);
    if (shown) next.add(key);
    else next.delete(key);
    setFinishedShown(next);
  });
  const focused = useStableCallback((row: string) => setFocusedRow(row));

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      // The panel around the page closes on Escape, which is not what clearing a search asks for.
      if (search === "") focusRow();
      else setSearch("");
    } else if (event.key === "Enter" || event.key === "ArrowDown") {
      const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
      const found = rows.find((row) => query && row.ariaLabel?.toLowerCase().includes(query));
      (found ?? rows[0])?.focus();
    } else return;
    event.preventDefault();
  }

  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")].filter(
      (row) => row.offsetParent !== null,
    );
    const at = rows.findIndex((row) => row === event.target);
    const row = rows[at];
    if (!row) return;
    const arc = arcs.find(({ key }) => key === row.dataset.arc);
    const level = Number(row.ariaLevel);
    const expanded = row.getAttribute("aria-expanded");
    switch (event.key) {
      case "ArrowDown":
        rows[at + 1]?.focus();
        break;
      case "ArrowUp":
        rows[at - 1]?.focus();
        break;
      case "Home":
        rows[0]?.focus();
        break;
      case "End":
        rows.at(-1)?.focus();
        break;
      case "ArrowRight":
        if (expanded === "false" && arc) fold(arc, true);
        else if (Number(rows[at + 1]?.ariaLevel) > level) rows[at + 1]?.focus();
        break;
      case "ArrowLeft":
        if (expanded === "true" && arc) fold(arc, false);
        else
          rows
            .slice(0, at)
            .findLast((other) => Number(other.ariaLevel) < level)
            ?.focus();
        break;
      case "Enter":
      case " ":
        row.click();
        // Opening a goal goes on to read it; an arc's row keeps focus to fold it again.
        if (expanded === null && row.getAttribute("aria-selected") === "true" && sideBySide())
          panel.current?.focus();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  const firstClosed = listed.findIndex(({ section }) => section.closed);
  return (
    <section ref={root} aria-label="Arc" className="@container/arcs flex min-h-0 min-w-0 flex-1">
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col @min-[44rem]/arcs:flex @min-[44rem]/arcs:w-[clamp(18rem,30%,24rem)] @min-[44rem]/arcs:flex-none @min-[44rem]/arcs:border-e @min-[44rem]/arcs:border-border/60",
          detail ? "hidden" : "flex",
        )}
      >
        <div className="flex shrink-0 items-center gap-1 px-3 pt-1 pb-2">
          <Input
            type="search"
            size="compact"
            aria-label="Search arcs and goals"
            placeholder="Search arcs and goals"
            maxLength={512}
            value={search}
            onKeyDown={onSearchKey}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setFocusedRow(null);
            }}
          />
          <StatusFilter
            value={filter}
            onChange={(value) => {
              setFilter(value);
              setFocusedRow(null);
            }}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-8">
          <div ref={list} role="tree" aria-label="Arcs and goals" onKeyDown={onListKey}>
            {listed.map((view, index) => (
              <div key={view.section.key} role="presentation">
                {index === firstClosed && (
                  <p
                    aria-hidden
                    className="px-2.5 pt-4 pb-1 text-xs leading-5 font-semibold text-muted-foreground"
                  >
                    Finished
                  </p>
                )}
                <ArcBranch
                  view={view}
                  computer={
                    view.section.environmentLabel &&
                    environments.find(
                      ({ environmentId }) => environmentId === view.section.environmentId,
                    )?.shortLabel
                  }
                  open={isOpen(view.section.key)}
                  matching={matching?.get(view.section.key) ?? null}
                  finishedShown={finishedShown.has(view.section.key)}
                  digest={digestIn(view.section.key)}
                  detailed={folds.get(view.section.key) === true}
                  selected={selectedIn(view.section.key)}
                  tabRow={tabRow?.startsWith(view.section.key) ? tabRow : null}
                  onArc={pressArc}
                  onFold={fold}
                  onGoal={pressGoal}
                  onSummary={pressSummary}
                  onFinished={pressFinished}
                  onFocusRow={focused}
                />
              </div>
            ))}
            {evidenceLines.length > 0 && (
              <>
                <p
                  aria-hidden
                  className="px-2.5 pt-4 pb-1 text-xs leading-5 font-semibold text-muted-foreground"
                >
                  Found in evidence
                </p>
                {evidenceLines.map(({ section, line, found, id }) => (
                  <EvidenceLine
                    key={id}
                    {...{ id, line, found }}
                    arc={section.key}
                    arcName={section.initiative.name}
                    environmentId={section.environmentId}
                    selected={chosenId === id}
                    tabbable={tabRow === id}
                    onFocusRow={focused}
                    onPress={() => pressGoal(section, line.row.goal.id)}
                  />
                ))}
              </>
            )}
          </div>
          {listed.length === 0 && evidenceLines.length === 0 && (
            <p role="status" className="px-2.5 py-1 text-sm text-muted-foreground">
              {!narrowed || arcs.length === 0
                ? emptyMessage(connected)
                : evidence.searching
                  ? "Searching…"
                  : nothingListed(filter, query, "arcs")}
            </p>
          )}
          {environments.map((environment) => {
            const away = unreachable(environment);
            return (
              away !== null && (
                <p
                  key={environment.environmentId}
                  className="px-2.5 pt-3 text-xs text-muted-foreground"
                >
                  {away}, so its arcs are not listed.
                </p>
              )
            );
          })}
        </div>
      </div>
      <div
        ref={panel}
        tabIndex={-1}
        role="region"
        aria-label="Details"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          // A dialog or menu opened from here sits outside it, and closes itself.
          if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target))
            return;
          event.preventDefault();
          back();
        }}
        className={cn(
          "@container/detail min-h-0 min-w-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[44rem]/arcs:block",
          !detail && "hidden",
        )}
      >
        <div className="px-2 pt-1 @min-[44rem]/arcs:hidden">
          <Button size="sm" variant="ghost" onClick={back}>
            <ChevronLeftIcon />
            {backLabel}
          </Button>
        </div>
        <div
          key={`${chosen?.key} ${chosenGoalId}`}
          className="max-w-3xl px-4 pt-2 pb-10 @min-[36rem]/detail:px-8 @min-[36rem]/detail:pt-4"
        >
          {chosen && chosenGoal ? (
            <GoalRow
              row={chosenGoal}
              report={report?.goalId === chosenGoal.goal.id ? report.sequence : undefined}
              initiative={chosen.initiative}
              environmentId={chosen.environmentId}
              threads={threads}
              move={siblingOrders(chosen.rows, chosenGoal)}
              heading={
                <GoalHeading
                  arc={chosen}
                  row={chosenGoal}
                  threads={threads}
                  onArc={() =>
                    sideBySide()
                      ? show(arcSection(chosen.environmentId, chosen.initiative.id))
                      : pressSummary(chosen)
                  }
                  onGoal={(goal) => pressGoal(chosen, goal.id)}
                />
              }
            />
          ) : chosen && !summed ? null : chosen ? (
            <>
              {chosenGoalId !== null && (
                <p role="status" className="pb-4 text-sm text-muted-foreground">
                  That goal is no longer in this arc.
                </p>
              )}
              <ArcSummary
                section={chosen}
                {...{ threads, scope, addsGoal }}
                onAdded={() => onSection(section)}
                onArc={(environmentId: EnvironmentId, groupId: GroupId) =>
                  show(
                    arcSection(
                      environmentId,
                      groupId,
                      sideBySide() ? undefined : { kind: "summary" },
                    ),
                  )
                }
                onGoal={(goalId, sequence) => pressGoal(chosen, goalId, sequence)}
              />
            </>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {place === null
                ? "Choose an arc to see how it is going."
                : missingMessage(place, connected, environments, knowsComputers)}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

const CRUMB =
  "min-w-0 cursor-pointer truncate rounded-sm text-start outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function GoalHeading({
  arc,
  row,
  threads,
  onArc,
  onGoal,
}: {
  arc: InitiativeSection;
  row: InitiativeSection["rows"][number];
  threads: Parameters<typeof goalWorkStatus>[1]["threads"];
  onArc: () => void;
  onGoal: (goal: Group) => void;
}) {
  const live = useLiveShellEnvironments();
  const status = goalWorkStatus(row, { threads, live });
  const parent = arc.rows.find(({ goal }) => goal.id === row.goal.parentId)?.goal;
  return (
    <header>
      <p className="flex min-w-0 items-baseline gap-1.5 ps-6.5 pb-1 text-xs leading-5 text-muted-foreground">
        <button type="button" className={cn(CRUMB, parent && "max-w-1/2 shrink-0")} onClick={onArc}>
          {arc.initiative.name}
        </button>
        {parent && (
          <>
            <span aria-hidden>/</span>
            <button type="button" className={CRUMB} onClick={() => onGoal(parent)}>
              {parent.name}
            </button>
          </>
        )}
      </p>
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="flex h-7 items-center">
          <WorkStatusMark status={status} text={goalWorkStatusText(row, status)} size="md" />
        </span>
        <h2 className="min-w-0 text-xl leading-7 font-semibold tracking-tight wrap-anywhere select-text">
          {row.goal.name}
        </h2>
      </div>
    </header>
  );
}
