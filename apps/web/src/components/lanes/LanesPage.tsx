import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { canLeadInitiative, goalSettled } from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { ArrowUpRightIcon, ChevronRightIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { connectedGroupReadStatesAtom } from "../../state/groups";
import { waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { emptyMessage, unreachable } from "../initiative/arcPage.logic";
import { keepArcViews, type ArcView, type createArcViews } from "../initiative/arcView.logic";
import type { InitiativeSection } from "../initiative/initiativeBrowser.logic";
import { useGoalRequestScope } from "../initiative/state";
import { distinctEnvironmentLabels } from "@weave/client-runtime/environment-labels";
import { SidebarNeedLine, useThreadStates } from "../sidebar/SidebarArcs";
import { ThreadGlyph } from "../ThreadGlyph";
import { OPEN_BESIDE_HINT, ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkStatusMark } from "../WorkStatusMark";
import { arcHue, FoldedLanes, Lanes, ShortName, type CardsContext } from "./LaneBoard";
import {
  arcCards,
  cardMatches,
  cardsByThread,
  countsText,
  goalMembers,
  laneBoard,
  laneKey,
  LANES,
  openAtFirst,
  worksElsewhere,
  type GoalLanesRead,
  type GoalMembers,
  type LaneBoard,
  type LaneCard,
} from "./lanes.logic";
import { goalLanesAtom, goalLanesQuery, LANE_VIEWS, useLanesChoice } from "./lanesState";

/** From here on the lanes stand side by side. */
const SIDE_BY_SIDE_REM = 46;
/** From here on a thread's name has room beside its lanes. */
const NAMES_BESIDE_REM = 64;
const NAME_COLUMN = "minmax(12rem,1.25fr)";

export type Room = "narrow" | "lanes" | "wide";

/** What stays as it was while a goal is open on top of the lanes. */
export interface LanesPlace {
  readonly search: string;
  readonly full: ReadonlySet<string>;
}

interface Section {
  readonly key: string;
  readonly cards: readonly LaneCard[];
  readonly heading: ReactNode;
  readonly name: string;
  /** Beside the name: what opens the arc or the thread itself. */
  readonly open: ReactNode;
}

/** Where every goal's work is: by arc, all together, or by the thread that works on it. */
export function LanesPage({
  leading,
  readViews,
  room,
  onRoom,
  place,
  scrolledTo,
  onScrolled,
  onPlace,
  onArc,
  onGoal,
}: {
  /** Stands first in the row of controls. */
  leading: ReactNode;
  /** Keeps what it read of each arc, so that opening the lanes again reads none of them twice. */
  readViews: ReturnType<typeof createArcViews>;
  /** How wide it was when last measured; null before that. */
  room: Room | null;
  onRoom: (room: Room) => void;
  place: LanesPlace;
  /** How far down it was, for when a goal closes again. */
  scrolledTo: () => number;
  onScrolled: (top: number) => void;
  onPlace: (place: LanesPlace) => void;
  onArc: (arc: InitiativeSection) => void;
  onGoal: (card: LaneCard) => void;
}) {
  const connected = useAtomValue(connectedGroupReadStatesAtom);
  const { environments } = useEnvironments();
  const threads = useThreadShells();
  const scope = useGoalRequestScope();
  const read = useAtomValue(goalLanesAtom);
  const [kept, setKept] = useState<readonly ArcView[]>([]);
  const [choice, setChoice] = useLanesChoice();
  const page = useRef<HTMLDivElement>(null);

  const label = (id: EnvironmentId) => {
    const environment = environments.find(({ environmentId }) => environmentId === id);
    if (!environment) return undefined;
    // Two servers can share a name, and then each says what tells it apart.
    const { primary, secondary } = distinctEnvironmentLabels(environment, environments);
    return secondary ? `${primary} · ${secondary}` : primary;
  };
  const sources = connected.flatMap(({ environmentId, state }) => {
    const projection =
      state.kind === "readable" ? AsyncResult.getOrElse(state.result, () => null) : null;
    return projection
      ? [
          {
            environmentId,
            projection,
            label: connected.length > 1 ? label(environmentId) : undefined,
          },
        ]
      : [];
  });
  const views = keepArcViews(kept, [...readViews(sources, threads, scope).values()]);
  if (views !== kept) setKept(views);
  const [knownMembers, setKnownMembers] = useState<GoalMembers>(new Map());
  const members = goalMembers(knownMembers, sources);
  if (members !== knownMembers) setKnownMembers(members);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the page before it is painted, which its panel, tile or window can resize
  useLayoutEffect(() => {
    const element = page.current;
    if (!element) return;
    const measure = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const width = element.clientWidth / rem;
      onRoom(width < SIDE_BY_SIDE_REM ? "narrow" : width < NAMES_BESIDE_REM ? "lanes" : "wide");
    };
    measure();
    return observeResize(element, measure);
  }, [onRoom]);

  const narrow = room === "narrow";
  const ready = room !== null && !read.loading;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the browser can only scroll to where it was once the cards are there
  useLayoutEffect(() => {
    const top = scrolledTo();
    if (ready && page.current && top > 0) page.current.scrollTop = top;
  }, [ready, scrolledTo]);

  const query = place.search.trim().toLowerCase();
  const arcs = arcsWithCards(views, members, read);
  const every = arcs.flatMap(({ cards }) => cards);
  const matching = query === "" ? every : every.filter((card) => cardMatches(card, query));
  const byKey = new Map(
    threads.map((thread) => [laneKey(thread.environmentId, thread.id), thread]),
  );
  const context: CardsContext = {
    threads: byKey,
    arcs: choice.view !== "arcs",
    full: place.full,
    onFull: (group, full) => {
      const next = new Set(place.full);
      if (full) next.add(group);
      else next.delete(group);
      onPlace({ ...place, full: next });
    },
    onGoal,
  };
  const all = laneBoard(matching);
  // A lane that no goal is in keeps its place but gives most of its room to the others.
  const template = all.counts
    .map(({ cards }) => (cards.length > 0 ? "minmax(0,1fr)" : "minmax(3.5rem,0.4fr)"))
    .join(" ");
  const beside = room === "wide" && choice.view === "threads";
  const layout: Layout = {
    narrow,
    beside,
    template: beside ? `${NAME_COLUMN} ${template}` : template,
  };
  const fold = {
    open: choice.open,
    onFold: (key: string, open: boolean) =>
      setChoice({ ...choice, open: { ...choice.open, [key]: open } }),
  };

  return (
    <section aria-label="Lanes" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-2">
        {leading}
        <ToggleGroup
          aria-label="Group goals"
          variant="segmented"
          value={[choice.view]}
          onValueChange={(next) => {
            const view = LANE_VIEWS.find(({ id }) => id === next[0])?.id;
            if (view) setChoice({ ...choice, view });
          }}
        >
          {LANE_VIEWS.map(({ id, name }) => (
            <Toggle key={id} value={id}>
              {name}
            </Toggle>
          ))}
        </ToggleGroup>
        <div className="min-w-40 flex-1 basis-40 sm:max-w-72">
          <Input
            type="search"
            size="compact"
            aria-label="Search goals"
            placeholder="Search goals, arcs and tickets"
            maxLength={512}
            value={place.search}
            onChange={(event) => onPlace({ ...place, search: event.currentTarget.value })}
            onKeyDown={(event) => {
              // The panel around the page closes on Escape, which clearing a search does not ask for.
              if (event.key !== "Escape" || place.search === "") return;
              event.preventDefault();
              onPlace({ ...place, search: "" });
            }}
          />
        </div>
      </div>
      {ready && !narrow && <LaneNames board={all} layout={layout} />}
      <div
        ref={page}
        onScroll={(event) => {
          if (ready) onScrolled(event.currentTarget.scrollTop);
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 pt-2.5 pb-10 [scrollbar-gutter:stable]"
      >
        {read.failed.map((id) => (
          <Unanswered key={id} environmentId={id} label={label(id)} lastKnown={false} />
        ))}
        {read.lastKnown.map((id) => (
          <Unanswered key={id} environmentId={id} label={label(id)} lastKnown />
        ))}
        {read.checking.length > 0 && (
          <p role="status" className="animate-lanes-late pb-1.5 text-xs text-muted-foreground">
            Still checking how far these goals are. Until then they stand as last known.
          </p>
        )}
        {!ready ? (
          room !== null && <LoadingLanes narrow={narrow} />
        ) : (
          <>
            {arcs.length === 0 && choice.view !== "threads" ? (
              <p role="status" className="py-1 text-sm text-muted-foreground">
                {emptyMessage(connected)}
              </p>
            ) : matching.length === 0 && query !== "" ? (
              <p role="status" className="py-1 text-sm text-muted-foreground">
                No matching goals.
              </p>
            ) : null}
            <div
              className={narrow || choice.view !== "goals" ? "flex flex-col" : "grid gap-x-2.5"}
              style={{ gridTemplateColumns: template }}
            >
              {choice.view === "goals" ? (
                <Lanes board={all} section="all" narrow={narrow} context={context} />
              ) : choice.view === "arcs" ? (
                <Sections
                  {...{ layout, context, fold }}
                  searched={query !== ""}
                  sections={arcs
                    .map(({ view, hue, cards }) => arcSectionOf(view, hue, cards, query, onArc))
                    .filter(({ cards }) => query === "" || cards.length > 0)}
                />
              ) : (
                <ThreadSections
                  {...{ layout, context, fold, threads }}
                  cards={matching}
                  query={query}
                />
              )}
            </div>
          </>
        )}
        {environments.map((environment) => {
          const away = unreachable(environment);
          return (
            away !== null && (
              <p key={environment.environmentId} className="pt-3 text-xs text-muted-foreground">
                {away}, so its goals are not shown.
              </p>
            )
          );
        })}
      </div>
    </section>
  );
}

/** Every arc with its cards, the finished arcs last. An arc keeps its colour as others come. */
function arcsWithCards(
  views: readonly ArcView[],
  members: GoalMembers,
  { states, lastKnown }: GoalLanesRead,
) {
  const hues = new Map(
    views
      .toSorted((a, b) =>
        a.section.initiative.createdAt.localeCompare(b.section.initiative.createdAt),
      )
      .map(({ section }, index) => [section.key, index]),
  );
  return [
    ...views.filter(({ section }) => !section.closed),
    ...views.filter(({ section }) => section.closed),
  ].map((view) => {
    const hue = hues.get(view.section.key) ?? 0;
    const old = lastKnown.includes(view.section.environmentId);
    return { view, hue, cards: arcCards(view, hue, states, members, old) };
  });
}

function arcSectionOf(
  { section, stop }: ArcView,
  hue: number,
  cards: readonly LaneCard[],
  query: string,
  onArc: (arc: InitiativeSection) => void,
): Section {
  const { initiative, environmentLabel, dropped } = section;
  return {
    key: section.key,
    name: initiative.name,
    cards: query === "" ? cards : cards.filter((card) => cardMatches(card, query)),
    heading: (
      <>
        <ShortName
          text={initiative.name}
          className={cn("text-sm font-semibold", arcHue(hue).text)}
        />
        {environmentLabel && (
          <span className="min-w-0 truncate text-2xs text-muted-foreground">
            {environmentLabel}
          </span>
        )}
        {stop && (
          <span className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
            <WorkStatusMark status="paused" size="xs" decorative />
            {stop.text}
          </span>
        )}
        {dropped > 0 && (
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {dropped} dropped
          </span>
        )}
      </>
    ),
    open: (
      <Button size="xs" variant="ghost-muted" onClick={() => onArc(section)}>
        Open arc
      </Button>
    ),
  };
}

interface Layout {
  /** One lane under another. */
  readonly narrow: boolean;
  /** The names stand in a column of their own, on the line of their cards. */
  readonly beside: boolean;
  /** The columns every section and the lanes' names share. None depends on what is in it. */
  readonly template: string;
}

interface Folding {
  readonly open: Readonly<Record<string, boolean>>;
  readonly onFold: (key: string, open: boolean) => void;
}

/** Above what scrolls, on the same columns as the cards, so the names never leave. */
function LaneNames({ board, layout: { beside, template } }: { board: LaneBoard; layout: Layout }) {
  return (
    <div
      className="grid shrink-0 gap-x-2.5 overflow-hidden border-b px-3 pb-1.5 [scrollbar-gutter:stable]"
      style={{ gridTemplateColumns: template }}
    >
      {beside && <p className="text-xs leading-5 font-medium text-muted-foreground">Thread</p>}
      {LANES.map(({ id, name }, index) => (
        <p
          key={id}
          className="flex min-w-0 items-baseline gap-1.5 text-xs leading-5 font-medium text-muted-foreground"
        >
          <span className="truncate">{name}</span>
          <span className="font-normal tabular-nums">
            {board.counts[index]!.cards.length || ""}
          </span>
        </p>
      ))}
    </div>
  );
}

function Sections({
  sections,
  layout: { narrow, beside, template },
  context,
  fold,
  searched,
}: {
  sections: readonly Section[];
  layout: Layout;
  context: CardsContext;
  fold: Folding;
  /** A search opens everything it finds. */
  searched: boolean;
}) {
  const first = openAtFirst(sections);
  return sections.map((section) => {
    const { key, cards, heading, open: opener, name } = section;
    const open = searched || (fold.open[key] ?? first.has(key));
    const board = laneBoard(cards);
    return (
      <section
        key={key}
        aria-label={name}
        className={cn(
          "border-b",
          beside ? "py-2" : "py-2.5",
          narrow ? "flex flex-col gap-2" : "grid items-start gap-x-2.5 gap-y-2",
          // Folded rows are many and one line high, so those out of view need not be drawn.
          !open &&
            !narrow &&
            "[contain-intrinsic-block-size:auto_4.3125rem] [content-visibility:auto]",
          !open && beside && "[contain-intrinsic-block-size:auto_2.5625rem]",
        )}
        style={narrow ? undefined : { gridTemplateColumns: template }}
      >
        <div className={cn("flex min-w-0 items-center gap-1", !beside && "col-span-full")}>
          <button
            type="button"
            aria-expanded={open}
            disabled={searched}
            onClick={() => fold.onFold(key, !open)}
            className="-ms-1 flex min-h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1 text-start outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default pointer-coarse:min-h-10"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            {heading}
            {!open && !narrow && board.unknown.length > 0 && (
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {board.unknown.length} without a stage
              </span>
            )}
            <span className="sr-only">{countsText(board)}</span>
          </button>
          {opener}
        </div>
        <div
          className={cn(
            !narrow && "-col-end-1 grid grid-cols-subgrid gap-y-2",
            !narrow && (beside ? "col-start-2" : "col-start-1"),
            beside && !open && "min-h-6",
          )}
        >
          {cards.length === 0 ? (
            <p className="col-span-full ps-5 text-xs text-muted-foreground">No goals yet</p>
          ) : open ? (
            <Lanes board={board} section={key} narrow={narrow} context={context} />
          ) : (
            <FoldedLanes board={board} narrow={narrow} />
          )}
        </div>
      </section>
    );
  });
}

const isOpenThread = (thread: EnvironmentThreadShell) =>
  thread.archivedAt === null && thread.settledOverride !== "settled" && canLeadInitiative(thread);

/** How many conversations stand there until the others are asked for. */
const CONVERSATIONS = 24;

function ThreadSections({
  threads,
  cards,
  query,
  layout,
  context,
  fold,
}: {
  threads: readonly EnvironmentThreadShell[];
  cards: readonly LaneCard[];
  query: string;
  layout: Layout;
  context: CardsContext;
  fold: Folding;
}) {
  const waitingCards = new Set<string>(useAtomValue(waitingCardsEnvironmentIdsAtom));
  const byThread = cardsByThread(cards, context.threads);
  const open = threads
    .filter(isOpenThread)
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  const keyOf = ({ environmentId, id }: EnvironmentThreadShell) => laneKey(environmentId, id);
  const working = open.filter((thread) => byThread.has(keyOf(thread)));
  const isBusy = (thread: EnvironmentThreadShell) =>
    byThread.get(keyOf(thread))!.some(({ goal }) => !goalSettled(goal));
  const busy = working.filter(isBusy);
  const finished = working.filter((thread) => !isBusy(thread));
  const finishedShown = query !== "" || context.full.has("finished threads");
  const rows = finishedShown ? [...busy, ...finished] : busy;
  const states = useThreadStates(rows, waitingCards);
  const shown = new Set(working.map(keyOf));
  const placed = new Set([...byThread].flatMap(([key, own]) => (shown.has(key) ? own : [])));
  const homeless = cards.filter((card) => !goalSettled(card.goal) && !placed.has(card));
  const groups = [
    {
      name: "On another computer",
      cards: homeless.filter((card) => worksElsewhere(card, context.threads)),
    },
    {
      name: "No open thread",
      cards: homeless.filter((card) => !worksElsewhere(card, context.threads)),
    },
  ].filter((group) => group.cards.length > 0);
  const talks = open.filter(
    (thread) =>
      !byThread.has(keyOf(thread)) && (query === "" || thread.title.toLowerCase().includes(query)),
  );
  return (
    <>
      <Sections
        {...{ layout, context, fold }}
        searched={query !== ""}
        sections={states.map(({ of: thread, state, running, need, lastKnown }): Section => ({
          key: keyOf(thread),
          name: thread.title,
          cards: byThread.get(keyOf(thread))!,
          heading: (
            <>
              <ThreadGlyph
                threadId={thread.id}
                seed={thread.glyphSeed}
                className="size-4 shrink-0"
                working={running}
                decorative
                tight
              />
              <ShortName
                text={thread.title}
                className="text-sm font-semibold"
                wraps={layout.beside}
              />
              {state && <WorkStatusMark status={state} size="xs" lastKnown={lastKnown} />}
              {need && !layout.narrow && !layout.beside && (
                <SidebarNeedLine need={need} className="ps-1" />
              )}
            </>
          ),
          open: (
            <OpenThread
              thread={scopeThreadRef(thread.environmentId, thread.id)}
              short={layout.beside}
            />
          ),
        }))}
      />
      {finished.length > 0 && query === "" && (
        <div className="col-span-full py-1.5">
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={finishedShown}
            onClick={() => context.onFull("finished threads", !finishedShown)}
          >
            {finishedShown
              ? "Hide threads whose goals are done"
              : `${finished.length} more ${finished.length === 1 ? "thread" : "threads"} whose goals are done`}
          </Button>
        </div>
      )}
      {groups.length > 0 && (
        <Sections
          {...{ layout, context, fold }}
          searched={query !== ""}
          sections={groups.map((group) => ({
            ...group,
            key: group.name,
            heading: (
              <span className="text-sm font-semibold text-muted-foreground">{group.name}</span>
            ),
            open: null,
          }))}
        />
      )}
      {talks.length > 0 && <Conversations threads={talks} context={context} />}
    </>
  );
}

function OpenThread({ thread, short }: { thread: ScopedThreadRef; short: boolean }) {
  const link = <ThreadOpenLink thread={thread} aria-label="Open thread" />;
  if (!short)
    return (
      <Button size="xs" variant="ghost-muted" render={link}>
        Open thread
      </Button>
    );
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="icon-xs" variant="ghost-muted" render={link} />}>
        <ArrowUpRightIcon />
      </TooltipTrigger>
      <TooltipPopup>Open thread. {OPEN_BESIDE_HINT}</TooltipPopup>
    </Tooltip>
  );
}

function Conversations({
  threads,
  context,
}: {
  threads: readonly EnvironmentThreadShell[];
  context: CardsContext;
}) {
  const waitingCards = new Set<string>(useAtomValue(waitingCardsEnvironmentIdsAtom));
  const full = context.full.has("conversations");
  const states = useThreadStates(full ? threads : threads.slice(0, CONVERSATIONS), waitingCards);
  const left = threads.length - CONVERSATIONS;
  return (
    <section aria-label="Conversations" className="col-span-full flex flex-col gap-1 py-2.5">
      <h3 className="flex items-baseline gap-1.5 text-sm font-semibold">
        Conversations
        <span className="text-xs font-normal text-muted-foreground tabular-nums">
          {threads.length}
        </span>
      </h3>
      <ul className="-mx-1.5 grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-x-2">
        {states.map(({ of: thread, state, running, need, lastKnown }) => (
          <li key={laneKey(thread.environmentId, thread.id)} className="min-w-0">
            <ThreadOpenLink
              thread={scopeThreadRef(thread.environmentId, thread.id)}
              className="flex min-w-0 items-start gap-2 rounded-lg px-1.5 py-1.5 text-sm leading-5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:py-2.5"
            >
              <span className="flex h-5 shrink-0 items-center">
                <ThreadGlyph
                  threadId={thread.id}
                  seed={thread.glyphSeed}
                  className="size-4"
                  working={running}
                  decorative
                  tight
                />
              </span>
              <span className="min-w-0 flex-1">
                <ShortName text={thread.title} className="block" />
                {need && <SidebarNeedLine need={need} />}
              </span>
              {state && (
                <span className="flex h-5 shrink-0 items-center">
                  <WorkStatusMark status={state} size="xs" lastKnown={lastKnown} />
                </span>
              )}
            </ThreadOpenLink>
          </li>
        ))}
      </ul>
      {left > 0 && (
        <div>
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={full}
            onClick={() => context.onFull("conversations", !full)}
          >
            {full ? "Show fewer" : `${left} more`}
          </Button>
        </div>
      )}
    </section>
  );
}

function LoadingLanes({ narrow }: { narrow: boolean }) {
  return (
    <div role="status" aria-label="Loading lanes" className="grid grid-cols-6 gap-2.5 pt-8">
      {LANES.slice(0, narrow ? 2 : undefined).map(({ id }) => (
        <div key={id} className={cn("flex flex-col gap-2", narrow && "col-span-full")}>
          <Skeleton shape="card" className="h-16" />
          <Skeleton shape="card" className="h-16" />
        </div>
      ))}
    </div>
  );
}

function Unanswered({
  environmentId,
  label,
  lastKnown,
}: {
  environmentId: EnvironmentId;
  label: string | undefined;
  /** An earlier answer still shows. */
  lastKnown: boolean;
}) {
  const refresh = useAtomRefresh(goalLanesQuery({ environmentId, input: {} }));
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-2 py-1 text-xs text-muted-foreground"
    >
      Could not read how far the goals {label ? `on ${label} ` : ""}are, so they stand{" "}
      {lastKnown ? "as last known" : "without a stage"}.
      <Button size="xs" variant="ghost-muted" onClick={refresh}>
        Retry
      </Button>
    </p>
  );
}
