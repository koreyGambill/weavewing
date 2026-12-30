import { ExactTime } from "../ExactTime";
import { personalTodos } from "@weave/shared/personalTodos";
import { Tabs } from "@base-ui/react/tabs";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  ThreadId,
  LIST_MAX_DEPTH,
  latestListEntry,
  listItemLinksPending,
  listItemNeedsHandoff,
  type ListItem,
  type ScopedThreadRef,
  type ThreadListEntry,
  type ThreadListUpdateInput,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { ThreadOpenLink } from "../ThreadOpenLink";
import {
  BookOpenTextIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  MoreHorizontalIcon,
  NotebookTextIcon,
  PlusIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import {
  threadArtifactList,
  threadListRead,
  threadListSavedRead,
  threadListUpdate,
} from "../../state/threadWorkspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Empty, EmptyDescription, EmptyMedia } from "../ui/empty";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { Toggle } from "../ui/toggle";
import { FollowUpSection, SavedSection, useThreadFollowUpList } from "./FollowUps";
import { shownThreadMarks } from "./bookmarks.logic";
import { useConnectedEnvironmentIds, useEnvironments } from "../../state/environments";
import { VIEW_TAB_CLASS, VIEW_TAB_LIST_CLASS } from "../../views/viewTabs";
import {
  todoDepth,
  todoIndentMove,
  todoTabUpdate,
  todoTree,
  visibleTodoIds,
  type TodoNode,
} from "./todoList.logic";

type Change = ThreadListUpdateInput["changes"][number];

function ThreadListView({ threadRef }: { threadRef: ScopedThreadRef }) {
  const readable = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    readable
      ? threadListRead({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, all: true },
        })
      : null,
  );
  const savedRead = useEnvironmentQuery(
    readable
      ? threadListSavedRead({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, all: true, savedOnly: true },
        })
      : null,
  );
  const artifacts = useEnvironmentQuery(
    readable
      ? threadArtifactList({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const canWrite = useAtomValue(threadListUpdate.permissionAtom(threadRef.environmentId));
  const update = useAtomCommand(threadListUpdate, { reportFailure: false });
  const showClosed = useThreadContextSidebarStore((state) => state.todoShowClosed);
  // The same query FollowUpSection reads, so the empty state agrees with the Marks shown above it.
  const marksShown = shownThreadMarks(useThreadFollowUpList(threadRef), showClosed).length > 0;
  const newItemRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState<ThreadListEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [parent, setParent] = useState<ListItem | null>(null);
  // Kept here so an item's editor stays open when indenting moves its row to a new parent.
  const [editing, setEditing] = useState<string | null>(null);
  const focusTextRef = useRef<string | null>(null);
  const [error, setError] = useState("");
  // Once the live read answers that the thread has no list, nothing saved earlier stands in for it.
  const missing = query.data !== null && query.data.length === 0;
  const entry = missing
    ? undefined
    : latestListEntry([query.data?.[0], saved, savedRead.data?.[0]]);
  const mutate = async (change: Pick<ThreadListUpdateInput, "changes" | "order">) => {
    if (!entry || busy || !canWrite) return;
    setBusy(true);
    setError("");
    let ok = false;
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, expectedRevision: entry.revision, ...change },
    });
    if (result._tag === "Success") {
      ok = true;
      setSaved({ ...entry, ...result.value });
      query.refresh();
      artifacts.refresh();
    } else {
      const cause = squashAtomCommandFailure(result);
      setError(cause instanceof Error ? cause.message : String(cause));
      query.refresh();
      // The live read can take seconds, so the saved read shows the revision that refused the write.
      savedRead.refresh();
    }
    setBusy(false);
    return ok;
  };
  if (!readable)
    return <p className="text-xs text-muted-foreground">This connection cannot read todos.</p>;
  if (!entry)
    return (
      <p className="text-xs text-muted-foreground">
        {query.error ?? (missing ? "This thread is no longer on its server." : "Loading todos…")}
      </p>
    );
  const personal = personalTodos(entry.items);
  const linksPending = personal.some(listItemLinksPending);
  const tree = todoTree(personal, { filter: "all", showClosed });
  const done = personal.filter((item) => item.state === "done").length;
  const move = (id: string, direction: number) => {
    const order = entry.items.map((item) => item.id);
    const from = order.indexOf(id);
    const personalIndex = personal.findIndex((item) => item.id === id);
    const neighbor = personal[personalIndex + direction];
    const to = neighbor ? order.indexOf(neighbor.id) : -1;
    if (to < 0) return;
    [order[from], order[to]] = [order[to]!, order[from]!];
    void mutate({ changes: [], order });
  };
  const visible = visibleTodoIds(tree);
  /** `draftText` is undefined from the menu, and the editor's draft (or null) from Tab. */
  const indent = (id: string, direction: "in" | "out", draftText?: string | null) => {
    const update = todoTabUpdate(entry.items, id, draftText ?? null, direction, visible, personal);
    if (!update) return false;
    focusTextRef.current = draftText === undefined ? null : id;
    void mutate(update);
    return true;
  };
  const artifactCounts = new Map(
    artifacts.data?.map((artifact) => [artifact.id, artifact.unansweredQuestions]),
  );
  const artifactTitles = new Map(artifacts.data?.map((artifact) => [artifact.id, artifact.title]));
  const renderBranch = (node: TodoNode) => (
    <div key={node.item.id} role="listitem">
      <TodoRow
        node={node}
        hidesClosed={!showClosed}
        expanded={editing === node.item.id}
        onExpandedChange={(open) => setEditing(open ? node.item.id : null)}
        takeTextFocus={() => {
          if (focusTextRef.current !== node.item.id) return false;
          focusTextRef.current = null;
          return true;
        }}
        collapsed={collapsed.has(node.item.id)}
        onToggle={() =>
          setCollapsed((current) => {
            const next = new Set(current);
            if (next.has(node.item.id)) next.delete(node.item.id);
            else next.add(node.item.id);
            return next;
          })
        }
        onAddChild={
          todoDepth(
            entry.items,
            entry.items.find((item) => item.id === node.item.id)!,
          ) <
          LIST_MAX_DEPTH - 1
            ? () => setParent(node.item)
            : undefined
        }
        newItemRef={newItemRef}
        disabled={!canWrite || busy}
        onChange={(change) => void mutate({ changes: [{ id: node.item.id, ...change }] })}
        onMove={(direction) => move(node.item.id, direction)}
        canIndent={todoIndentMove(entry.items, node.item.id, "in", visible, personal) !== undefined}
        canOutdent={
          todoIndentMove(entry.items, node.item.id, "out", visible, personal) !== undefined
        }
        onIndent={(direction, draftText) => indent(node.item.id, direction, draftText)}
        artifactCounts={artifactCounts}
        artifactTitles={artifactTitles}
        threadRef={threadRef}
      />
      {node.children.length && !collapsed.has(node.item.id) ? (
        <div role="list" className="ml-[7px] border-l border-border/60 pl-2">
          {node.children.map(renderBranch)}
        </div>
      ) : null}
    </div>
  );
  return (
    <div className="@container mx-auto w-full max-w-4xl space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={showClosed ? "Showing done and dropped" : "Hiding done and dropped"}
              />
            }
          >
            {showClosed ? <EyeIcon /> : <EyeOffIcon />}
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuCheckboxItem
              variant="switch"
              checked={showClosed}
              onCheckedChange={(checked) =>
                useThreadContextSidebarStore.getState().setTodoShowClosed(checked)
              }
            >
              Show done and dropped
            </MenuCheckboxItem>
          </MenuPopup>
        </Menu>
        {personal.length ? (
          <span
            className="ml-auto shrink-0 tabular-nums text-muted-foreground"
            aria-label={`${done} of ${personal.length} done`}
          >
            {done}/{personal.length}
            <span className="hidden @min-[22rem]:inline"> done</span>
          </span>
        ) : null}
      </div>
      <FollowUpSection
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        showDone={showClosed}
      />
      {tree.length ? (
        <h3 className="px-0.5 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
          To-dos
        </h3>
      ) : null}
      <div role="list" aria-label="Todos">
        {tree.map(renderBranch)}
      </div>
      {!tree.length ? (
        personal.length ? (
          <p className="px-1 py-2 text-muted-foreground">
            No open to-dos. Show done and dropped to see the rest.
          </p>
        ) : marksShown ? null : (
          <Empty size="compact">
            <EmptyMedia variant="icon">
              <ListChecksIcon />
            </EmptyMedia>
            <EmptyDescription>No to-dos yet. Add one below.</EmptyDescription>
          </Empty>
        )
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : query.error ? (
        <p role="alert" className="text-xs text-destructive">
          {linksPending ? "Could not check linked work" : "Could not refresh todos"}: {query.error}
        </p>
      ) : null}
      <form
        className="space-y-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim())
            void mutate({
              changes: [{ text: text.trim(), owner: "you", parentId: parent?.id ?? null }],
            }).then((ok) => {
              if (ok) {
                setText("");
                setParent(null);
              }
            });
        }}
      >
        {parent ? (
          <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">Under: {parent.text}</span>
            <Button size="xs" variant="ghost" onClick={() => setParent(null)}>
              Cancel
            </Button>
          </div>
        ) : null}
        <div className="flex items-center gap-1">
          <Input
            ref={newItemRef}
            size="compact"
            aria-label="New todo"
            placeholder="Add a todo…"
            value={text}
            disabled={!canWrite || busy}
            onChange={(event) => setText(event.target.value)}
          />
          <Button
            type="submit"
            size="icon-sm"
            variant="ghost"
            aria-label="Add todo"
            disabled={!canWrite || busy || !text.trim()}
          >
            <PlusIcon />
          </Button>
        </div>
      </form>
      <SavedSection environmentId={threadRef.environmentId} threadId={threadRef.threadId} />
    </div>
  );
}

function TodoRow({
  node,
  hidesClosed,
  expanded,
  onExpandedChange,
  takeTextFocus,
  collapsed,
  onToggle,
  onAddChild,
  newItemRef,
  disabled,
  onChange,
  onMove,
  canIndent,
  canOutdent,
  onIndent,
  artifactCounts,
  artifactTitles,
  threadRef,
}: {
  node: TodoNode;
  /** Closing a childless row removes it, so focus has to move on first. */
  hidesClosed: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  /** True once, for the row whose text keeps focus after Tab moved it. */
  takeTextFocus: () => boolean;
  collapsed: boolean;
  onToggle: () => void;
  onAddChild: (() => void) | undefined;
  newItemRef: React.RefObject<HTMLInputElement | null>;
  disabled: boolean;
  onChange: (change: Omit<Change, "id">) => void;
  onMove: (direction: number) => void;
  canIndent: boolean;
  canOutdent: boolean;
  onIndent: (direction: "in" | "out", draftText?: string | null) => boolean;
  artifactCounts: Map<string, number>;
  artifactTitles: Map<string, string>;
  threadRef: ScopedThreadRef;
}) {
  const { item, progress } = node;
  const focusNewItem = useRef(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const focusAfterMenu = useRef<HTMLElement | null>(null);
  // Tab already wrote the text with the move, so the blur that follows must not write it again.
  const skipBlurSave = useRef(false);
  const [textRef] = useState(() => (input: HTMLInputElement | null) => {
    if (input && takeTextFocus()) input.focus();
  });
  const [details, setDetails] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const noteVisible = noteOpen || expanded;
  const terminal = item.state === "done" || item.state === "dropped";
  const openLink = listItemNeedsHandoff(item);
  // Done or handed off depends on the linked work's live state, so wait until it is known.
  const completionPending = !terminal && listItemLinksPending(item);
  const saveText = () => {
    if (skipBlurSave.current) skipBlurSave.current = false;
    else if (text?.trim() && text.trim() !== item.text) onChange({ text: text.trim() });
    setText(null);
  };
  const onTextKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key !== "Tab") return;
    if (onIndent(event.shiftKey ? "out" : "in", text ?? null)) {
      event.preventDefault();
      skipBlurSave.current = true;
      setText(null);
    }
  };
  return (
    <div ref={rowRef} className={cn("rounded-md hover:bg-muted/40", node.context && "opacity-60")}>
      <div className="flex min-w-0 items-start gap-1.5 py-1 pr-0.5">
        <Checkbox
          className="mt-0.5"
          aria-label={terminal ? `Reopen ${item.text}` : `Complete ${item.text}`}
          checked={terminal}
          disabled={disabled || completionPending}
          onCheckedChange={() => {
            if (!terminal && hidesClosed && !node.children.length)
              neighborCheckbox(rowRef.current)?.focus();
            onChange({ state: terminal ? "open" : openLink ? "handed_off" : "done" });
          }}
        />
        {item.details ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Toggle
                  size="micro"
                  aria-label={`Toggle note for ${item.text}`}
                  pressed={noteVisible}
                  onPressedChange={(next) => {
                    setNoteOpen(next);
                    if (!next) onExpandedChange(false);
                  }}
                />
              }
            >
              {noteVisible ? <BookOpenTextIcon /> : <NotebookTextIcon />}
            </TooltipTrigger>
            <TooltipPopup>{noteVisible ? "Hide note" : "Show note"}</TooltipPopup>
          </Tooltip>
        ) : (
          <span aria-hidden className="size-5 shrink-0" />
        )}
        <div className="min-w-0 flex-1 leading-5">
          <button
            type="button"
            className={cn(
              "text-left wrap-anywhere hover:underline",
              terminal && "text-muted-foreground line-through",
            )}
            aria-expanded={expanded}
            onClick={() => onExpandedChange(!expanded)}
          >
            {item.text}
          </button>
          {item.state === "dropped" ? (
            <span className="ml-1 text-3xs text-muted-foreground">dismissed</span>
          ) : item.state === "handed_off" ? (
            <span className="ml-1 text-3xs text-muted-foreground">handed off</span>
          ) : null}
          {progress ? (
            <>
              <span className="ml-1 text-3xs tabular-nums text-muted-foreground">
                {progress.done}/{progress.total}
              </span>
              <Button
                variant="ghost"
                size="icon-tiny"
                className="align-middle"
                aria-label={`${collapsed ? "Expand" : "Collapse"} ${item.text}`}
                aria-expanded={!collapsed}
                onClick={onToggle}
              >
                {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
              </Button>
            </>
          ) : null}
          {item.links.map((link) => (
            <TodoLinkChip
              key={`${link.type}:${link.target}`}
              link={link}
              item={item}
              artifactCounts={artifactCounts}
              artifactTitles={artifactTitles}
              threadRef={threadRef}
            />
          ))}
        </div>
        <ItemTimestamp item={item} />
        <Menu>
          <MenuTrigger
            render={
              <Button variant="ghost" size="icon-tiny" aria-label={`Actions for ${item.text}`} />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup
            align="end"
            finalFocus={() => {
              if (focusAfterMenu.current) {
                const next = focusAfterMenu.current;
                focusAfterMenu.current = null;
                return next;
              }
              if (!focusNewItem.current) return true;
              focusNewItem.current = false;
              newItemRef.current?.scrollIntoView({ block: "nearest" });
              return newItemRef.current;
            }}
          >
            <MenuItem onClick={() => onExpandedChange(true)}>
              {item.details ? "Edit note" : "Add note"}
            </MenuItem>
            <MenuItem
              disabled={disabled || !onAddChild}
              onClick={() => {
                focusNewItem.current = true;
                onAddChild?.();
              }}
            >
              Add sub-item
            </MenuItem>
            <MenuItem disabled={disabled || !canIndent} onClick={() => onIndent("in")}>
              Indent
            </MenuItem>
            <MenuItem disabled={disabled || !canOutdent} onClick={() => onIndent("out")}>
              Outdent
            </MenuItem>
            <MenuItem disabled={disabled} onClick={() => onMove(-1)}>
              Move up
            </MenuItem>
            <MenuItem disabled={disabled} onClick={() => onMove(1)}>
              Move down
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              disabled={disabled}
              onClick={() => {
                if (!terminal && hidesClosed && !node.children.length)
                  focusAfterMenu.current = neighborCheckbox(rowRef.current);
                onChange({ state: terminal ? "open" : "dropped" });
              }}
            >
              {terminal ? "Reopen" : "Dismiss"}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      {noteOpen && !expanded && item.details ? (
        <p className="whitespace-pre-wrap break-words pb-2 pl-5.5 pr-1 text-xs text-muted-foreground">
          {item.details}
        </p>
      ) : null}
      {expanded ? (
        <div className="space-y-1.5 pb-2 pl-5.5 pr-1">
          <Input
            ref={textRef}
            size="compact"
            aria-label={`Text for ${item.text}`}
            value={text ?? item.text}
            disabled={disabled}
            onChange={(event) => setText(event.target.value.replace(/[\r\n]+/g, " "))}
            onKeyDown={onTextKeyDown}
            onBlur={saveText}
          />
          <Textarea
            size="sm"
            rows={2}
            aria-label={`Note for ${item.text}`}
            placeholder="Add a note…"
            value={details ?? item.details}
            disabled={disabled}
            onChange={(event) => setDetails(event.target.value)}
            onBlur={() => {
              if (details !== null && details !== item.details) onChange({ details });
              setDetails(null);
            }}
          />
          <p className="text-3xs text-muted-foreground">
            {item.doneAt ? "Completed" : "Added"} <ExactTime at={item.doneAt ?? item.createdAt} /> ·
            Tab indents, Shift+Tab outdents
          </p>
        </div>
      ) : null}
    </div>
  );
}

function neighborCheckbox(row: HTMLElement | null) {
  const boxes = [
    ...(row?.closest('[aria-label="Todos"]')?.querySelectorAll<HTMLElement>('[role="checkbox"]') ??
      []),
  ];
  const at = boxes.findIndex((box) => row?.contains(box));
  return boxes[at + 1] ?? boxes[at - 1] ?? null;
}

function TodoLinkChip({
  link,
  item,
  artifactCounts,
  artifactTitles,
  threadRef,
}: {
  link: ListItem["links"][number];
  item: ListItem;
  artifactCounts: Map<string, number>;
  artifactTitles: Map<string, string>;
  threadRef: ScopedThreadRef;
}) {
  const state = item.linkStates?.find(
    (live) => live.type === link.type && live.target === link.target,
  );
  const label =
    (link.type === "artifact" ? artifactTitles.get(link.target) : undefined) ??
    (link.type === "ticket" ? link.target : state?.title) ??
    link.target;
  const count = link.type === "artifact" ? artifactCounts.get(link.target) : undefined;
  const status =
    link.type === "artifact"
      ? null
      : (state?.label ?? (listItemLinksPending(item) ? "Checking…" : null));
  const description = `${label}${status ? ` · ${status}` : ""}${count ? ` · ${count} unanswered` : ""}`;
  const content = (
    <span className="flex min-w-0 max-w-32 items-center gap-1">
      {link.type === "thread" && state?.state === "open" ? (
        <LoaderCircleIcon className="size-3" aria-label="Lane running" />
      ) : null}
      <span className="min-w-0 truncate">
        {label}
        {status ? ` · ${status}` : ""}
      </span>
      {count ? <span className="shrink-0">· {count}</span> : null}
    </span>
  );
  const chip =
    link.type === "artifact" ? (
      <Badge
        variant="outline"
        size="sm"
        render={
          <button
            type="button"
            aria-label={`Open artifact: ${description}`}
            onClick={() =>
              useThreadContextSidebarStore.getState().show("links", {
                section: "links:artifacts",
                artifactId: link.target,
                artifactThread: threadRef,
              })
            }
          />
        }
      >
        {content}
      </Badge>
    ) : link.type === "thread" ? (
      <Badge
        variant="outline"
        size="sm"
        render={
          <ThreadOpenLink
            thread={scopeThreadRef(threadRef.environmentId, ThreadId.make(link.target))}
          />
        }
      >
        {content}
      </Badge>
    ) : (
      <Badge
        variant="outline"
        size="sm"
        render={<a href={state?.url ?? link.target} target="_blank" rel="noreferrer" />}
      >
        {content}
      </Badge>
    );
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="ml-1 inline-flex align-middle" />}>
        {chip}
      </TooltipTrigger>
      <TooltipPopup>{description}</TooltipPopup>
    </Tooltip>
  );
}

/** Todos with Thread and All scope tabs; All lists the environment's open follow-ups. */
export function ThreadTodosView({ threadRef }: { threadRef: ScopedThreadRef }) {
  const scope = useThreadContextSidebarStore((state) => state.todoScope);
  const connected = useConnectedEnvironmentIds();
  const { presentationById } = useEnvironments();
  const environmentLabel = presentationById.get(threadRef.environmentId)?.entry.target.label;
  return (
    <Tabs.Root
      data-todos-view
      value={scope}
      onValueChange={(next) => {
        if (next === "thread" || next === "all")
          useThreadContextSidebarStore.getState().setTodoScope(next);
      }}
      className="@container mx-auto w-full max-w-4xl space-y-2 px-2.5 py-2.5 text-xs"
    >
      <Tabs.List aria-label="Marks scope" className={VIEW_TAB_LIST_CLASS}>
        <Tabs.Tab value="thread" className={VIEW_TAB_CLASS}>
          Thread
        </Tabs.Tab>
        <Tabs.Tab value="all" className={VIEW_TAB_CLASS}>
          All
        </Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel
        value={scope}
        className="space-y-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {scope === "all" && connected.length > 1 && environmentLabel ? (
          <p className="truncate px-0.5 text-muted-foreground">On {environmentLabel}</p>
        ) : null}
        {scope === "thread" ? (
          <ThreadListView threadRef={threadRef} />
        ) : (
          <>
            <FollowUpSection environmentId={threadRef.environmentId} showDone={false} />
            <SavedSection environmentId={threadRef.environmentId} />
          </>
        )}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function ItemTimestamp({ item }: { item: ListItem }) {
  const nowMinute = useNowMinute();
  const timestamp = item.doneAt ?? item.createdAt;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={timestamp}
            className="hidden shrink-0 text-3xs text-muted-foreground @min-[320px]:inline"
          />
        }
      >
        {formatElapsedDurationLabel(timestamp, minuteTickMs(nowMinute))}
      </TooltipTrigger>
      <TooltipPopup>
        <ExactTime at={timestamp} />
      </TooltipPopup>
    </Tooltip>
  );
}
