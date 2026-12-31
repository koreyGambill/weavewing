import { Tabs } from "@base-ui/react/tabs";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  markedChannel,
  markSource,
  type EnvironmentId,
  type MessageFollowUp,
  type MessageFollowUpUpdateInput,
  type MessageId,
  type ScopedThreadRef,
  type ThreadId,
  threadQuestionCitationSource,
} from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { openChannelPost, openChannels } from "../channels/channelNavigation";
import { ThreadOpenLink } from "../ThreadOpenLink";
import {
  BookmarkIcon,
  CircleCheckIcon,
  FlagIcon,
  MoreHorizontalIcon,
  StickyNoteIcon,
} from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { Fragment, useRef, useState, type ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  messageFollowUpsList,
  messageFollowUpsUpdate,
  useMessageFollowUpUpdate,
} from "../../state/messageFollowUps";
import { useEnvironmentQuery, useEnvironmentQuerySelector } from "../../state/query";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { formatElapsedDurationLabel, formatShortTimestamp } from "../../timestampFormat";
import { requestCustomSnooze } from "../CustomSnoozeDialog";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { keepFocusInList } from "../waiting/keepFocusInList";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Empty, EmptyDescription, EmptyMedia } from "../ui/empty";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  activeMarks,
  bookmarkInPlaceNavigation,
  bookmarkKey,
  bookmarkMenuActions,
  bookmarkNavigation,
  bookmarkText,
  bookmarkUpdate,
  undoMarkUpdate,
  isBookmarkTodo,
  isLeftOver,
  isOpenBookmarkTodo,
  isSnoozedBookmark,
  shownThreadMarks,
  bookmarkToggle,
} from "./bookmarks.logic";
import { NESTED_TAB_CLASS, NESTED_TAB_LIST_CLASS } from "../../views/viewTabs";
import { BookmarkNoteEditor } from "./BookmarkNoteEditor";

/** Servers before bookmarks list only follow-ups, and reject the `bookmarks` mode. */
function useFollowUpsAtom(environmentId: EnvironmentId | null, threadId?: ThreadId) {
  const readable = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const bookmarks = useMessageBookmarksSupported(environmentId);
  return environmentId && readable
    ? messageFollowUpsList({
        environmentId,
        input: {
          ...(threadId === undefined ? {} : { threadId }),
          ...(bookmarks ? { bookmarks: true as const, sources: ["question", "channel-post"] } : {}),
        },
      })
    : null;
}

function useFollowUps(environmentId: EnvironmentId | null, threadId?: ThreadId) {
  return useEnvironmentQuery(useFollowUpsAtom(environmentId, threadId));
}

const NO_BOOKMARKS: ReadonlyArray<MessageFollowUp> = [];
const followUpsOf = (result: AsyncResult.AsyncResult<ReadonlyArray<MessageFollowUp>, unknown>) =>
  AsyncResult.getOrElse(result, () => NO_BOOKMARKS);

/** One thread's bookmarks, for per-message lookups that render on every timeline row. */
export function useThreadFollowUpList(threadRef: ScopedThreadRef | null) {
  return useEnvironmentQuerySelector(
    useFollowUpsAtom(threadRef?.environmentId ?? null, threadRef?.threadId),
    followUpsOf,
  );
}

/** Open bookmark to-dos of one thread, for the Checklist count in the view picker. */
export function useOpenFollowUpCount(threadRef: ScopedThreadRef | null) {
  return useThreadFollowUpList(threadRef).filter(isOpenBookmarkTodo).length;
}

/** Every bookmark on one message: the whole message and its passages. */
export function useMessageBookmarks(threadRef: ScopedThreadRef | null, messageId: MessageId) {
  return useThreadFollowUpList(threadRef).filter((item) => item.messageId === messageId);
}

/** Whether the server takes plain bookmarks, assistant messages and passages. */
export function useMessageBookmarksSupported(environmentId: EnvironmentId | null) {
  const configs = useServerConfigs();
  return (
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.messageBookmarks === true
  );
}

/** Whether the server keeps a reminder on each bookmark, which snoozes a Mark until it is due. */
function useMessageBookmarkRemindersSupported(environmentId: EnvironmentId | null) {
  const configs = useServerConfigs();
  return (
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.messageBookmarkReminders === true
  );
}

/** Whether the server keeps a note on each bookmark. */
export function useMessageBookmarkNotesSupported(environmentId: EnvironmentId | null) {
  const configs = useServerConfigs();
  return (
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.messageBookmarkNotes === true
  );
}

/** Finishes or snoozes a Mark that then leaves its list, and offers to bring it back. */
function useUndoableMarkUpdate(environmentId: EnvironmentId) {
  const update = useMessageFollowUpUpdate();
  return async (item: MessageFollowUp, change: "done" | { readonly remindAt: string }) => {
    const done = change === "done";
    const result = await update(
      environmentId,
      done
        ? bookmarkUpdate(item, "done")
        : { ...bookmarkUpdate(item, "remind"), remindAt: change.remindAt },
    );
    if (result._tag !== "Success") return;
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: done ? "Mark done" : "Mark snoozed",
        description: bookmarkText(item),
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void update(environmentId, undoMarkUpdate(item, done ? "done" : "snooze", Date.now()));
          },
        },
      }),
    );
  };
}

function BookmarkMenuItems({
  environmentId,
  bookmark,
}: {
  environmentId: EnvironmentId;
  bookmark: MessageFollowUp;
}) {
  const update = useMessageFollowUpUpdate();
  return bookmarkMenuActions(bookmark).map(({ label, action }) => (
    <MenuItem
      key={action}
      onClick={() => void update(environmentId, bookmarkUpdate(bookmark, action))}
    >
      {label}
    </MenuItem>
  ));
}

/** Message action row toggles between bookmarked and to-do for the whole message; never shown to agents. */
export function MessageFollowUpButton({
  threadRef,
  messageId,
  bookmarks,
  noteSpace,
}: {
  threadRef: ScopedThreadRef;
  messageId: MessageId;
  bookmarks: ReadonlyArray<MessageFollowUp>;
  noteSpace?: "start" | "end";
}) {
  const canWrite = useAtomValue(messageFollowUpsUpdate.permissionAtom(threadRef.environmentId));
  if (!canWrite) return null;
  return (
    <BookmarkToggles
      environmentId={threadRef.environmentId}
      target={{ threadId: threadRef.threadId, messageId }}
      bookmark={bookmarks.find((item) => item.anchor === undefined) ?? null}
      {...(noteSpace ? { noteSpace } : {})}
    />
  );
}

/** A question card's toggles between bookmarked and to-do; the question itself stays as it is. */
export function QuestionBookmarkButton({
  threadRef,
  questionId,
  noteSpace,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly questionId: string;
  /** The side of the toggles that holds the note button: the one away from what they line up with. */
  readonly noteSpace: "start" | "end";
}) {
  const supported =
    useServerConfigs().get(threadRef.environmentId)?.environment.capabilities.questionBookmarks ===
    true;
  const messageId = threadQuestionCitationSource(questionId);
  const bookmarks = useMessageBookmarks(supported ? threadRef : null, messageId);
  return supported ? (
    <MessageFollowUpButton
      threadRef={threadRef}
      messageId={messageId}
      bookmarks={bookmarks}
      noteSpace={noteSpace}
    />
  ) : null;
}

/**
 * Icon toggles for one bookmark record: bookmark, to-do flag and, when asked, done. Every surface
 * that changes a bookmark uses these so they keep one shape.
 */
function BookmarkToggles({
  environmentId,
  target,
  bookmark,
  showDone = false,
  noteSpace,
}: {
  environmentId: EnvironmentId;
  target: Pick<MessageFollowUp, "threadId" | "messageId">;
  bookmark: MessageFollowUp | null;
  showDone?: boolean;
  /** Keeps the note button's place on this side while there is none, so no toggle moves. */
  noteSpace?: "start" | "end";
}) {
  const canWrite = useAtomValue(messageFollowUpsUpdate.permissionAtom(environmentId));
  const supported = useMessageBookmarksSupported(environmentId);
  const notesSupported = useMessageBookmarkNotesSupported(environmentId);
  const update = useMessageFollowUpUpdate();
  const todo = bookmark !== null && isBookmarkTodo(bookmark);
  const bookmarked = bookmark !== null && !todo;
  const done = todo && bookmark.doneAt !== null;
  const toggle = (button: "bookmark" | "todo") =>
    void update(environmentId, bookmarkToggle(target, bookmark, button));
  const note =
    !notesSupported || !canWrite ? null : bookmark ? (
      <BookmarkNoteButton environmentId={environmentId} bookmark={bookmark} />
    ) : noteSpace ? (
      <span aria-hidden className="invisible inline-flex">
        <Button type="button" size="xs" variant="ghost-muted" disabled>
          <StickyNoteIcon className="size-3" />
        </Button>
      </span>
    ) : null;
  return (
    <>
      {noteSpace === "start" ? note : null}
      {/* Servers before bookmarks hold only to-dos. */}
      {supported ? (
        <IconToggle
          label={bookmarked ? "Remove bookmark" : todo ? "Keep as bookmark only" : "Bookmark"}
          pressed={bookmarked}
          disabled={!canWrite}
          onClick={() => toggle("bookmark")}
        >
          <BookmarkIcon className={cn("size-3", bookmarked && "fill-current text-primary")} />
        </IconToggle>
      ) : null}
      <IconToggle
        label={todo ? "Remove to-do" : "Flag as to-do"}
        pressed={todo}
        disabled={!canWrite}
        onClick={() => toggle("todo")}
      >
        <FlagIcon
          className={cn(
            "size-3",
            todo && (done ? "text-muted-foreground/60" : "fill-current text-primary"),
          )}
        />
      </IconToggle>
      {showDone && todo ? (
        <IconToggle
          label={done ? "Reopen" : "Mark done"}
          pressed={done}
          disabled={!canWrite}
          onClick={() =>
            void update(environmentId, bookmarkUpdate(bookmark, done ? "reopen" : "done"))
          }
        >
          <CircleCheckIcon className={cn("size-3", done && "text-success-foreground")} />
        </IconToggle>
      ) : null}
      {noteSpace === "start" ? null : note}
    </>
  );
}

function BookmarkNoteButton({
  environmentId,
  bookmark,
}: {
  environmentId: EnvironmentId;
  bookmark: MessageFollowUp;
}) {
  const [open, setOpen] = useState(false);
  const label = bookmark.note === undefined ? "Add note" : "Edit note";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  aria-label={label}
                  aria-pressed={bookmark.note !== undefined}
                />
              }
            />
          }
        >
          <StickyNoteIcon
            className={cn("size-3", bookmark.note !== undefined && "fill-current text-primary")}
          />
        </TooltipTrigger>
        <TooltipPopup side="top">{label}</TooltipPopup>
      </Tooltip>
      <PopoverPopup aria-label="Bookmark note" padding="none" side="top">
        {open ? (
          <BookmarkNoteEditor
            environmentId={environmentId}
            bookmark={bookmark}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

/** A bookmark's saved note, kept short where space is tight. */
function BookmarkNoteText({ note, className }: { note: string; className?: string }) {
  return (
    <p
      className={cn(
        "line-clamp-4 border-l-2 border-primary/60 pl-1.5 whitespace-pre-wrap wrap-anywhere text-foreground/90",
        className,
      )}
    >
      {note}
    </p>
  );
}

/** A bookmark's status, optional text and toggles, for the hover cards beside and over its text. */
export function BookmarkCardBody({
  environmentId,
  bookmark,
  title,
  text,
}: {
  environmentId: EnvironmentId;
  bookmark: MessageFollowUp;
  title: string;
  text?: string;
}) {
  const todo = isBookmarkTodo(bookmark);
  return (
    <div className="w-64 p-2 text-xs">
      <p className="text-muted-foreground">
        {title}
        {todo ? (bookmark.doneAt ? " · done" : " · to-do") : ""}
      </p>
      {text === undefined ? null : <p className="mt-0.5 line-clamp-3 wrap-anywhere">{text}</p>}
      {bookmark.note === undefined ? null : (
        <BookmarkNoteText note={bookmark.note} className="mt-1" />
      )}
      <div className="mt-1.5 flex justify-end gap-0.5">
        <BookmarkToggles
          environmentId={environmentId}
          target={bookmark}
          bookmark={bookmark}
          showDone
        />
      </div>
    </div>
  );
}

function IconToggle({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * Stays beside a bookmarked message while its action row is hidden, and opens the menu of each
 * of the message's bookmarks.
 */
export function MessageBookmarkMarker({
  threadRef,
  bookmarks,
  className,
}: {
  threadRef: ScopedThreadRef;
  bookmarks: ReadonlyArray<MessageFollowUp>;
  className?: string;
}) {
  const canWrite = useAtomValue(messageFollowUpsUpdate.permissionAtom(threadRef.environmentId));
  if (bookmarks.length === 0) return null;
  const doneOnly = bookmarks.every((item) => isBookmarkTodo(item) && item.doneAt !== null);
  const label = bookmarks.length === 1 ? "Bookmark" : `${bookmarks.length} bookmarks`;
  return (
    <Menu>
      <MenuTrigger
        disabled={!canWrite}
        render={
          <button
            type="button"
            aria-label={`${label} actions`}
            className={cn(
              "absolute -start-5 top-3.5 inline-flex cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default",
              className,
            )}
          />
        }
      >
        <BookmarkIcon
          aria-hidden
          className={cn(
            "size-3",
            doneOnly ? "text-muted-foreground/60" : "fill-current text-primary",
          )}
        />
      </MenuTrigger>
      <MenuPopup align="start">
        {bookmarks.map((item, index) => (
          <Fragment key={bookmarkKey(item)}>
            {index > 0 ? <MenuSeparator /> : null}
            <MenuGroup>
              <MenuGroupLabel>
                <span className="block max-w-64 truncate">
                  {item.anchor === undefined ? "Whole message" : `“${item.excerpt}”`}
                  {isBookmarkTodo(item) ? (item.doneAt ? " · done" : " · to-do") : ""}
                </span>
              </MenuGroupLabel>
              <BookmarkMenuItems environmentId={threadRef.environmentId} bookmark={item} />
            </MenuGroup>
          </Fragment>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/** Where focus goes when a row leaves: a neighbour, else the scope switch, which stays put. */
function focusAfterRow(row: HTMLElement | null) {
  const boxes = [
    ...(row
      ?.closest("[data-follow-ups]")
      ?.querySelectorAll<HTMLElement>('[role="checkbox"], button[aria-pressed]') ?? []),
  ];
  const at = boxes.findIndex((box) => row?.contains(box));
  return (
    boxes[at + 1] ??
    boxes[at - 1] ??
    row
      ?.closest("[data-todos-view]")
      ?.querySelector<HTMLElement>('[aria-label="Marks scope"] [aria-selected="true"]') ??
    null
  );
}

function FollowUpRow({
  environmentId,
  item,
  hidesDone,
  canWrite,
}: {
  environmentId: EnvironmentId;
  item: MessageFollowUp;
  hidesDone: boolean;
  canWrite: boolean;
}) {
  const navigate = useNavigate();
  const update = useMessageFollowUpUpdate();
  const nowMinute = useNowMinute();
  const rowRef = useRef<HTMLDivElement>(null);
  const focusAfterMenu = useRef<HTMLElement | null>(null);
  const todo = isBookmarkTodo(item);
  const done = item.doneAt !== null;
  const text = bookmarkText(item);
  const elapsed = formatElapsedDurationLabel(item.flaggedAt, minuteTickMs(nowMinute));
  const change = (action: MessageFollowUpUpdateInput["action"]) =>
    void update(environmentId, bookmarkUpdate(item, action));
  const source = markSource(item.messageId);
  const jump = () => {
    if (source.kind === "channel-post")
      openChannelPost(environmentId, source.channelId, source.postId);
    else void navigate(bookmarkNavigation(environmentId, item));
  };
  return (
    <div
      ref={rowRef}
      role="listitem"
      className="flex min-w-0 items-start gap-1.5 rounded-md py-1 pr-0.5 hover:bg-muted/40"
    >
      {todo ? (
        <Checkbox
          className="mt-0.5"
          aria-label={done ? `Reopen ${text}` : `Mark done: ${text}`}
          checked={done}
          disabled={!canWrite || (done && isLeftOver(item))}
          onCheckedChange={() => {
            if (!done && hidesDone) focusAfterRow(rowRef.current)?.focus();
            change(done ? "reopen" : "done");
          }}
        />
      ) : (
        // As wide as a to-do's checkbox, so both lists' texts line up.
        <span className="-mx-1 -mt-0.5 flex shrink-0">
          <IconToggle
            label={`Remove bookmark: ${text}`}
            pressed
            disabled={!canWrite}
            onClick={() => {
              focusAfterRow(rowRef.current)?.focus();
              change("unflag");
            }}
          >
            <BookmarkIcon className="size-3 fill-current" />
          </IconToggle>
        </span>
      )}
      <div className="min-w-0 flex-1">
        {item.sourceGone ? (
          <SourceGone text={text} />
        ) : (
          <button
            type="button"
            className={cn(
              "line-clamp-2 text-left leading-5 wrap-anywhere hover:underline",
              done && "text-muted-foreground line-through",
            )}
            aria-label={`Jump to bookmark: ${text}`}
            onClick={jump}
          >
            {text}
          </button>
        )}
        {item.note === undefined ? null : (
          <BookmarkNoteText note={item.note} className="mt-0.5 text-xs" />
        )}
        {!done && isSnoozedBookmark(item, minuteTickMs(nowMinute)) ? (
          <MarkSnoozedUntil remindAt={item.remindAt!} className="mt-0.5" />
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5">
        <time dateTime={item.flaggedAt} className="text-3xs text-muted-foreground tabular-nums">
          {elapsed === "just now" ? "now" : elapsed}
        </time>
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon-tiny" aria-label={`Actions for ${text}`} />}
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup
            align="end"
            finalFocus={() => {
              const next = focusAfterMenu.current;
              focusAfterMenu.current = null;
              return next ?? true;
            }}
          >
            {item.sourceGone ? null : <MenuItem onClick={jump}>Jump to bookmark</MenuItem>}
            {bookmarkMenuActions(item).map(({ label, action }) => (
              <MenuItem
                key={action}
                disabled={!canWrite}
                onClick={() => {
                  const leaves =
                    action === "unflag" || action === "todo" || (hidesDone && action === "done");
                  if (leaves) focusAfterMenu.current = focusAfterRow(rowRef.current);
                  change(action);
                }}
              >
                {label}
              </MenuItem>
            ))}
            {todo && !done && canWrite && !isLeftOver(item) ? (
              <MarkSnoozeItems environmentId={environmentId} item={item} separated />
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}

/** A mark whose source no longer exists: its text, with nowhere to go. */
function SourceGone({ text }: { text: string }) {
  return (
    <>
      <p className="line-clamp-2 leading-5 wrap-anywhere text-muted-foreground">{text}</p>
      <p className="text-xs text-muted-foreground">No longer available</p>
    </>
  );
}

/** Marks as rows; across threads and channels, grouped under a link to each one. */
function MarkRows({
  environmentId,
  items,
  scoped,
  hidesDone,
  canWrite,
}: {
  environmentId: EnvironmentId;
  items: ReadonlyArray<MessageFollowUp>;
  scoped: boolean;
  hidesDone: boolean;
  canWrite: boolean;
}) {
  const groups = new Map<ThreadId, MessageFollowUp[]>();
  for (const item of items) groups.set(item.threadId, [...(groups.get(item.threadId) ?? []), item]);
  return [...groups].map(([threadId, group]) => (
    <div key={threadId} className="space-y-0.5">
      {scoped ? null : markedChannel(threadId) !== null ? (
        <button
          type="button"
          className="block max-w-full cursor-pointer truncate px-0.5 text-xs text-primary hover:underline"
          onClick={() => openChannels(`${environmentId}:${markedChannel(threadId)}`)}
        >
          {group[0]!.threadTitle}
        </button>
      ) : (
        <ThreadOpenLink
          thread={scopeThreadRef(environmentId, threadId)}
          className="block truncate px-0.5 text-xs text-primary hover:underline"
        >
          {group[0]!.threadTitle || "Untitled thread"}
        </ThreadOpenLink>
      )}
      <div role="list">
        {group.map((item) => (
          <FollowUpRow
            key={bookmarkKey(item)}
            environmentId={environmentId}
            item={item}
            hidesDone={hidesDone}
            canWrite={canWrite}
          />
        ))}
      </div>
    </div>
  ));
}

/** The plain bookmarks, of messages, passages and questions; absent while there are none. */
export function SavedSection({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId?: ThreadId;
}) {
  const query = useFollowUps(environmentId, threadId);
  const canWrite = useAtomValue(messageFollowUpsUpdate.permissionAtom(environmentId));
  const items = (query.data ?? []).filter((item) => !isBookmarkTodo(item));
  // The to-dos above read the same query and say when it fails.
  if (items.length === 0) return null;
  return (
    <section data-follow-ups aria-label="Saved" className="space-y-1">
      <h3 className="flex items-center gap-1.5 px-0.5 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
        <BookmarkIcon aria-hidden className="size-3" />
        Saved
        <span className="tabular-nums">{items.length}</span>
      </h3>
      <MarkRows
        environmentId={environmentId}
        items={items}
        scoped={threadId !== undefined}
        hidesDone={false}
        canWrite={canWrite}
      />
    </section>
  );
}

type BookmarkFilter = "all" | "todo" | "done";

/**
 * With a thread, its open bookmark to-dos above the todo tree, absent while it has none. Without
 * one, bookmark to-dos across the environment, grouped by thread.
 */
export function FollowUpSection({
  environmentId,
  threadId,
  showDone,
}: {
  environmentId: EnvironmentId;
  threadId?: ThreadId;
  showDone: boolean;
}) {
  const query = useFollowUps(environmentId, threadId);
  const canWrite = useAtomValue(messageFollowUpsUpdate.permissionAtom(environmentId));
  const bookmarksSupported = useMessageBookmarksSupported(environmentId);
  const [chosenFilter, setFilter] = useState<BookmarkFilter>("all");
  // Older servers list only open follow-ups across threads, so there is nothing to filter.
  const filter = bookmarksSupported ? chosenFilter : "todo";
  if (query.error) return <p role="alert">{query.error}</p>;
  const scoped = threadId !== undefined;
  const data = query.data ?? [];
  const items = scoped
    ? shownThreadMarks(data, showDone)
    : data.filter(
        (item) =>
          isBookmarkTodo(item) &&
          (filter === "all" || (filter === "done") === (item.doneAt !== null)),
      );
  if (!items.length && (scoped || !query.data)) return null;
  const content = items.length ? (
    <MarkRows
      environmentId={environmentId}
      items={items}
      scoped={scoped}
      hidesDone={scoped ? !showDone : filter !== "all"}
      canWrite={canWrite}
    />
  ) : (
    <Empty size="compact">
      <EmptyMedia variant="icon">
        <BookmarkIcon />
      </EmptyMedia>
      <EmptyDescription>
        {filter === "all"
          ? "No bookmark to-dos. Bookmark a message or passage as a to-do to add it here."
          : filter === "todo"
            ? "No open bookmark to-dos."
            : "No done bookmark to-dos."}
      </EmptyDescription>
    </Empty>
  );
  return (
    <section
      data-follow-ups
      aria-label="Your to-dos"
      className="space-y-1 border-b border-border/60 pb-2"
    >
      <h3 className="flex items-center gap-1.5 px-0.5 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
        <FlagIcon aria-hidden className="size-3" />
        Your to-dos
        <span className="tabular-nums">
          {scoped ? items.filter((item) => item.doneAt === null).length : items.length}
        </span>
      </h3>
      {scoped || !bookmarksSupported ? (
        content
      ) : (
        <Tabs.Root
          value={filter}
          onValueChange={(next) => {
            if (next === "all" || next === "todo" || next === "done") setFilter(next);
          }}
        >
          <Tabs.List aria-label="Filter bookmark to-dos" className={NESTED_TAB_LIST_CLASS}>
            <Tabs.Tab value="all" className={NESTED_TAB_CLASS}>
              All
            </Tabs.Tab>
            <Tabs.Tab value="todo" className={NESTED_TAB_CLASS}>
              To-do
            </Tabs.Tab>
            <Tabs.Tab value="done" className={NESTED_TAB_CLASS}>
              Done
            </Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value={filter} className="space-y-1">
            {content}
          </Tabs.Panel>
        </Tabs.Root>
      )}
    </section>
  );
}

/** When a snoozed Mark comes back, by the user's timestamp format. */
function MarkSnoozedUntil({ remindAt, className }: { remindAt: string; className?: string }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      Snoozed until{" "}
      <time dateTime={remindAt}>{formatShortTimestamp(remindAt, timestampFormat)}</time>
    </p>
  );
}

/**
 * Snooze choices for an open Mark, as a menu group: the snooze presets, a custom time and, while
 * snoozed, Unsnooze. Each sets the bookmark's reminder, which hides the Mark until it is due.
 * Absent where the server keeps no reminders or the bookmark has no id to set one on.
 */
function MarkSnoozeItems({
  environmentId,
  item,
  separated = false,
  onSnooze,
}: {
  environmentId: EnvironmentId;
  item: MessageFollowUp;
  /** Sets the group off from menu items above it. */
  separated?: boolean;
  /** Runs as a choice snoozes the Mark, before it leaves a list of active Marks. */
  onSnooze?: () => void;
}) {
  const supported = useMessageBookmarkRemindersSupported(environmentId);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const update = useMessageFollowUpUpdate();
  const updateWithUndo = useUndoableMarkUpdate(environmentId);
  const nowMinute = useNowMinute();
  if (!supported || item.id === undefined) return null;
  // Thread snoozes offer "until I unsnooze"; a reminder needs a time.
  const presets = resolveSnoozePresets(
    new Date(minuteTickMs(nowMinute)),
    timestampFormat,
    environmentId,
  ).filter((preset) => preset.id !== "indefinite");
  const remind = (remindAt?: string) => {
    if (remindAt === undefined) {
      void update(environmentId, bookmarkUpdate(item, "remind"));
      return;
    }
    onSnooze?.();
    void updateWithUndo(item, { remindAt });
  };
  const remindAtCustomTime = async () => {
    const choice = await requestCustomSnooze({
      title: "Snooze mark",
      description: "Hide this to-do until the time you choose.",
    });
    if (choice !== null) remind(choice.snoozedUntil);
  };
  return (
    <>
      {separated ? <MenuSeparator /> : null}
      <MenuGroup>
        <MenuGroupLabel>Snooze until</MenuGroupLabel>
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={() => {
              const choice = pickSnoozePreset(
                presets,
                preset.id,
                timestampFormat,
                environmentId,
                "Could not snooze mark",
              );
              if (choice) remind(choice.snoozedUntil);
            }}
          >
            {preset.label}
            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
          </MenuItem>
        ))}
        <MenuItem onClick={() => void remindAtCustomTime()}>Custom…</MenuItem>
        {item.remindAt === undefined ? null : (
          <MenuItem onClick={() => remind()}>Unsnooze</MenuItem>
        )}
      </MenuGroup>
    </>
  );
}

/**
 * One thread's active Marks for the area above its composer: open to-dos that are not snoozed,
 * each with a jump to its passage, Done, and Snooze. Re-reads the clock each minute, so a Mark
 * whose snooze ends comes back while the list is open.
 */
export function useActiveMarks(threadRef: ScopedThreadRef) {
  const nowMinute = useNowMinute();
  return activeMarks(useThreadFollowUpList(threadRef), minuteTickMs(nowMinute));
}

// Module-level, so React calls it once as the list opens and never refocuses it on a render.
const focusOnOpen = (element: HTMLDivElement | null) => element?.focus({ preventScroll: true });

export function ComposerMarksList({
  threadRef,
  marks,
}: {
  threadRef: ScopedThreadRef;
  marks: ReadonlyArray<MessageFollowUp>;
}) {
  const { environmentId } = threadRef;
  const canWrite = useAtomValue(messageFollowUpsUpdate.permissionAtom(environmentId));
  return (
    <div
      role="group"
      aria-label="Marks"
      tabIndex={-1}
      ref={focusOnOpen}
      className="rounded-md outline-none"
    >
      <ul className="space-y-0.5">
        {marks.map((item) => (
          <ComposerMarkRow
            key={bookmarkKey(item)}
            environmentId={environmentId}
            item={item}
            canWrite={canWrite}
          />
        ))}
      </ul>
    </div>
  );
}

function ComposerMarkRow({
  environmentId,
  item,
  canWrite,
}: {
  environmentId: EnvironmentId;
  item: MessageFollowUp;
  canWrite: boolean;
}) {
  const navigate = useNavigate();
  const updateWithUndo = useUndoableMarkUpdate(environmentId);
  const text = bookmarkText(item);
  const leave = (from: HTMLElement | null) => {
    const refocus = from === null ? undefined : keepFocusInList(from);
    // The row leaves as the list refetches; keep the keyboard on the next one.
    if (refocus) requestAnimationFrame(refocus);
  };
  const snoozeTrigger = useRef<HTMLButtonElement>(null);
  const canSnooze = useMessageBookmarkRemindersSupported(environmentId) && item.id !== undefined;
  return (
    <li
      data-waiting-row
      className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-accent"
    >
      <FlagIcon aria-hidden className="size-3.5 shrink-0 fill-current text-primary" />
      {item.sourceGone ? (
        <div className="min-w-0 flex-1">
          <SourceGone text={text} />
        </div>
      ) : (
        <button
          type="button"
          aria-label={`Jump to mark: ${text}`}
          className="min-w-0 flex-1 cursor-pointer truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={() => void navigate(bookmarkInPlaceNavigation(environmentId, item))}
        >
          {text}
        </button>
      )}
      {canWrite ? (
        <>
          {canSnooze ? (
            <Menu>
              <MenuTrigger
                ref={snoozeTrigger}
                render={<Button size="xs" variant="outline" aria-label={`Snooze mark: ${text}`} />}
              >
                Snooze
              </MenuTrigger>
              <MenuPopup align="end">
                <MarkSnoozeItems
                  environmentId={environmentId}
                  item={item}
                  onSnooze={() => leave(snoozeTrigger.current)}
                />
              </MenuPopup>
            </Menu>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            aria-label={`Done: ${text}`}
            onClick={(event) => {
              leave(event.currentTarget);
              void updateWithUndo(item, "done");
            }}
          >
            Done
          </Button>
        </>
      ) : null}
    </li>
  );
}
