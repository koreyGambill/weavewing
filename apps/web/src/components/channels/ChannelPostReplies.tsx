import type { ChannelReply, EnvironmentId } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { ArrowUpIcon, BotIcon, ChevronDownIcon, GlobeIcon, UserIcon } from "lucide-react";
import { useState } from "react";

import { useThreadTitles } from "../../state/entities";
import { scheduledTaskTitlesByEnvironmentAtom } from "../../state/scheduledTasks";
import ChatMarkdown from "../ChatMarkdown";
import { formatSideToolTime, useSideToolPreferences } from "../SideToolFrame";
import { ThreadSymbol } from "../ThreadTitle";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { channelSender, channelSenderThread } from "./channelSender";
import type { FeedDestination } from "@weave/shared/feedLinkDestination";

/** A leading `@name`, which addresses an agent, apart from the rest of the answer. */
function splitTag(body: string) {
  const match = /^@([\w-]+)\s+([\s\S]+)$/.exec(body);
  return match ? { tag: match[1]!, text: match[2]! } : { tag: null, text: body };
}

/** The answers under a post: one line until opened, then the conversation and a field to add to it. */
export function ChannelPostReplies({
  environmentId,
  postTitle,
  replies,
  open,
  setOpen,
  canWrite,
  send,
  onOpenLink,
}: {
  environmentId: EnvironmentId;
  postTitle: string;
  replies: readonly ChannelReply[];
  open: boolean;
  setOpen: (open: boolean) => void;
  canWrite: boolean;
  send: (body: string) => Promise<boolean>;
  onOpenLink: (destination: FeedDestination) => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const utc = useSideToolPreferences((state) => state.utc);
  const titles = useThreadTitles(
    replies.flatMap(({ author }) => channelSenderThread(author, environmentId) ?? []),
  );
  const tasks = useAtomValue(scheduledTaskTitlesByEnvironmentAtom);
  const rows = replies.map((reply) => {
    const sender = channelSender(reply.author, environmentId, titles, tasks, reply.postedThrough);
    return {
      reply,
      thread: sender.kind === "Agent" ? channelSenderThread(reply.author, environmentId) : null,
      outside: sender.kind === "Outside",
      name: sender.kind === "User" ? "You" : sender.name,
      Icon: sender.kind === "Outside" ? GlobeIcon : sender.kind === "User" ? UserIcon : BotIcon,
      time: formatSideToolTime(reply.createdAt, utc).split(" ").at(-1),
    };
  });
  const last = rows.at(-1);
  if (!last && !open) return null;
  const submit = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    if (await send(body)) setDraft("");
    setSending(false);
  };
  return (
    <div className="mt-2">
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
          <span className="shrink-0 font-medium text-foreground">
            {rows.length === 1 ? "1 answer" : `${rows.length} answers`}
          </span>
          {open ? null : (
            <span className="min-w-0 truncate">
              last from {last.name === "You" ? "you" : last.name}, {last.time}
            </span>
          )}
        </button>
      ) : null}
      {open ? (
        <div className="mt-2 grid gap-3 border-s ps-3">
          {rows.map(({ reply, name, outside, thread, Icon, time }) => {
            const { tag, text } = splitTag(reply.body);
            return (
              <div key={reply.id} className="min-w-0">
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
                  {tag ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      to
                      <Badge size="sm" variant="info">
                        @{tag}
                      </Badge>
                    </span>
                  ) : null}
                  <span className="shrink-0 tabular-nums">{time}</span>
                </div>
                <div className="mt-0.5">
                  <ChatMarkdown
                    text={text}
                    cwd={undefined}
                    environmentId={environmentId}
                    parseRawHtml={false}
                    untrustedContent
                    tableCopy={false}
                    onOpenUntrustedLink={onOpenLink}
                  />
                </div>
              </div>
            );
          })}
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
                placeholder="Answer, or @tag an agent"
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
