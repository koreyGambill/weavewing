import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import type { ChannelPostsPage } from "@weave/contracts";
import { channelFlow, isUnreadMessage } from "@weave/shared/channelFlow";
import {
  alertReadThrough,
  channelReadState,
  isChannelPostSnoozed,
} from "@weave/shared/feedPostState";
import { AsyncResult } from "effect/reactivity";
import { CheckIcon, ChevronLeftIcon, Undo2Icon } from "lucide-react";
import { useRef, useState, type PointerEvent, type ReactNode, type Ref } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { channelHeads, type ChannelEntry } from "../../state/channels";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import type { MutateChannel } from "./ChannelMessage";
import { MessageList, type ChannelAccess } from "./ChannelMessageList";
import type { ChannelRow } from "./channelRows";
import { mergeChannelPosts } from "./channelScrollback";

const CARD_POSTS = 100;
const SHOWN = 3;
/** How far a card is dragged before letting go decides. */
const DECIDES_AT = 90;
const FLIES_FOR_MS = 200;

type Decision = {
  read: boolean;
  /** When, by `performance.now()`. */
  at: number;
  /** What the card knew, so news that came later stays unread. */
  pages: readonly { entry: ChannelEntry; page: ChannelPostsPage }[];
};

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Goes through the channels with news, one card each: right marks a channel as read, left keeps it
 * unread. Nothing is saved before it closes, so every step can be taken back.
 */
export function CatchUp({
  rows,
  access,
  utc,
  mutate,
  close,
}: {
  rows: readonly ChannelRow[];
  access: ChannelAccess;
  utc: boolean;
  mutate: MutateChannel;
  close: () => void;
}) {
  // The channels as they stood, so a card never empties under the reader.
  const [cards] = useState(() => rows.filter(({ unread }) => unread > 0));
  const [decisions, setDecisions] = useState<readonly Decision[]>([]);
  const row = cards[decisions.length];
  const next = cards[decisions.length + 1];
  const now = minuteTickMs(useNowMinute());
  const entries = row?.entries ?? [];
  const heads = useAtomValue(
    channelHeads(
      JSON.stringify(
        entries.map(({ environmentId, channel }) => ({
          environmentId,
          input: { channelId: channel.id, limit: CARD_POSTS },
        })),
      ),
    ),
  );
  const pages = entries.flatMap((entry, index) => {
    const page = AsyncResult.getOrElse(heads[index]!, () => null);
    return page ? [{ entry, page }] : [];
  });
  const loading = pages.length < entries.length;
  const failed = heads.some((result) => AsyncResult.isFailure(result));
  const states = new Map(entries.map(({ key, channel }) => [key, channelReadState(channel)]));
  const unread = channelFlow(
    mergeChannelPosts(pages.map(({ entry, page }) => ({ key: entry.key, posts: page.posts }))),
  ).filter((message) => isUnreadMessage(message, states.get(message.sourceKey)!));
  const shown = unread.slice(-SHOWN);
  // More than a card loads, and what came since it opened, both belong to it.
  const count = Math.max(row?.unread ?? 0, unread.length);
  const earlier = count - shown.length;
  const readTo = ({ channel }: ChannelEntry, page: ChannelPostsPage) =>
    channel.kind === "alerts" && !channelReadState(channel).single
      ? alertReadThrough(page, channel.readThroughPostId ?? 0, now)
      : page.posts[0]?.id;
  const writable = pages.filter(({ entry }) => access.get(entry.environmentId)?.write);
  const canMark = writable.some(
    ({ entry, page }) => readTo(entry, page) !== undefined || entry.channel.unreadAnswers,
  );
  const whyNot =
    loading || failed || canMark || !row
      ? null
      : writable.length === 0
        ? "You can only read here, not mark anything as read."
        : writable.some(({ page }) => page.posts.some((post) => isChannelPostSnoozed(post, now)))
          ? "Alerts are read in order here, and the oldest new one is snoozed."
          : "Alerts are read in order here, and more are new than fit on this card.";

  const dialog = useRef<HTMLDivElement>(null);
  const settle = (next: (current: readonly Decision[]) => readonly Decision[]) => {
    setDecisions(next);
    // The pressed button may go with this step, and the arrow keys need the focus to stay in here.
    dialog.current?.focus({ preventScroll: true });
  };
  const card = useRef<HTMLDivElement>(null);
  const flying = useRef(false);
  /** False where it cannot be decided so, and the card stays. */
  const decide = (read: boolean): boolean => {
    const node = card.current;
    // Nobody can have read messages that do not show yet.
    if (!node || flying.current || (read && (loading || !canMark))) return false;
    void fly(node, read);
    return true;
  };
  const fly = async (node: HTMLElement, read: boolean) => {
    flying.current = true;
    if (!reducedMotion()) {
      const side = read ? 1 : -1;
      await node.animate(
        { transform: `translateX(${side * 130}%) rotate(${side * 14}deg)`, opacity: 0 },
        { duration: FLIES_FOR_MS, easing: "ease-in", fill: "forwards" },
      ).finished;
    }
    flying.current = false;
    settle((current) => [...current, { read, at: performance.now(), pages }]);
  };
  const undo = () => {
    if (!flying.current) settle((current) => current.slice(0, -1));
  };
  const finish = () => {
    for (const { entry, page, at } of decisions.flatMap(({ read, at, pages }) =>
      read ? pages.map((item) => ({ ...item, at })) : [],
    )) {
      const { environmentId, channel } = entry;
      if (!access.get(environmentId)?.write) continue;
      const { single, position } = channelReadState(channel);
      const postId = readTo(entry, page);
      if (postId !== undefined && (single || postId > position))
        void mutate(environmentId, {
          type: "channel.mark-read",
          channelId: channel.id,
          postId,
          ...(single ? { everything: true, decidedMsAgo: Math.round(performance.now() - at) } : {}),
        });
      if (channel.unreadAnswers)
        void mutate(environmentId, {
          type: "channel.mark-answers-read",
          channelId: channel.id,
          answerId: channel.unreadAnswers.answerId,
        });
    }
    close();
  };
  const read = decisions.filter((decision) => decision.read).length;
  return (
    <div
      role="dialog"
      aria-modal
      aria-label="Catch up"
      tabIndex={-1}
      ref={(node) => {
        dialog.current = node;
        node?.focus({ preventScroll: true });
      }}
      className="absolute inset-0 z-30 flex flex-col items-center overflow-x-hidden overflow-y-auto p-3 outline-none scrollbar-gutter-both"
      onClick={(event) => {
        if (event.target === event.currentTarget) finish();
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") decide(true);
        else if (event.key === "ArrowLeft") decide(false);
        else if (event.key === "z") undo();
        else if (event.key === "Escape") finish();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="grid w-full max-w-md grid-cols-[minmax(0,1fr)] gap-3">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center">
          <div className="-ms-1.5">
            <Button size="sm" variant="ghost" onClick={finish}>
              <ChevronLeftIcon aria-hidden />
              Back
            </Button>
          </div>
          <p aria-live="polite" className="text-xs text-muted-foreground">
            {row ? (
              <>
                <span className="sr-only">
                  {row.name}, {count} new,{" "}
                </span>
                <span>{`${decisions.length + 1} of ${cards.length}`}</span>
              </>
            ) : null}
          </p>
        </div>
        <div className="relative h-88">
          {next ? (
            <div
              aria-hidden
              className="absolute inset-0 translate-y-3 scale-96 overflow-hidden rounded-2xl border bg-popover p-4"
            >
              <CardHeading row={next} count={next.unread} />
            </div>
          ) : null}
          {row ? (
            <SwipeCard key={row.key} ref={card} onDecide={decide}>
              <CardHeading row={row} count={count} />
              <div className="pointer-events-none -mx-4 min-h-0 flex-1 overflow-hidden border-t">
                {shown.length > 0 ? (
                  <MessageList
                    messages={shown}
                    entries={new Map(entries.map((entry) => [entry.key, entry]))}
                    rows={[row]}
                    together={false}
                    isUnread={() => false}
                    newKey={undefined}
                    quiet
                    access={NO_ACCESS}
                    utc={utc}
                    mutate={mutate}
                    answer={ignore}
                    openChannel={ignore}
                  />
                ) : (
                  <p className="p-4 text-sm text-muted-foreground">
                    {failed ? "Could not load the messages." : loading ? "Loading…" : null}
                  </p>
                )}
              </div>
              {earlier > 0 && !loading ? (
                <p className="shrink-0 text-xs text-muted-foreground">
                  and {earlier} before {shown.length === 1 ? "it" : "them"}
                </p>
              ) : null}
            </SwipeCard>
          ) : (
            <div className="grid size-full place-content-center gap-1.5 rounded-2xl border bg-popover text-center">
              <b className="text-lg font-semibold">You’re all caught up</b>
              <span className="text-sm text-muted-foreground">
                {read} read, {decisions.length - read} kept unread
              </span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {row ? (
            <Button variant="outline" onClick={() => decide(false)}>
              <span className="hidden @min-[360px]/side-tool:contents">
                <Kbd>←</Kbd>
              </span>
              Keep unread
            </Button>
          ) : null}
          {/* Always there, so the buttons beside it never move. */}
          <Button variant="outline" disabled={decisions.length === 0} onClick={undo}>
            <Undo2Icon aria-hidden />
            Undo
          </Button>
          {row ? (
            <Button variant="outline" disabled={loading || !canMark} onClick={() => decide(true)}>
              {count === 1 ? "Mark read" : `Mark all ${count} read`}
              <span className="hidden @min-[360px]/side-tool:contents">
                <Kbd>→</Kbd>
              </span>
            </Button>
          ) : (
            <Button onClick={finish}>
              <CheckIcon aria-hidden />
              Done
            </Button>
          )}
        </div>
        {whyNot ? <p className="text-center text-xs text-muted-foreground">{whyNot}</p> : null}
      </div>
    </div>
  );
}

const NO_ACCESS: ChannelAccess = new Map();
const ignore = () => undefined;

function CardHeading({ row, count }: { row: ChannelRow; count: number }) {
  return (
    <div className="shrink-0">
      <h2 className="line-clamp-2 text-lg leading-snug font-semibold wrap-anywhere">
        {row.alerts ? null : <span className="text-muted-foreground"># </span>}
        {row.name}
        {row.machine ? (
          <span className="font-normal text-muted-foreground"> · {row.machine}</span>
        ) : null}
      </h2>
      <p className="text-xs text-muted-foreground">{count} new</p>
    </div>
  );
}

/** A card that follows the pointer sideways and decides once it was dragged far enough. */
function SwipeCard({
  ref,
  onDecide,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  onDecide: (read: boolean) => boolean;
  children: ReactNode;
}) {
  const start = useRef<number | null>(null);
  const [moved, setMoved] = useState(0);
  const letGo = (event: PointerEvent) => {
    if (start.current === null) return;
    const distance = event.type === "pointercancel" ? 0 : event.clientX - start.current;
    start.current = null;
    if (Math.abs(distance) <= DECIDES_AT || !onDecide(distance > 0)) setMoved(0);
  };
  const hint = (distance: number) => Math.min(1, Math.max(0, distance / DECIDES_AT));
  return (
    <div
      ref={ref}
      className="absolute inset-0 flex cursor-grab touch-pan-y flex-col gap-2 overflow-hidden rounded-2xl border bg-popover p-4 shadow-xl transition-transform duration-200 select-none active:cursor-grabbing active:transition-none motion-reduce:transition-none"
      style={{ transform: `translateX(${moved}px) rotate(${moved / 22}deg)` }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        start.current = event.clientX;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (start.current !== null) setMoved(event.clientX - start.current);
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
    >
      <Stamp className="end-4 text-success-foreground" strength={hint(moved)}>
        Read
      </Stamp>
      <Stamp className="start-4 text-info-foreground" strength={hint(-moved)}>
        Keep unread
      </Stamp>
      {children}
    </div>
  );
}

function Stamp({
  className,
  strength,
  children,
}: {
  className: string;
  strength: number;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute top-4 z-10 rounded-lg border-2 border-current bg-popover px-2 py-0.5 text-sm font-bold ${className}`}
      style={{ opacity: strength }}
    >
      {children}
    </span>
  );
}
