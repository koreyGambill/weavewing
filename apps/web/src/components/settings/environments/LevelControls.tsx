import { channelSlugFor, FeedPostChannels } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { LockIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import {
  ARRIVAL_LABELS,
  LINK_LEVEL_CHOICES,
  REACH_LEVEL_LABELS,
  type ReachLevel,
  type ReachSquare,
  type SquareState,
  renewOffer,
  squareKey,
} from "./reachModel.logic";
import type { SquareChangeState } from "./useSquareChange";

const LEVEL_TONE: Record<ReachLevel, string> = {
  "full-access": "text-success",
  auto: "text-success",
  "auto-accept-edits": "text-warning",
  "approval-required": "text-warning",
  "can-change": "text-warning",
  custom: "text-warning",
  "read-only": "text-info",
  "post-to-feeds": "text-info",
};

const LEVEL_GLYPH: Record<ReachLevel, string> = {
  "full-access": "●",
  auto: "●",
  "auto-accept-edits": "◐",
  "approval-required": "◐",
  "can-change": "◐",
  custom: "◐",
  "read-only": "○",
  "post-to-feeds": "◇",
};

/** One square's state as a glyph, with its words for screen readers. */
export function SquareGlyph({ state }: { readonly state: SquareState }) {
  switch (state.kind) {
    case "self":
      return <span className="text-2xs">itself</span>;
    case "none":
      return <span aria-label="No access">–</span>;
    case "no-path":
      return <span className="text-2xs">no path</span>;
    case "unknown":
      return <span aria-label="Unknown">?</span>;
    case "level":
      return (
        <span
          className={cn(LEVEL_TONE[state.level], state.broken !== null && "opacity-50")}
          aria-label={`${REACH_LEVEL_LABELS[state.level]}${state.broken ? `, ${state.broken}` : ""}`}
        >
          {LEVEL_GLYPH[state.level]}
          {state.broken !== null ? <span className="text-destructive">!</span> : null}
        </span>
      );
  }
}

export const GRID_LEGEND: ReadonlyArray<{
  readonly glyph: ReactNode;
  readonly label: string;
  readonly tone: string;
}> = [
  { glyph: "●", label: "Full access", tone: "text-success" },
  { glyph: "◐", label: "Ask before changes", tone: "text-warning" },
  { glyph: "○", label: "View only", tone: "text-info" },
  { glyph: "◇", label: "Post to feeds", tone: "text-info" },
  { glyph: "–", label: "No access", tone: "text-muted-foreground" },
  { glyph: "no path", label: "Nothing can reach it", tone: "text-muted-foreground" },
  { glyph: "?", label: "Unknown here", tone: "text-muted-foreground" },
  { glyph: "!", label: "Expired or refused", tone: "text-destructive" },
  {
    glyph: <LockIcon className="inline size-3" />,
    label: "Set on that machine",
    tone: "text-muted-foreground",
  },
];

/**
 * "From X to Y: level", the sentence every square and line is read as. An uncertain line says so
 * instead of repeating a level that may no longer hold.
 */
export function squareSentence(square: ReachSquare, uncertain = false): string {
  const { state } = square;
  if (state.kind === "self") return `${square.from.label} itself`;
  const level = uncertain
    ? "Uncertain"
    : state.kind === "level"
      ? `${REACH_LEVEL_LABELS[state.level]}${state.broken === "expired" ? " (expired)" : state.broken === "unauthorized" ? ` (refused by ${square.to.label})` : ""}`
      : state.kind === "none"
        ? "No access"
        : state.kind === "no-path"
          ? "No path"
          : state.kind === "unknown"
            ? "Unknown"
            : "itself";
  return `From ${square.from.label} to ${square.to.label}: ${level}`;
}

export function ArrivalTag({ square }: { readonly square: ReachSquare }) {
  const arrival = square.arrivedVia;
  if (arrival === null) return null;
  const tag = (
    <span className="rounded-sm border border-border px-1 text-2xs whitespace-nowrap text-muted-foreground">
      {ARRIVAL_LABELS[arrival]}
    </span>
  );
  return square.arrivedFrom === null ? (
    tag
  ) : (
    <Tooltip>
      <TooltipTrigger render={tag} />
      <TooltipPopup side="top">{square.arrivedFrom}</TooltipPopup>
    </Tooltip>
  );
}

/** The confirm strip, progress or failure of a change to one square, where it was clicked. */
export function SquareChangeStatus({
  change,
  square,
}: {
  readonly change: SquareChangeState;
  readonly square: ReachSquare;
}) {
  const key = squareKey(square.from.id, square.to.id);
  // A line the wizard or nothing has changed yet shows its outcome on the map.
  if ((change.placeOf.get(key) ?? "map") !== change.place) return null;
  if (change.pending?.key === key) {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs" role="status">
        <span className="basis-full text-warning-foreground">{change.pending.plan.sentence}</span>
        <Button
          size="xs"
          variant="default"
          disabled={change.busyKey !== null}
          onClick={change.confirm}
          autoFocus
        >
          Confirm
        </Button>
        <Button size="xs" variant="outline" onClick={change.cancel}>
          Cancel
        </Button>
      </div>
    );
  }
  if (change.busyKey === key) {
    return (
      <p className="mt-1.5 text-xs text-muted-foreground" role="status">
        Working…
      </p>
    );
  }
  const error = change.errors.get(key);
  if (!error) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs" role="alert">
      <span className="basis-full text-destructive">{error}</span>
      {change.uncertain.has(key) ? (
        <Button
          size="xs"
          variant="default"
          disabled={change.busyKey !== null}
          onClick={() => change.linkAgain(key)}
        >
          Link again
        </Button>
      ) : null}
    </div>
  );
}

/** The level buttons for one square, in a fixed order so nothing moves after a click. */
export function LevelChoices({
  change,
  square,
}: {
  readonly change: SquareChangeState;
  readonly square: ReachSquare;
}) {
  const uncertain = change.uncertain.has(squareKey(square.from.id, square.to.id));
  // undefined presses nothing, so an uncertain line does not look like it kept a level.
  const current = uncertain ? undefined : square.state.kind === "level" ? square.state.level : null;
  const busy = change.busyKey !== null;
  const { changes } = square;
  const [choosingFeeds, setChoosingFeeds] = useState(false);
  const feedsShown = choosingFeeds || current === "post-to-feeds";
  // A Post to feeds line edits its feeds on the receiving server, which needs only that server.
  const canSetFeeds =
    current === "post-to-feeds" ? changes.lockedReason === null : changes.canRelink;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {LINK_LEVEL_CHOICES.map((level) => (
          <Button
            key={level}
            size="xs"
            variant={current === level ? "secondary" : "outline"}
            aria-pressed={level === "post-to-feeds" ? feedsShown : current === level}
            disabled={busy || (level === "post-to-feeds" ? !canSetFeeds : !changes.canRelink)}
            onClick={() =>
              level === "post-to-feeds"
                ? setChoosingFeeds(current !== "post-to-feeds" && !choosingFeeds)
                : change.request(square, level)
            }
          >
            {REACH_LEVEL_LABELS[level]}
          </Button>
        ))}
        <Button
          size="xs"
          variant={current === null ? "secondary" : "outline"}
          aria-pressed={current === null}
          disabled={busy || !changes.canRemove}
          onClick={() => change.request(square, "none")}
        >
          No access
        </Button>
      </div>
      {feedsShown && canSetFeeds ? (
        <FeedsField
          key={(square.feedChannels ?? []).join(",")}
          initial={square.feedChannels ?? []}
          posted={current === "post-to-feeds"}
          busy={busy}
          from={square.from.label}
          onSubmit={(feeds) => change.request(square, { feeds })}
        />
      ) : null}
    </div>
  );
}

const isFeedPostChannels = Schema.is(FeedPostChannels);

/** Channel names typed with commas or spaces, as the slugs a grant stores. */
export const parseFeeds = (text: string) => [
  ...new Set(
    text
      .split(/[,\s]+/u)
      .map(channelSlugFor)
      .filter((slug) => slug.length > 0),
  ),
];

/** The channels a Post to feeds line may post to, with the button that sets them. */
export function FeedsField({
  initial,
  posted,
  busy,
  from,
  onSubmit,
}: {
  readonly initial: ReadonlyArray<string>;
  /** Whether the line already posts to feeds, so saving changes its feeds rather than its level. */
  readonly posted: boolean;
  readonly busy: boolean;
  readonly from: string;
  readonly onSubmit: (feeds: FeedPostChannels) => void;
}) {
  const inputId = useId();
  const [text, setText] = useState(initial.join(", "));
  const feeds = parseFeeds(text);
  const valid = isFeedPostChannels(feeds);
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !busy) onSubmit(feeds);
      }}
    >
      <label htmlFor={inputId} className="block text-xs font-medium">
        Channels it may post to
      </label>
      <div className="flex items-center gap-1.5">
        <Input
          id={inputId}
          size="sm"
          value={text}
          placeholder="shared-work, releases"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setText(event.currentTarget.value)}
        />
        <Button size="xs" type="submit" disabled={busy || !valid}>
          {posted ? "Save channels" : "Allow posting"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {text.trim().length > 0 && !valid
          ? "Up to 20 channels, and never alerts."
          : `${from} may post to these channels and do nothing else there. A channel that does not exist yet is created by its first post. Its posts are marked as from ${from}.`}
      </p>
    </form>
  );
}

/**
 * Whether a line needs renewing and the days left on one about to expire. An uncertain line
 * offers neither, since Link again is its way out.
 */
export function renewalOf(square: ReachSquare, change: SquareChangeState) {
  const { state } = square;
  if (state.kind !== "level" || change.uncertain.has(squareKey(square.from.id, square.to.id))) {
    return { offer: null, daysLeft: null };
  }
  return { offer: renewOffer(square), daysLeft: state.expiresInDays };
}

export const expiryText = (days: number) => `expires in ${days} ${days === 1 ? "day" : "days"}`;

/**
 * The words for a link that is expired, refused or about to expire, with its renewal offer, or
 * null for one that needs nothing. An uncertain line gets none, since Link again is its way out.
 */
export function renewalAlert(square: ReachSquare, change: SquareChangeState) {
  const { state } = square;
  if (state.kind !== "level" || change.uncertain.has(squareKey(square.from.id, square.to.id))) {
    return null;
  }
  const { offer, daysLeft } = renewalOf(square, change);
  const text =
    state.broken === "expired"
      ? "expired"
      : state.broken === "unauthorized"
        ? "refused"
        : daysLeft !== null
          ? expiryText(daysLeft)
          : null;
  return text === null ? null : { text, offer };
}

/** Links again at the line's own level, with a fresh code from the receiving server. */
export function RenewButton({
  change,
  square,
}: {
  readonly change: SquareChangeState;
  readonly square: ReachSquare;
}) {
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={change.busyKey !== null}
      onClick={() => change.request(square, "renew")}
    >
      Renew
    </Button>
  );
}
