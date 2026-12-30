import { ExactTime } from "../ExactTime";
import { useAtomMount } from "@effect/atom-react";
import { goalSettled } from "@weave/client-runtime/goals";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { goalAskDetail, type GoalAsk } from "@weave/client-runtime/goal-brief";
import { WORK_STATUS, type WorkStatus } from "@weave/client-runtime/work-status";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { GoalLane } from "@weave/contracts";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { contributorName } from "../initiative/goalPhases.logic";
import { useOpenAsk } from "../initiative/GoalAnswers";
import { ReviewMark } from "../initiative/ReviewMark";
import { RelativeTime } from "../RelativeTime";
import { ThreadGlyph } from "../ThreadGlyph";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import {
  cardSays,
  foldedCards,
  laneKey,
  laneName,
  LANES,
  type LaneBoard,
  type LaneCard,
} from "./lanes.logic";
import { heldQuestionsAtom } from "./lanesState";

/** Hues that no status uses, so an arc's colour never looks like a warning. */
const ARC_HUES = [
  { text: "text-sky-700 dark:text-sky-300", edge: "border-s-sky-500", dot: "bg-sky-500" },
  {
    text: "text-violet-700 dark:text-violet-300",
    edge: "border-s-violet-500",
    dot: "bg-violet-500",
  },
  { text: "text-teal-700 dark:text-teal-300", edge: "border-s-teal-500", dot: "bg-teal-500" },
  { text: "text-pink-700 dark:text-pink-300", edge: "border-s-pink-500", dot: "bg-pink-500" },
  {
    text: "text-indigo-700 dark:text-indigo-300",
    edge: "border-s-indigo-500",
    dot: "bg-indigo-500",
  },
  { text: "text-lime-700 dark:text-lime-300", edge: "border-s-lime-600", dot: "bg-lime-600" },
  {
    text: "text-fuchsia-700 dark:text-fuchsia-300",
    edge: "border-s-fuchsia-500",
    dot: "bg-fuchsia-500",
  },
  { text: "text-cyan-700 dark:text-cyan-300", edge: "border-s-cyan-500", dot: "bg-cyan-500" },
] as const;
export const arcHue = (hue: number) => ARC_HUES[hue % ARC_HUES.length]!;

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export interface CardsContext {
  readonly threads: ReadonlyMap<string, EnvironmentThreadShell>;
  /** Names each card's arc, where the cards of several stand together. */
  readonly arcs: boolean;
  /** The groups of cards that show all of them, by section and lane. */
  readonly full: ReadonlySet<string>;
  readonly onFull: (group: string, full: boolean) => void;
  readonly onGoal: (card: LaneCard) => void;
}

const TONE = {
  ask: workStatusTextClass("needs you"),
  bad: workStatusTextClass("blocked"),
  work: "text-muted-foreground",
  quiet: "text-muted-foreground",
} as const;
/** What a card shows whole in its narrowest lane. A card that hides nothing has no tooltip. */
const SHORT_NAME = 40;
const SHORT_LINE = 32;
const MARKED: ReadonlySet<WorkStatus> = new Set(["needs you", "broken", "blocked", "paused"]);

function Card({
  card,
  context,
  lanes = false,
}: {
  card: LaneCard;
  context: CardsContext;
  /** Says which lanes a wide card covers, where they do not stand side by side. */
  lanes?: boolean;
}) {
  const { goal, arc, parent, line, state, span, apart, environmentId } = card;
  const says = cardSays(card);
  const openAsk = useOpenAsk();
  const ask = firstAsk(line);
  const hue = arcHue(card.hue);
  const done = goalSettled(goal);
  const running = state?.running ?? [];
  const planned = done ? [] : (state?.planned ?? []);
  const { lastKnown } = card;
  const mark: WorkStatus | null = MARKED.has(line.status)
    ? line.status
    : says.tone === "work"
      ? "working"
      : (says.mark ?? null);
  const above = context.arcs ? arc.name : parent?.name;
  const covered =
    lanes && span !== null && span.from !== span.to
      ? LANES.slice(span.from, span.to + 1).map(({ name }) => name)
      : [];
  return (
    <article
      className={cn(
        "relative flex min-w-0 flex-col gap-1 rounded-lg border border-s-3 bg-card dark:bg-foreground/4 px-2.5 py-2 text-start shadow-xs/5 transition-colors hover:bg-accent/60",
        hue.edge,
        (done || span === null) && "bg-transparent shadow-none dark:bg-transparent",
        span === null && "border-dashed border-e-input border-y-input",
      )}
    >
      {above !== undefined && (
        <p
          className={cn(
            "truncate text-2xs leading-4",
            context.arcs ? cn("font-medium", hue.text) : "text-muted-foreground",
          )}
        >
          {above}
        </p>
      )}
      <Tooltip
        disabled={
          says.tone !== "ask" && goal.name.length <= SHORT_NAME && says.text.length <= SHORT_LINE
        }
      >
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={() => context.onGoal(card)}
              className={cn(
                "cursor-pointer text-start text-sm leading-5 outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
                done ? "text-muted-foreground" : "font-medium",
                lastKnown && "text-muted-foreground",
              )}
            />
          }
        >
          <span className="line-clamp-3 wrap-anywhere">{goal.name}</span>
        </TooltipTrigger>
        <TooltipPopup className="max-w-80 break-words">
          <p className="font-medium">{goal.name}</p>
          <p>{parent ? `${arc.name} / ${parent.name}` : arc.name}</p>
          <p>
            <SaidText line={line} text={says.text} />
            {says.at !== undefined && (
              <>
                , <ExactTime at={says.at} />
              </>
            )}
          </p>
        </TooltipPopup>
      </Tooltip>
      <div className={cn("flex min-w-0 items-start gap-1.5 text-xs leading-4", TONE[says.tone])}>
        {mark && (
          <span className="flex h-4 shrink-0 items-center">
            <WorkStatusMark status={mark} text={WORK_STATUS[mark].word} size="xs" decorative />
          </span>
        )}
        {/* Above the card's own press. It waits for nobody, so it moves and colours nothing here. */}
        <span className="relative z-10 flex h-4 shrink-0 items-center empty:hidden">
          <ReviewMark environmentId={environmentId} goals={[goal]} goalId={goal.id} />
        </span>
        {ask ? (
          <button
            type="button"
            onClick={() => openAsk(ask)}
            className={cn(
              "relative z-10 line-clamp-2 min-w-0 cursor-pointer rounded-sm text-start wrap-anywhere hover:underline",
              FOCUS,
            )}
          >
            <SaidText line={line} text={says.text} />
          </button>
        ) : (
          <span className="line-clamp-2 min-w-0 wrap-anywhere">
            <SaidText line={line} text={says.text} />
          </span>
        )}
        {says.more ? <span className="shrink-0 tabular-nums">+{says.more}</span> : null}
        {says.at !== undefined && (
          <time
            dateTime={says.at}
            className="ms-auto shrink-0 whitespace-nowrap text-2xs leading-4 tabular-nums text-muted-foreground"
          >
            <RelativeTime timestamp={says.at} />
          </time>
        )}
      </div>
      {apart.length > 0 && (
        <p className="text-xs leading-4 text-muted-foreground">
          Also in {apart.map(laneName).join(" and ")}. Maybe these are two goals.
        </p>
      )}
      {(running.length > 0 ||
        (state?.unfixed ?? 0) > 0 ||
        goal.trackerLinks.length > 0 ||
        planned.length > 0 ||
        covered.length > 0) && (
        <div className="flex min-w-0 flex-wrap items-center gap-1 pt-0.5">
          {running.map(({ threadId }) => {
            const shell = context.threads.get(laneKey(environmentId, threadId));
            const name = shell
              ? contributorName({
                  subagent: shell.lineage.relationshipToParent === "subagent",
                  title: shell.title,
                })
              : "Thread";
            return (
              <Tooltip key={threadId}>
                <TooltipTrigger
                  render={
                    <ThreadOpenLink
                      thread={{ environmentId, threadId }}
                      aria-label={`Open ${name}`}
                      className={cn(
                        "relative z-10 flex size-6 items-center justify-center rounded-md hover:bg-accent pointer-coarse:size-9",
                        FOCUS,
                      )}
                    />
                  }
                >
                  <ThreadGlyph
                    threadId={threadId}
                    seed={shell?.glyphSeed}
                    className="size-4"
                    working={!lastKnown}
                    decorative
                    tight
                  />
                </TooltipTrigger>
                <TooltipPopup className="max-w-80 break-words">{name}</TooltipPopup>
              </Tooltip>
            );
          })}
          {covered.length > 0 && <Chip>{covered.join(" + ")}</Chip>}
          {state !== undefined && state.unfixed > 0 && <Chip>{state.unfixed} to fix</Chip>}
          {planned[0] && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="relative z-10 min-w-0 truncate rounded-sm border border-dashed border-input px-1.5 text-2xs leading-4 text-muted-foreground" />
                }
              >
                Planned: {planned[0].name}
                {planned.length > 1 && ` +${planned.length - 1}`}
              </TooltipTrigger>
              <TooltipPopup className="max-w-80 break-words">
                Planned: {planned.map(({ name }) => name).join(", then ")}
              </TooltipPopup>
            </Tooltip>
          )}
          {goal.trackerLinks.slice(0, 3).map(({ id, key, title, url }) =>
            url && /^https?:\/\//i.test(url) ? (
              <Tooltip key={id}>
                <TooltipTrigger
                  render={
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(
                        "relative z-10 min-w-0 rounded-sm hover:underline pointer-coarse:py-2",
                        FOCUS,
                      )}
                    />
                  }
                >
                  <Chip>{key}</Chip>
                </TooltipTrigger>
                <TooltipPopup className="max-w-80 break-words">{title ?? key}</TooltipPopup>
              </Tooltip>
            ) : (
              <Chip key={id}>{key}</Chip>
            ),
          )}
          {goal.trackerLinks.length > 3 && <Chip>+{goal.trackerLinks.length - 3}</Chip>}
        </div>
      )}
    </article>
  );
}

const firstAsk = ({ note }: LaneCard["line"]) => (note?.kind === "ask" ? note.asks[0] : undefined);

/** What a card says. A question comes with its first words, and its thread holds the rest. */
function SaidText({ line, text }: { line: LaneCard["line"]; text: string }) {
  const ask = firstAsk(line);
  return ask?.kind === "question" ? <QuestionText ask={ask} /> : text;
}

function QuestionText({ ask }: { ask: GoalAsk }) {
  const { workspace } = useThreadQuestionsWorkspace(ask.thread, true);
  useAtomMount(heldQuestionsAtom(scopedThreadKey(ask.thread)));
  return goalAskDetail(ask, workspace?.questions).text;
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="block min-w-0 truncate rounded-sm bg-muted px-1.5 text-2xs leading-4.5 text-muted-foreground tabular-nums">
      {children}
    </span>
  );
}

/** Finished goals are there to look back at, so only the last few stand among the others. */
const SHOWN = { done: 3, other: 24 } as const;

function Cards({
  cards,
  group,
  limit = SHOWN.other,
  lanes = false,
  context,
}: {
  cards: readonly LaneCard[];
  group: string;
  limit?: number;
  lanes?: boolean;
  context: CardsContext;
}) {
  const full = context.full.has(group);
  const folded = foldedCards(cards, limit);
  const left = cards.length - folded.length;
  return (
    <>
      {(full ? cards : folded).map((card) => (
        <Card key={card.key} card={card} context={context} lanes={lanes} />
      ))}
      {left > 0 && (
        <div>
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={full}
            onClick={() => context.onFull(group, !full)}
          >
            {full ? "Show fewer" : `${left} more`}
          </Button>
        </div>
      )}
    </>
  );
}

const limitOf = (lane: GoalLane) => (lane === "done" ? SHOWN.done : SHOWN.other);

/** The lanes with their cards: side by side as rows of the page's grid, or one under another. */
export function Lanes({
  board,
  section,
  narrow,
  context,
}: {
  board: LaneBoard;
  section: string;
  narrow: boolean;
  context: CardsContext;
}) {
  const { blocks, unknown } = board;
  if (narrow)
    return (
      <div className="flex flex-col gap-3">
        {LANES.map(({ id, name }, at) => {
          const cards = blocks.flatMap(({ wide, columns }) => [
            ...wide.filter(({ span }) => span?.from === at),
            ...columns.flatMap((column) => (column.lane === id ? column.cards : [])),
          ]);
          return (
            cards.length > 0 && (
              <section key={id} aria-label={name} className="flex flex-col gap-1.5">
                <LaneHeading name={name} count={cards.length} />
                <Cards
                  cards={cards}
                  group={`${section} ${id}`}
                  limit={limitOf(id)}
                  context={context}
                  lanes
                />
              </section>
            )
          );
        })}
        {unknown.length > 0 && (
          <section aria-label="No stage yet" className="flex flex-col gap-1.5">
            <LaneHeading name="No stage yet" count={unknown.length} />
            <Cards cards={unknown} group={`${section} unknown`} limit={6} context={context} />
          </section>
        )}
      </div>
    );
  return (
    <>
      <div className="col-span-full grid grid-cols-subgrid items-start">
        {blocks.map(({ from, to, wide, columns }) => (
          <div
            key={from}
            className="grid grid-cols-subgrid items-start gap-y-2"
            style={{ gridColumn: `${from + 1} / ${to + 2}` }}
          >
            {wide.map((card) => (
              <div
                key={card.key}
                className="min-w-0"
                style={{
                  gridColumn: `${card.span!.from - from + 1} / ${card.span!.to - from + 2}`,
                }}
              >
                <Card card={card} context={context} />
              </div>
            ))}
            {columns.map(
              ({ lane, cards }, index) =>
                cards.length > 0 && (
                  <section
                    key={lane}
                    aria-label={laneName(lane)}
                    className="flex min-w-0 flex-col gap-2"
                    style={{ gridColumn: index + 1 }}
                  >
                    <Cards
                      cards={cards}
                      group={`${section} ${lane}`}
                      limit={limitOf(lane)}
                      context={context}
                    />
                  </section>
                ),
            )}
          </div>
        ))}
      </div>
      {unknown.length > 0 && (
        <section aria-label="No stage yet" className="col-span-full flex flex-col gap-1.5 pt-1">
          <LaneHeading name="No stage yet" count={unknown.length} />
          <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] items-start gap-2">
            <Cards cards={unknown} group={`${section} unknown`} limit={8} context={context} />
          </div>
        </section>
      )}
    </>
  );
}

function LaneHeading({ name, count }: { name: string; count: number }) {
  return (
    <p className="flex items-baseline gap-1.5 text-xs leading-5 font-medium text-muted-foreground">
      {name}
      <span className="font-normal tabular-nums">{count}</span>
    </p>
  );
}

const MAX_DOTS = 6;

/** A folded section's goals as dots under their lanes. */
export function FoldedLanes({ board, narrow }: { board: LaneBoard; narrow: boolean }) {
  const counts = board.counts.map(({ lane, cards }) => ({ lane, name: laneName(lane), cards }));
  const shown = narrow
    ? [
        ...counts.filter(({ cards }) => cards.length > 0),
        ...(board.unknown.length > 0
          ? [{ lane: "unknown", name: "No stage yet", cards: board.unknown }]
          : []),
      ]
    : counts;
  return (
    <div
      aria-hidden
      className={
        narrow
          ? "flex flex-wrap gap-x-3 gap-y-0.5"
          : "col-span-full grid grid-cols-subgrid items-center"
      }
    >
      {shown.map(({ lane, name, cards }) => (
        <span
          key={lane}
          className="flex min-h-4 min-w-0 items-center gap-1 text-2xs leading-4 text-muted-foreground tabular-nums"
        >
          {lane !== "done" &&
            cards
              .slice(0, MAX_DOTS)
              .map(({ key, hue, line, lastKnown }) => (
                <span
                  key={key}
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    line.status === "needs you"
                      ? "bg-warning"
                      : line.status === "blocked"
                        ? "bg-destructive"
                        : lastKnown
                          ? "bg-muted-foreground/60"
                          : arcHue(hue).dot,
                  )}
                />
              ))}
          {cards.length > 0 && (narrow ? `${cards.length} ${name.toLowerCase()}` : cards.length)}
        </span>
      ))}
    </div>
  );
}

/** A name that is cut where room runs out, and told in full on hover. */
export function ShortName({
  text,
  className,
  wraps = false,
}: {
  text: string;
  className: string;
  /** Takes a second line before it is cut, but in a folded row it stays on one. */
  wraps?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "min-w-0",
              wraps
                ? "line-clamp-2 wrap-anywhere in-aria-[expanded=false]:line-clamp-1"
                : "truncate",
              className,
            )}
          />
        }
      >
        {text}
      </TooltipTrigger>
      <TooltipPopup className="max-w-80 break-words">{text}</TooltipPopup>
    </Tooltip>
  );
}
