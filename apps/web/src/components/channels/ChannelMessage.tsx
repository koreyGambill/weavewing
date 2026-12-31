import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { resolveSnoozePresets } from "@weave/client-runtime/state/thread-settled";
import {
  channelPostMark,
  markSource,
  ThreadId,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelReply,
  type EnvironmentId,
  type MessageFollowUpUpdateInput,
  type ScopedThreadRef,
} from "@weave/contracts";
import { bodySaysTitle, isOwnMessage } from "@weave/shared/channelFlow";
import { addressesFeedName } from "@weave/shared/feedAddress";
import { parseFeedDestination, type FeedDestination } from "@weave/shared/feedLinkDestination";
import { isChannelPostSnoozed } from "@weave/shared/feedPostState";
import {
  ArrowUpRightIcon,
  BookmarkIcon,
  CheckIcon,
  CircleCheckIcon,
  EllipsisIcon,
  FlagIcon,
  MailIcon,
  MailOpenIcon,
  ReplyIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { createContext, memo, useContext, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNowMinute } from "../../hooks/useNowMinute";
import { messageRevealNavigation } from "../../lib/assistantCitationNavigation";
import { cn } from "../../lib/utils";
import { messageFollowUpsUpdate, useMessageFollowUpUpdate } from "../../state/messageFollowUps";
import ChatMarkdown from "../ChatMarkdown";
import { openInitiative } from "../initiative/openInitiative";
import { formatSideToolTime } from "../SideToolFrame";
import { useOpenThread } from "../ThreadOpenLink";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { channelMarkdownPreview } from "./channelMarkdownPreview";
import { openChannelPost } from "./channelNavigation";
import type { channelSender } from "./channelSender";
import { ChannelPostPage } from "./ChannelPostPage";
import { ConfirmDelete } from "./ChannelDialogs";
import { useFeedLink, type FollowEvent } from "./FeedLinkDialog";
import { feedNameAtom } from "./feedListener";
import { BY_YOUR_SCRIPT, MessageAvatar } from "./MessageAvatar";
import { exactMessageTime, messageAgeLabel } from "./messageTime";
import { PostIncident } from "./PostIncident";
import { WithHint } from "./WithHint";

type PostAction = Extract<ChannelDispatchInput, { type: "channel.post-action" }>["action"];
export type MutateChannel = (
  environmentId: EnvironmentId,
  input: ChannelDispatchInput,
) => Promise<boolean>;

/** The thread on screen beside the channels, where a confirmed pull request link may open. */
export const FeedThreadContext = createContext<ScopedThreadRef | null>(null);

export const EVENT_LABELS = {
  "goal-finished": "Goal finished",
  "initiative-done": "Arc done",
} as const;

export type ChannelMessageProps = {
  environmentId: EnvironmentId;
  post: ChannelPost;
  /** Set for an answer, which stands in the conversation under its own time. */
  reply: ChannelReply | null;
  senderName: string;
  senderKind: ReturnType<typeof channelSender>["kind"];
  senderOutside: boolean;
  senderId: string | null;
  senderThread: string | null;
  /** The channel's name where several channels show together. */
  channelName: string | null;
  channelKey: string;
  machine: string | null;
  /** Goes on under the heading of the message before it. */
  continued: boolean;
  /** How long ago it came. */
  age: string;
  unread: boolean;
  mustAcknowledge: boolean;
  /** Its server keeps for single posts whether they are read, and takes to-dos. */
  single: boolean;
  /** Who took the message on, or why it woke nobody. */
  note: string | null;
  reminderTitle: string | null;
  /** Shown to read only, as on a card of Catch up. */
  quiet: boolean;
  canWrite: boolean;
  utc: boolean;
  mutate: MutateChannel;
  answer: (channelKey: string, post: ChannelPost) => void;
  openChannel: (key: string) => void;
};

/** How far the buttons stand out above a message in a narrow panel. */
const TOOLS_ABOVE_PX = 36;

// Takes channel fields rather than the entry, which each channel list update replaces.
export const ChannelMessage = memo(function ChannelMessage(props: ChannelMessageProps) {
  const { environmentId, post, reply, continued, unread, canWrite, utc } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  // The buttons cost more to draw than the message, so they wait until someone reaches for it.
  const [reached, setReached] = useState(false);
  // At the top edge of the list there is no room for them above the message.
  const [atTop, setAtTop] = useState(false);
  const reach = (row: HTMLElement) => {
    setReached(true);
    const list = row.closest("[data-feed-scroller]");
    setAtTop(
      list !== null &&
        row.getBoundingClientRect().top - list.getBoundingClientRect().top < TOOLS_ABOVE_PX,
    );
  };
  const feedThread = useContext(FeedThreadContext);
  // A post reaches pull requests only through its own environment's access.
  const links = useFeedLink(feedThread?.environmentId === environmentId ? feedThread : null);
  const at = reply?.createdAt ?? post.createdAt;
  const thread =
    props.senderThread === null
      ? null
      : scopeThreadRef(environmentId, ThreadId.make(props.senderThread));
  return (
    <article
      aria-label={reply ? `Answer to ${post.title}` : post.title}
      // Lets a tap or the arrow keys bring the buttons up without a pointer.
      tabIndex={props.quiet ? undefined : 0}
      onPointerEnter={(event) => reach(event.currentTarget)}
      onFocus={(event) => reach(event.currentTarget)}
      className={cn(
        "group/message relative grid min-w-0 grid-cols-[2.125rem_minmax(0,1fr)] gap-x-2.5 pe-3 ps-4 outline-none hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        continued ? "py-0.5" : "pt-1.5 pb-0.5",
        menuOpen && "bg-accent/40",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute start-1.5 size-1.5 rounded-full bg-info transition-[opacity,scale] duration-700 motion-reduce:transition-none",
          continued ? "top-2.5" : "top-5",
          unread ? "opacity-100" : "scale-0 opacity-0",
        )}
      />
      {continued ? (
        <span className="pt-0.5 text-end text-3xs text-muted-foreground tabular-nums opacity-0 group-hover/message:opacity-100">
          <MessageTime value={at} age={props.age.replace(/ ago$/, "")} utc={utc} />
        </span>
      ) : (
        <MessageAvatar
          name={props.senderName}
          thread={thread}
          script={props.senderKind === "Script"}
        />
      )}
      <div className="max-w-3xl min-w-0">
        {continued ? null : <MessageHeading {...props} at={at} />}
        <div
          data-channel-search-text
          className={cn(
            "text-sm leading-snug wrap-anywhere transition-colors duration-700",
            unread ? "text-foreground" : "text-foreground/80",
          )}
        >
          {unread ? <span className="sr-only">Unread. </span> : null}
          {reply ? (
            <>
              <Quote>{post.title}</Quote>
              <MessageText
                environmentId={environmentId}
                text={reply.body}
                onOpenLink={links.follow}
              />
            </>
          ) : (
            <PostContent {...props} onOpenLink={links.follow} />
          )}
        </div>
        {props.note ? <p className="mt-0.5 text-xs text-muted-foreground">{props.note}</p> : null}
        {reply ? null : <PostMarks {...props} />}
      </div>
      {reached && !props.quiet ? (
        <div
          data-thread-find-ignore
          className={cn(
            "absolute end-3 z-10 flex rounded-lg border bg-popover p-0.5 shadow-md transition-opacity duration-100",
            "pointer-events-none opacity-0 group-hover/message:pointer-events-auto group-hover/message:opacity-100",
            "has-focus-visible:pointer-events-auto has-focus-visible:opacity-100 group-focus-visible/message:pointer-events-auto group-focus-visible/message:opacity-100",
            "pointer-coarse:group-focus-within/message:pointer-events-auto pointer-coarse:group-focus-within/message:opacity-100",
            menuOpen && "pointer-events-auto opacity-100",
            // In a narrow panel the name and the time reach under them.
            atTop ? "top-7" : "bottom-[calc(100%-0.25rem)]",
            "@min-[420px]/side-tool:-top-3.5 @min-[420px]/side-tool:bottom-auto",
          )}
        >
          <MessageTools {...props} onMenu={setMenuOpen} onOpenLink={links.follow} />
        </div>
      ) : null}
      {links.question}
      {canWrite || props.quiet ? null : <span className="sr-only">Read only</span>}
    </article>
  );
});

function MessageHeading({
  environmentId,
  post,
  reply,
  senderName,
  senderKind,
  senderOutside,
  senderThread,
  channelName,
  channelKey,
  machine,
  openChannel,
  quiet,
  utc,
  at,
  age,
}: ChannelMessageProps & { at: string }) {
  const openThread = useOpenThread();
  const urgent = reply === null && post.alert?.importance === "urgent";
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
      <span className="sr-only">
        {senderKind === "Script" ? BY_YOUR_SCRIPT : `${senderKind} sender`}:{" "}
      </span>
      {senderThread && !quiet ? (
        <WithHint hint={`Open thread ${senderName}`}>
          <button
            type="button"
            className="min-w-0 max-w-full cursor-pointer truncate text-sm font-semibold text-foreground hover:underline"
            onClick={() => openThread(scopeThreadRef(environmentId, ThreadId.make(senderThread)))}
          >
            {senderName}
          </button>
        </WithHint>
      ) : (
        <span className="min-w-0 truncate text-sm font-semibold text-foreground">{senderName}</span>
      )}
      {senderOutside ? (
        <Tooltip>
          <TooltipTrigger render={<span className="inline-flex shrink-0 self-center" />}>
            <Badge size="sm" variant="outline">
              Outside
            </Badge>
          </TooltipTrigger>
          <TooltipPopup className="max-w-xs">
            Posted from outside this machine, through a sign-in or by a linked machine. Agents here
            treat it as untrusted.
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {channelName ? (
        <WithHint hint={channelName}>
          <button
            type="button"
            className="max-w-44 min-w-0 cursor-pointer truncate hover:text-foreground hover:underline"
            onClick={() => openChannel(channelKey)}
          >
            {channelName}
          </button>
        </WithHint>
      ) : null}
      {machine ? <span className="max-w-32 min-w-0 truncate">{machine}</span> : null}
      {reply === null && post.kept ? (
        <span className="shrink-0">
          updated <MessageTime value={post.kept.at} age={age} utc={utc} firstAt={at} />
        </span>
      ) : (
        <MessageTime value={at} age={age} utc={utc} />
      )}
      {urgent ? <span className="font-semibold text-destructive-foreground">urgent</span> : null}
    </div>
  );
}

function PostContent({
  environmentId,
  post,
  reminderTitle,
  utc,
  onOpenLink,
}: ChannelMessageProps & {
  onOpenLink: (destination: FeedDestination | null, event: FollowEvent) => void;
}) {
  const [pageFailed, setPageFailed] = useState(false);
  const now = minuteTickMs(useNowMinute());
  const openThreadRef = useOpenThread();
  const { goalCheck } = post;
  const event = post.event ?? goalCheck;
  const thread = post.alert?.threadId ?? event?.threadId ?? null;
  const openThread = (threadId: string) =>
    openThreadRef(scopeThreadRef(environmentId, ThreadId.make(threadId)));
  const feedName = useAtomValue(feedNameAtom(environmentId));
  const addressed =
    !post.alert && addressesFeedName(`${post.title}\n\n${post.body ?? ""}`, feedName);
  const eventLabel = post.event ? EVENT_LABELS[post.event.kind] : null;
  // An event's headline often opens with the kind that already stands above it.
  const headline = eventLabel
    ? post.title.replace(`${eventLabel}: `, "")
    : addressed && post.title.toLowerCase().startsWith(`@${feedName} `)
      ? post.title.slice(feedName.length + 2)
      : post.title;
  const openSubject = goalCheck?.arcId
    ? () => openInitiative(environmentId, goalCheck.arcId!, { goalId: goalCheck.groupId })
    : post.event?.threadId
      ? () => openThread(post.event!.threadId!)
      : undefined;
  const subjectAt = event ? headline.indexOf(event.subject) : -1;
  const page = post.page && !pageFailed ? post.page : undefined;
  const showsTitle = page !== undefined || !bodySaysTitle(post);
  // The post's own link asks first like body links: its label is the poster's to write.
  const link = parseFeedDestination(post.link);
  return (
    <>
      {event && subjectAt === -1 ? (
        <div className="text-xs text-muted-foreground">
          <EventSubject open={openSubject}>{event.subject}</EventSubject>
        </div>
      ) : null}
      {showsTitle ? (
        <div className={post.body || page ? "font-medium" : undefined}>
          <PostOutcome post={post} />
          {addressed ? (
            <span className="me-1.5 inline-flex align-[1px]">
              <Badge size="sm" variant="info">
                @{feedName}
              </Badge>
            </span>
          ) : null}
          {event && subjectAt !== -1 ? (
            <>
              {headline.slice(0, subjectAt)}
              <EventSubject open={openSubject}>{event.subject}</EventSubject>
              {headline.slice(subjectAt + event.subject.length)}
            </>
          ) : (
            headline
          )}
        </div>
      ) : null}
      {post.reminder && reminderTitle !== null ? (
        <SavedMessageLink
          environmentId={environmentId}
          threadId={thread}
          title={reminderTitle}
          reminder={post.reminder}
        />
      ) : null}
      {post.kept?.failedAt ? (
        <p className="text-xs text-muted-foreground">
          Update failed{" "}
          <MessageTime
            value={post.kept.failedAt}
            age={messageAgeLabel(post.kept.failedAt, now, utc)}
            utc={utc}
          />
          : {post.kept.problem} This is from{" "}
          <MessageTime
            value={post.kept.at}
            age={messageAgeLabel(post.kept.at, now, utc)}
            utc={utc}
          />
          .
        </p>
      ) : null}
      {page ? (
        <ChannelPostPage
          environmentId={environmentId}
          page={page}
          title={post.title}
          onFailed={() => setPageFailed(true)}
          onOpenLink={(url, event) => onOpenLink(parseFeedDestination(url), event)}
        />
      ) : post.body ? (
        <MessageText environmentId={environmentId} text={post.body} onOpenLink={onOpenLink} />
      ) : null}
      {link ? (
        <div className="text-xs">
          <InlineButton className="max-w-full" onClick={(event) => onOpenLink(link, event)}>
            <span className="min-w-0 truncate underline decoration-muted-foreground/50">
              {post.linkLabel ?? "Open link"}
            </span>
            <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </InlineButton>
        </div>
      ) : post.link ? (
        <div className="text-xs text-muted-foreground">{post.linkLabel ?? post.link}</div>
      ) : null}
    </>
  );
}

/** A message's Markdown, cut short where it is long until the reader opens it. */
function MessageText({
  environmentId,
  text,
  onOpenLink,
}: {
  environmentId: EnvironmentId;
  text: string;
  onOpenLink: (destination: FeedDestination | null, event: FollowEvent) => void;
}) {
  const preview = channelMarkdownPreview(text);
  const long = preview !== text;
  const [collapsed, setCollapsed] = useState(true);
  const cut = long && collapsed;
  return (
    <>
      <div className={cut ? "max-h-128 overflow-clip" : undefined} inert={cut || undefined}>
        <ChatMarkdown
          text={cut ? preview : text}
          cwd={undefined}
          environmentId={environmentId}
          parseRawHtml={false}
          untrustedContent
          readOnlyExcerpt={cut}
          tableCopy={false}
          onOpenUntrustedLink={onOpenLink}
        />
      </div>
      {long ? (
        <InlineButton onClick={() => setCollapsed(!collapsed)}>
          <span className="text-xs text-info-foreground">{cut ? "Show more" : "Show less"}</span>
        </InlineButton>
      ) : null}
    </>
  );
}

function Quote({ children }: { children: ReactNode }) {
  return (
    <div className="my-0.5 truncate border-s-2 ps-2 text-xs text-muted-foreground">{children}</div>
  );
}

/** What stands under a post: what waits for the user, how its incident goes, and their own marks. */
function PostMarks({
  environmentId,
  post,
  mustAcknowledge,
  canWrite,
  utc,
  mutate,
}: ChannelMessageProps) {
  const now = minuteTickMs(useNowMinute());
  const snoozed = isChannelPostSnoozed(post, now);
  const needsAck =
    (mustAcknowledge || post.alert?.requiresAcknowledgment === true) &&
    post.acknowledgedAt === null &&
    !post.alert?.dismissedAt &&
    !snoozed;
  const occurrences = post.repeat?.occurrences ?? (post.alert?.repeatCount ?? 0) + 1;
  const act = (type: "acknowledge" | "end-incident") =>
    void mutate(environmentId, {
      type: "channel.post-action",
      channelId: post.channelId,
      postId: post.id,
      action: { type },
    });
  return (
    <>
      <PostIncident
        environmentId={environmentId}
        post={post}
        onEnd={canWrite ? () => act("end-incident") : undefined}
      />
      {needsAck ||
      snoozed ||
      occurrences > 1 ||
      post.flagged ||
      post.mark ||
      post.alert?.dismissedAt ? (
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground [&_svg]:size-3.5">
          {needsAck ? (
            <span className="inline-flex items-center gap-1 text-warning-foreground">
              Waiting for you
              {canWrite ? (
                <Button size="xs" variant="ghost" onClick={() => act("acknowledge")}>
                  <CheckIcon aria-hidden />
                  Acknowledge
                </Button>
              ) : null}
            </span>
          ) : null}
          {post.flagged ? (
            <span className="inline-flex items-center gap-1">
              <BookmarkIcon aria-hidden />
              Saved
            </span>
          ) : null}
          {post.mark === "todo" ? (
            <span className="inline-flex items-center gap-1">
              <FlagIcon aria-hidden />
              To do
            </span>
          ) : post.mark === "done" ? (
            <span className="inline-flex items-center gap-1">
              <CircleCheckIcon aria-hidden />
              Done
            </span>
          ) : null}
          {snoozed ? (
            <span>Snoozed until {formatSideToolTime(post.alert!.snoozedUntil!, utc)}</span>
          ) : null}
          {post.alert?.dismissedAt ? <span>Dealt with</span> : null}
          {post.repeat ? (
            <span>
              {occurrences} times, last{" "}
              <MessageTime
                value={post.repeat.lastSeenAt}
                age={messageAgeLabel(post.repeat.lastSeenAt, now, utc)}
                utc={utc}
              />
            </span>
          ) : occurrences > 1 ? (
            <span>{occurrences} times</span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function ToolButton({
  label,
  on,
  children,
  onClick,
}: {
  label: string;
  on?: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            aria-pressed={on}
            onClick={onClick}
          />
        }
      >
        <span className={cn("contents", on && "text-primary [&_svg]:text-primary")}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

/** Left to the menu in a narrow panel, which has them at every width. */
const WIDE_ONLY = "hidden @min-[420px]/side-tool:contents";

function MessageTools({
  environmentId,
  post,
  reply,
  channelKey,
  senderId,
  senderThread,
  unread,
  single,
  canWrite,
  mutate,
  answer,
  onMenu,
  onOpenLink,
}: ChannelMessageProps & {
  onMenu: (open: boolean) => void;
  onOpenLink: (destination: FeedDestination | null, event: FollowEvent) => void;
}) {
  const openThread = useOpenThread();
  const [deleting, setDeleting] = useState(false);
  const [presets, setPresets] = useState<ReturnType<typeof resolveSnoozePresets>>([]);
  const now = minuteTickMs(useNowMinute());
  const { copyToClipboard } = useCopyToClipboard<"message" | "sender">({
    target: "post",
    onCopy: (kind) =>
      toastManager.add({
        type: "success",
        title: kind === "sender" ? "Copied sender ID" : "Copied message",
      }),
    onError: (error) =>
      toastManager.add({ type: "error", title: "Could not copy", description: error.message }),
  });
  const action = (value: PostAction) =>
    mutate(environmentId, {
      type: "channel.post-action",
      channelId: post.channelId,
      postId: post.id,
      action: value,
    });
  const markSeen = (seen: boolean) =>
    void mutate(environmentId, {
      type: "channel.mark-post",
      channelId: post.channelId,
      postId: post.id,
      seen,
    });
  const update = useMessageFollowUpUpdate();
  const canMark = useAtomValue(messageFollowUpsUpdate.permissionAtom(environmentId));
  const mark = (change: Pick<MessageFollowUpUpdateInput, "action" | "todo">) =>
    void update(environmentId, { ...channelPostMark(post.channelId, post.id), ...change });
  // Answers have one position under their post, and so has the channel on older servers.
  const markRead = () =>
    void mutate(
      environmentId,
      reply
        ? {
            type: "channel.mark-answers-read",
            channelId: post.channelId,
            postId: post.id,
            answerId: reply.id,
          }
        : { type: "channel.mark-read", channelId: post.channelId, postId: post.id },
    );
  const overrideAlert = post.alert?.requiresAcknowledgment === true;
  const changeable = canWrite && !overrideAlert && reply === null;
  const thread =
    senderThread ??
    post.alert?.threadId ??
    post.event?.threadId ??
    post.goalCheck?.threadId ??
    null;
  const link = reply ? null : parseFeedDestination(post.link);
  const canAnswer = canWrite && !post.alert;
  const canSetReading =
    single && reply === null
      ? !isOwnMessage(post) && !isChannelPostSnoozed(post, now)
      : unread && (reply !== null || !post.alert);
  const reading =
    !canWrite || !canSetReading
      ? null
      : !single || reply !== null
        ? { label: "Mark as read up to here", Icon: CheckIcon, act: markRead }
        : unread
          ? { label: "Mark as read", Icon: MailOpenIcon, act: () => markSeen(true) }
          : { label: "Mark as unread", Icon: MailIcon, act: () => markSeen(false) };
  return (
    <>
      {reading ? (
        <span className={WIDE_ONLY}>
          <ToolButton label={reading.label} onClick={reading.act}>
            <reading.Icon aria-hidden />
          </ToolButton>
        </span>
      ) : null}
      {changeable ? (
        <ToolButton
          label={post.flagged ? "Remove from saved" : "Save"}
          on={post.flagged}
          onClick={() => {
            if (!single || !canMark) void action({ type: post.flagged ? "unflag" : "flag" });
            else mark(post.flagged ? { action: "unflag" } : { action: "flag", todo: false });
          }}
        >
          <BookmarkIcon aria-hidden />
        </ToolButton>
      ) : null}
      {!changeable || !single || !canMark ? null : post.mark === "todo" ? (
        <ToolButton label="Done" on onClick={() => mark({ action: "done" })}>
          <CircleCheckIcon aria-hidden />
        </ToolButton>
      ) : (
        <ToolButton
          label={post.mark === "done" ? "To do again" : "To do"}
          onClick={() =>
            mark(post.mark === "done" ? { action: "reopen" } : { action: "flag", todo: true })
          }
        >
          <FlagIcon aria-hidden />
        </ToolButton>
      )}
      {canAnswer ? (
        <span className={WIDE_ONLY}>
          <ToolButton label="Answer" onClick={() => answer(channelKey, post)}>
            <ReplyIcon aria-hidden />
          </ToolButton>
        </span>
      ) : null}
      <Menu
        onOpenChange={(open) => {
          onMenu(open);
          if (open)
            setPresets(
              resolveSnoozePresets(new Date(), {
                presets: [
                  { kind: "after", minutes: 60 },
                  { kind: "at", day: "tomorrow", time: "09:00" },
                  { kind: "after", minutes: 7 * 24 * 60 },
                ],
              }),
            );
        }}
      >
        <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More" />}>
          <EllipsisIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          {reading ? <MenuItem onClick={reading.act}>{reading.label}</MenuItem> : null}
          {canAnswer ? <MenuItem onClick={() => answer(channelKey, post)}>Answer</MenuItem> : null}
          {thread ? (
            <MenuItem
              onClick={() => openThread(scopeThreadRef(environmentId, ThreadId.make(thread)))}
            >
              Open thread
            </MenuItem>
          ) : null}
          {link ? (
            <MenuItem onClick={(event) => onOpenLink(link, event)}>Open link</MenuItem>
          ) : null}
          {changeable && single && canMark && (post.mark === "todo" || post.mark === "done") ? (
            <MenuItem onClick={() => mark({ action: "unflag" })}>Remove from to do</MenuItem>
          ) : null}
          <MenuItem
            onClick={() =>
              copyToClipboard(reply ? reply.body : `${post.title}\n\n${post.body}`, "message")
            }
          >
            Copy text
          </MenuItem>
          {senderId ? (
            <MenuItem onClick={() => copyToClipboard(senderId, "sender")}>Copy sender ID</MenuItem>
          ) : null}
          {changeable ? (
            <>
              {post.alert ? (
                isChannelPostSnoozed(post, now) ? (
                  <MenuItem onClick={() => void action({ type: "unsnooze" })}>Unsnooze</MenuItem>
                ) : (
                  <MenuSub>
                    <MenuSubTrigger>Snooze</MenuSubTrigger>
                    <MenuSubPopup>
                      {presets.map(({ id, label, snoozedUntil }) => (
                        <MenuItem
                          key={id}
                          onClick={() => void action({ type: "snooze", until: snoozedUntil })}
                        >
                          {label}
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                )
              ) : null}
              <MenuItem
                onClick={() =>
                  void action({ type: post.acknowledgedAt ? "unacknowledge" : "acknowledge" })
                }
              >
                {post.acknowledgedAt ? "Take acknowledgment back" : "Acknowledge"}
              </MenuItem>
              {post.alert ? (
                <MenuItem
                  onClick={() =>
                    void action({ type: post.alert?.dismissedAt ? "restore" : "dismiss" })
                  }
                >
                  {post.alert.dismissedAt ? "Not dealt with" : "Mark as dealt with"}
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem onClick={() => setDeleting(true)}>Delete</MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      {deleting ? (
        <ConfirmDelete
          title="Delete message?"
          name={post.title}
          close={() => setDeleting(false)}
          remove={() => action({ type: "delete" })}
        />
      ) : null}
    </>
  );
}

/** The message a due reminder is about: where it is and how it starts. Opens it there. */
function SavedMessageLink({
  environmentId,
  threadId,
  title,
  reminder: { messageId, excerpt },
}: {
  environmentId: EnvironmentId;
  threadId: string | null;
  title: string;
  reminder: NonNullable<ChannelPost["reminder"]>;
}) {
  const navigate = useNavigate();
  const source = markSource(messageId);
  if (source.kind !== "channel-post" && threadId === null) return null;
  return (
    <button
      type="button"
      aria-label={`Open message in ${title}${excerpt ? `: ${excerpt}` : ""}`}
      className="group/saved my-1 block w-full min-w-0 cursor-pointer rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={() => {
        if (source.kind === "channel-post")
          openChannelPost(environmentId, source.channelId, source.postId);
        else
          void navigate(
            messageRevealNavigation(environmentId, ThreadId.make(threadId!), messageId),
          );
      }}
    >
      <span className="block truncate text-xs text-muted-foreground group-hover/saved:underline">
        {title}
      </span>
      {excerpt ? <span className="line-clamp-2 group-hover/saved:underline">{excerpt}</span> : null}
    </button>
  );
}

/** What an event post is about, as a link to it where there is one to open. */
function EventSubject({ open, children }: { open: (() => void) | undefined; children: string }) {
  return open ? (
    <button
      type="button"
      className="cursor-pointer text-start underline decoration-muted-foreground/50 underline-offset-2"
      onClick={open}
    >
      {children}
    </button>
  ) : (
    children
  );
}

function MessageTime({
  value,
  age,
  utc,
  firstAt,
}: {
  value: string;
  age: string;
  utc: boolean;
  /** When a message that is renewed in place was first written, told only on pointing. */
  firstAt?: string;
}) {
  const exact = exactMessageTime(value, utc);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<time dateTime={value} className="shrink-0 whitespace-nowrap tabular-nums" />}
      >
        <span aria-hidden>{age}</span>
        <span className="sr-only">{exact}</span>
      </TooltipTrigger>
      <TooltipPopup>
        {exact}
        {firstAt ? <span className="block">First: {exactMessageTime(firstAt, utc)}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

/** Says how it went. Success stays quiet, and amber is left to posts that wait for the reader. */
function PostOutcome({ post }: { post: ChannelPost }) {
  if (post.alert) return null;
  switch (post.outcome) {
    case "none":
      return null;
    case "ok":
      return (
        <>
          <CheckIcon
            aria-hidden
            className="me-1 inline size-3.5 align-[-2px] text-success-foreground"
          />
          <span className="sr-only">Succeeded: </span>
        </>
      );
    case "warn":
      return (
        <>
          <TriangleAlertIcon
            aria-hidden
            className="me-1 inline size-3.5 align-[-2px] text-muted-foreground"
          />
          <span className="sr-only">Warning: </span>
        </>
      );
    case "fail":
      return <span className="text-destructive-foreground">Failed: </span>;
  }
}
