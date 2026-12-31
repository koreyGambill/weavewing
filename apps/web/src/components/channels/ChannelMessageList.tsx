import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { markSource, ThreadId, type ChannelPost, type EnvironmentId } from "@weave/contracts";
import { continuesFlow, type FlowMessage } from "@weave/shared/channelFlow";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import type { ChannelEntry } from "../../state/channels";
import { useThreadTitles } from "../../state/entities";
import { scheduledTaskTitlesByEnvironmentAtom } from "../../state/scheduledTasks";
import { ChannelMessage, EVENT_LABELS, type MutateChannel } from "./ChannelMessage";
import type { ChannelRow } from "./channelRows";
import { channelSender, channelSenderThread } from "./channelSender";
import { messageAgeLabel, messageDay } from "./messageTime";

export type ChannelAccess = ReadonlyMap<EnvironmentId, { write: boolean; post: boolean }>;

/** Messages of one or several channels as one conversation, with a line for each day. */
export function MessageList({
  messages,
  entries,
  rows,
  together,
  isUnread,
  newKey,
  markAllRead,
  missing,
  loadMissing,
  gapKey,
  loadGap,
  quiet = false,
  access,
  utc,
  mutate,
  answer,
  openChannel,
}: {
  messages: readonly FlowMessage[];
  entries: ReadonlyMap<string, ChannelEntry>;
  rows: readonly ChannelRow[];
  together: boolean;
  isUnread: (message: FlowMessage) => boolean;
  /** The first message that came since the last visit, which gets the "New" line. */
  newKey: string | undefined;
  /** Offered at the "New" line. */
  markAllRead?: (() => void) | undefined;
  /** The messages above which older ones of their channel are not loaded. */
  missing?: ReadonlyMap<string, string> | undefined;
  loadMissing?: (key: string) => void;
  /** The first message after a gap, where a search or filter shows both sides of it. */
  gapKey?: string | undefined;
  loadGap?: () => void;
  /** Only to read: no tools, and nothing to answer or open. */
  quiet?: boolean;
  access: ChannelAccess;
  utc: boolean;
  mutate: MutateChannel;
  answer: (channelKey: string, post: ChannelPost) => void;
  openChannel: (key: string) => void;
}) {
  const now = minuteTickMs(useNowMinute());
  const taskTitles = useAtomValue(scheduledTaskTitlesByEnvironmentAtom);
  const titles = useThreadTitles(
    messages.flatMap(({ sourceKey, post, reply }) => {
      const { environmentId } = entries.get(sourceKey)!;
      const { refusedBy } = reply ?? post;
      return [
        channelSenderThread((reply ?? post).author, environmentId),
        ...[
          refusedBy,
          ...(reply ? [] : [post.taken?.threadId, post.taken?.passedTo]),
          post.reminder ? post.alert?.threadId : undefined,
        ].map((id) => (id ? scopeThreadRef(environmentId, ThreadId.make(id)) : null)),
      ].filter((ref) => ref !== null);
    }),
  );
  const rowOf = new Map(rows.flatMap((row) => row.entries.map(({ key }) => [key, row] as const)));
  const days = messages.map(({ at }) => messageDay(at, now, utc));
  return messages.map((message, index) => {
    const { key, sourceKey, post, reply } = message;
    const { environmentId, channel, machineLabel } = entries.get(sourceKey)!;
    const day = days[index]!;
    const previous = messages[index - 1];
    const newDay = days[index - 1]?.key !== day.key;
    const sender = channelSender(
      (reply ?? post).author,
      environmentId,
      titles,
      taskTitles,
      reply ?? post,
    );
    const row = rowOf.get(sourceKey);
    const titleOf = (id: string | null | undefined, unknown: string) =>
      (id && titles.get(scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id))))) ||
      unknown;
    const { refusedBy } = reply ?? post;
    const taken = reply ? undefined : post.taken;
    const note = refusedBy
      ? `Didn’t wake ${titleOf(refusedBy, "a deleted thread")}: its permissions are wider than this agent’s.`
      : taken
        ? `${titleOf(taken.threadId, "A deleted thread")} took this${taken.passedTo ? ` and passed it to ${titleOf(taken.passedTo, "a deleted thread")}` : ""}.`
        : null;
    const event = reply
      ? null
      : post.event
        ? EVENT_LABELS[post.event.kind]
        : post.goalCheck
          ? "Goal check"
          : null;
    return (
      <div key={key} data-channel-post-key={key} className="min-w-0">
        {newDay && day.label ? <Divider>{day.label}</Divider> : null}
        {missing?.has(key) && loadMissing ? (
          <div data-channel-missing={key}>
            <Divider>
              <button
                type="button"
                className="min-w-0 cursor-pointer truncate rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => loadMissing(key)}
              >
                Load older messages of{" "}
                {row?.alerts ? `Alerts on ${machineLabel}` : `# ${channel.name}`}
              </button>
            </Divider>
          </div>
        ) : null}
        {key === gapKey ? (
          <Divider>
            <Button size="xs" variant="ghost" onClick={loadGap}>
              Load the messages in between
            </Button>
          </Divider>
        ) : null}
        {key === newKey ? (
          <Divider fresh>
            <span>New</span>
            {markAllRead ? (
              <Button size="xs" variant="ghost" onClick={markAllRead}>
                Mark all as read
              </Button>
            ) : null}
          </Divider>
        ) : null}
        <ChannelMessage
          environmentId={environmentId}
          post={post}
          reply={reply}
          senderName={event ?? (sender.kind === "User" ? "You" : sender.name)}
          senderKind={sender.kind}
          senderOutside={sender.outside}
          senderId={sender.id}
          senderThread={
            event
              ? null
              : (channelSenderThread((reply ?? post).author, environmentId)?.threadId ?? null)
          }
          channelName={together ? (row?.alerts ? "Alerts" : `# ${channel.name}`) : null}
          channelKey={sourceKey}
          machine={
            row?.alerts && row.entries.length > 1
              ? machineLabel
              : together
                ? (row?.machine ?? null)
                : null
          }
          continued={!newDay && key !== newKey && continuesFlow(previous, message)}
          age={messageAgeLabel((reply ? undefined : post.kept?.at) ?? message.at, now, utc)}
          unread={isUnread(message)}
          mustAcknowledge={channel.settings.mustAcknowledge}
          note={note}
          reminderTitle={
            !post.reminder
              ? null
              : markSource(post.reminder.messageId).kind === "channel-post"
                ? "Channels"
                : titleOf(post.alert?.threadId, "its thread")
          }
          single={channel.seenPosts !== undefined}
          quiet={quiet}
          canWrite={access.get(environmentId)?.write === true}
          utc={utc}
          mutate={mutate}
          answer={answer}
          openChannel={openChannel}
        />
      </div>
    );
  });
}

function Divider({ fresh = false, children }: { fresh?: boolean; children: ReactNode }) {
  const line = cn("h-px flex-1", fresh ? "bg-info/45" : "bg-border");
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 px-3.5 py-2 text-xs",
        fresh ? "font-semibold text-info-foreground" : "text-muted-foreground",
      )}
    >
      <span aria-hidden className={line} />
      {children}
      <span aria-hidden className={line} />
    </div>
  );
}
