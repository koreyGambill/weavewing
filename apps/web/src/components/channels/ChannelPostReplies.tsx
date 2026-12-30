import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  ThreadId,
  type ChannelPostTaken,
  type ChannelReply,
  type EnvironmentId,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { ArrowUpIcon, BotIcon, ChevronDownIcon, GlobeIcon, UserIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useThreadTitles } from "../../state/entities";
import { scheduledTaskTitlesByEnvironmentAtom } from "../../state/scheduledTasks";
import ChatMarkdown from "../ChatMarkdown";
import { useSideToolPreferences } from "../SideToolFrame";
import { ThreadSymbol } from "../ThreadTitle";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { FollowEvent } from "./FeedLinkDialog";
import { Textarea } from "../ui/textarea";
import { useAnswersSeen } from "./channelAnswers";
import { channelPostTime } from "./channelPostTime";
import { channelSender, channelSenderThread } from "./channelSender";
import type { FeedDestination } from "@weave/shared/feedLinkDestination";
import { newAnswers, newAnswersText } from "@weave/shared/feedPostState";

/** The answers under a post: one line until opened, then the conversation and a field to add to it. */
export function ChannelPostReplies({
  environmentId,
  postTitle,
  postedAt,
  replies,
  newAnswersFrom,
  onSeen,
  taken,
  refusedBy,
  open,
  setOpen,
  canWrite,
  send,
  onOpenLink,
}: {
  environmentId: EnvironmentId;
  postTitle: string;
  postedAt: string;
  replies: readonly ChannelReply[];
  newAnswersFrom: number | undefined;
  /** The new answers up to this one were on screen. */
  onSeen: (answerId: number) => Promise<boolean>;
  taken: ChannelPostTaken | undefined;
  /** The listening thread the post did not wake, because that thread may do more than its author. */
  refusedBy: string | undefined;
  open: boolean;
  setOpen: (open: boolean) => void;
  canWrite: boolean;
  send: (body: string) => Promise<boolean>;
  onOpenLink: (destination: FeedDestination, event: FollowEvent) => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const utc = useSideToolPreferences((state) => state.utc);
  const takers = [taken?.threadId, taken?.passedTo].flatMap((id) =>
    id === undefined ? [] : [{ environmentId, threadId: ThreadId.make(id) }],
  );
  const titles = useThreadTitles([
    ...replies.flatMap(({ author }) => channelSenderThread(author, environmentId) ?? []),
    ...takers,
    ...[refusedBy, ...replies.map((reply) => reply.refusedBy)].flatMap((id) =>
      id === undefined ? [] : [{ environmentId, threadId: ThreadId.make(id) }],
    ),
  ]);
  const refusal = (threadId: string) => {
    const thread = { environmentId, threadId: ThreadId.make(threadId) };
    const name = titles.get(scopedThreadKey(thread)) ?? "a deleted thread";
    return `Didn’t wake ${name}: its permissions are wider than this agent’s.`;
  };
  const [taker, receiver] = takers.map(
    (thread) => titles.get(scopedThreadKey(thread)) ?? "A deleted thread",
  );
  const tasks = useAtomValue(scheduledTaskTitlesByEnvironmentAtom);
  const rows = replies.map((reply) => {
    const sender = channelSender(reply.author, environmentId, titles, tasks, reply);
    return {
      reply,
      thread: sender.kind === "Agent" ? channelSenderThread(reply.author, environmentId) : null,
      outside: sender.outside,
      name: sender.kind === "User" ? "You" : sender.name,
      Icon: sender.kind === "Outside" ? GlobeIcon : sender.kind === "User" ? UserIcon : BotIcon,
      time: channelPostTime(reply.createdAt, utc, postedAt),
    };
  });
  const last = rows.at(-1);
  const list = useRef<HTMLDivElement>(null);
  const unseen = newAnswers(replies, newAnswersFrom).map(({ id }) => id);
  useAnswersSeen(list, open && canWrite ? unseen : [], onSeen);
  // An answer counts as seen at once, so an open conversation keeps showing which ones were new.
  const [openedFrom, setOpenedFrom] = useState<number>();
  const keptFrom = open ? (openedFrom ?? newAnswersFrom) : undefined;
  if (keptFrom !== openedFrom) setOpenedFrom(keptFrom);
  const fresh = newAnswers(replies, keptFrom ?? newAnswersFrom);
  if (!last && !open && taker === undefined && refusedBy === undefined) return null;
  const submit = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    // The field stays open while an answer is on its way, so what was typed since then stays.
    if (await send(body)) {
      setDraft((current) => (current.startsWith(draft) ? current.slice(draft.length) : current));
    }
    setSending(false);
  };
  return (
    <div className="mt-2">
      {taker === undefined ? null : (
        <p className="mb-1 text-xs text-muted-foreground">
          {taker} took this{receiver === undefined ? "" : ` and passed it to ${receiver}`}.
        </p>
      )}
      {refusedBy === undefined ? null : (
        <p className="mb-1 text-xs text-muted-foreground">{refusal(refusedBy)}</p>
      )}
      {last ? (
        <button
          type="button"
          aria-expanded={open}
          className="flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setOpen(!open)}
        >
          <ChevronDownIcon
            aria-hidden
            className={`size-3.5 shrink-0 ${open ? "" : "-rotate-90"}`}
          />
          <span
            className={`shrink-0 font-medium ${fresh.length ? "text-info-foreground" : "text-foreground"}`}
          >
            {fresh.length
              ? newAnswersText(fresh.length)
              : rows.length === 1
                ? "1 answer"
                : `${rows.length} answers`}
          </span>
          {open ? null : (
            <span className="min-w-0 truncate">
              last from {last.name === "You" ? "you" : last.name}, {last.time}
            </span>
          )}
        </button>
      ) : null}
      {open ? (
        <div ref={list} className="mt-2 grid gap-3 border-s ps-3">
          {rows.map(({ reply, name, outside, thread, Icon, time }) => (
            <div key={reply.id} data-answer={reply.id} className="min-w-0">
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span aria-hidden className="grid size-4 shrink-0 place-items-center">
                  <ThreadSymbol
                    thread={thread}
                    className="size-4"
                    fallback={<Icon className="size-3.5" />}
                  />
                </span>
                <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
                {outside ? <OutsideBadge /> : null}
                <span className="shrink-0 tabular-nums">{time}</span>
                {fresh.includes(reply) ? (
                  <span className="shrink-0 font-medium text-info-foreground">New</span>
                ) : null}
              </div>
              <div className="mt-0.5">
                <ChatMarkdown
                  text={reply.body}
                  cwd={undefined}
                  environmentId={environmentId}
                  parseRawHtml={false}
                  untrustedContent
                  tableCopy={false}
                  onOpenUntrustedLink={onOpenLink}
                />
              </div>
              {reply.refusedBy === undefined ? null : (
                <p className="mt-0.5 text-xs text-muted-foreground">{refusal(reply.refusedBy)}</p>
              )}
            </div>
          ))}
          {canWrite ? (
            <form
              className="flex items-end gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <Textarea
                size="sm"
                rows={1}
                maxLength={4000}
                aria-label={`Answer ${postTitle}`}
                placeholder="Answer"
                value={draft}
                onChange={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                    return;
                  event.preventDefault();
                  void submit();
                }}
              />
              <Button
                type="submit"
                size="icon-sm"
                variant="secondary"
                aria-label="Send answer"
                disabled={!draft.trim() || sending}
              >
                <ArrowUpIcon aria-hidden />
              </Button>
            </form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Marks a sender that is not one of this environment's own agents. */
export function OutsideBadge() {
  return (
    <Badge size="sm" variant="outline">
      Outside
    </Badge>
  );
}
