import { collectWorkspaceMarks } from "@weave/shared/workspaceMarks";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { DelegateRoleChip } from "./chat/DelegateRoleChip";
import {
  AuthOrchestrationReadScope,
  ThreadId,
  type ScopedThreadRef,
  type ThreadMark,
} from "@weave/contracts";
import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { sourceControlClients } from "@weave/client-runtime/source-control-clients";
import {
  ChevronLeftIcon,
  FilesIcon,
  LinkIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { use, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ThreadDetailsConversations,
  useThreadDetailsDestinations,
} from "./chat/ThreadDetailsDestination";
import type { DetailsHostKind, DetailsPart } from "./ToolSidebar.logic";
import { configuredHostedAppUrl } from "../hostedPairing";
import { CheckedLabel, ToolFilterMenuTrigger } from "./ToolFilterMenuTrigger";
import { useNowMinute } from "../hooks/useNowMinute";
import { showThreadFile } from "../hooks/useOpenThreadFile";
import { useRenderedAppearance } from "../hooks/useTheme";
import { threadEnvironment, useEnvironmentThread } from "../state/threads";
import { workMapSnapshot } from "../state/workMap";
import { useAtomCommand } from "../state/use-atom-command";
import { copyThreadReference } from "../lib/copyThreadReference";
import { cn } from "../lib/utils";
import { useOpenPrLink } from "../lib/openPullRequestLink";
import { formatElapsedDurationLabel } from "../timestampFormat";
import {
  selectArtifacts,
  selectLinks,
  type ArtifactShow,
  type ArtifactSort,
  type LinksTab,
} from "./threadToolFilters.logic";
import { threadTickets } from "../threadTickets";
import { Tabs } from "@base-ui/react/tabs";
import { useToolSidebarStore } from "../toolSidebarStore";
import {
  formatSideToolTime,
  SideToolCopyButton,
  SideToolEmpty,
  SideToolStrip,
  SideToolTable,
  SideToolTabs,
  SideToolTime,
  SideToolUtcToggle,
  useSideToolCopy,
  useSideToolPreferences,
} from "./SideToolFrame";
import {
  conversationFileLinks,
  formatFileLinkRange,
  type ConversationFileLink,
  type FileLinkRange,
} from "../conversationFileLinks";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import {
  useProject,
  useQuietThreadProjection,
  useThreadRelationshipShells,
  useThreadShell,
  useThreadHistory,
  useThreadLinkableMessages,
} from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { threadMarksGet } from "../state/threadMarks";
import { threadWorkspaceGet, useLinkStates } from "../state/threadWorkspace";
import { useXwingEnvironmentsSupport } from "../state/xwingEnvironments";
import { talkedWithThreads, withDelegates } from "../threadContextSidebar";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import { ThreadOpenLink } from "./ThreadOpenLink";
import {
  type DraftId,
  useComposerDraftModelState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { ThreadInspectPanel, type ThreadInspectSection } from "./insights/ThreadInspectPanel";
import { ToolHeaderButton, useRegisterDetails } from "./threadToolsHost";
import { ArtifactsPanel } from "./reviews/ThreadWorkspacePanel";
import { Badge } from "./ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { Button } from "./ui/button";
import { MiddleTruncate } from "./ui/middle-truncate";
import { Empty, EmptyDescription, EmptyMedia } from "./ui/empty";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { useThreadEnvironmentUsage } from "./xwing/ThreadEnvironments";
import { XwingEnvironmentsPanel } from "./xwing/XwingEnvironmentsPanel";
import { FileRemoteMenuSection } from "./files/FileRemoteActions";

/**
 * Where a part of the conversation's details card moves into a view. It shows `fallback` while
 * the card is not here, such as for a thread whose conversation is not on screen, and points to
 * the host that shows the part when another one does.
 */
export function ThreadDetailsSlot({
  threadRef,
  part,
  host,
  fallback,
}: {
  threadRef: ScopedThreadRef;
  part: DetailsPart;
  host: DetailsHostKind;
  fallback?: ReactNode;
}) {
  const register = useRegisterDetails();
  const { environmentId, threadId } = threadRef;
  // The compiler keeps this callback while its inputs hold, so the part registers once per host.
  const ref = (element: HTMLDivElement) =>
    register({ threadRef: { environmentId, threadId }, element, part, host });
  return (
    <div
      ref={ref}
      data-details-part={part}
      className="@container group/details-destination mx-auto w-full max-w-4xl empty:hidden"
    >
      <DetailsElsewhere threadRef={threadRef} part={part} host={host} fallback={fallback} />
    </div>
  );
}

const DETAILS_HOST_NAMES: Record<DetailsHostKind, string> = {
  tile: "the tile",
  panel: "the side panel",
};

const DETAILS_PART_NAMES: Record<DetailsPart, string> = {
  environment: "workspace, branch and changes",
  lineage: "related threads",
  context: "thread's usage and history",
};

// A part shows content when its slot holds a row other than a section, or a section whose rows
// rendered; a section whose rows all rendered nothing collapses (see ThreadDetailsSection).
const DETAILS_CONTENT =
  "[data-context-thread-details] > :not(section), [data-context-thread-details] > section:not(:has(> div:last-child:empty))";

/** Whether `element` shows a part of a details card, following it as the part's rows change. */
function useShowsDetails(element: HTMLElement | null): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (element === null) return () => {};
      const observer = new MutationObserver(onChange);
      observer.observe(element, { childList: true, subtree: true });
      return () => observer.disconnect();
    },
    () => element?.querySelector(DETAILS_CONTENT) != null,
  );
}

/** A part's fallback, or a pointer to the host that shows the same thread's part of the card. */
function DetailsElsewhere({
  threadRef,
  part,
  host,
  fallback,
}: {
  threadRef: ScopedThreadRef;
  part: DetailsPart;
  host: DetailsHostKind;
  fallback: ReactNode;
}) {
  const destination = useThreadDetailsDestinations(threadRef)[part];
  const onScreen = use(ThreadDetailsConversations).some(
    (conversation) =>
      conversation.environmentId === threadRef.environmentId &&
      conversation.threadId === threadRef.threadId,
  );
  const other = onScreen && destination && destination.host !== host ? destination : null;
  const elsewhere = useShowsDetails(other?.element ?? null) ? other : null;
  if (!elsewhere && !fallback) return null;
  return (
    <div className="px-2.5 py-1 text-xs [:where([class~='group/details-destination']):has([data-context-thread-details]:not(:empty))_&]:hidden">
      {fallback}
      {elsewhere ? (
        <Button
          size="xs"
          variant="link"
          className="mt-1"
          onClick={() => {
            const { element } = elsewhere;
            element.scrollIntoView({ block: "nearest" });
            element
              .querySelector<HTMLElement>('button, a[href], [tabindex]:not([tabindex="-1"])')
              ?.focus({ preventScroll: true });
          }}
        >
          The {DETAILS_PART_NAMES[part]} are in {DETAILS_HOST_NAMES[elsewhere.host]}
        </Button>
      ) : null}
    </div>
  );
}

export function SectionHeading({ children }: { children: ReactNode }) {
  return <h3 className="text-xs font-medium text-muted-foreground">{children}</h3>;
}

/** A row's copy button and ⋯ menu, shown on hover, focus or while the menu is open. */
function RowActions({
  visible = false,
  label,
  copied,
  onCopy,
  copyLabel,
  children,
}: {
  visible?: boolean;
  label: string;
  copied: boolean;
  onCopy: () => void;
  copyLabel: string;
  children: ReactNode;
}) {
  return (
    <div
      className={
        visible
          ? "flex shrink-0 items-center"
          : "flex shrink-0 items-center opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100"
      }
    >
      <SideToolCopyButton
        label={`${copyLabel}: ${label}`}
        tooltip={copyLabel}
        size={visible ? "icon-sm" : "icon-tiny"}
        copied={copied}
        onCopy={onCopy}
      />
      <Menu>
        <MenuTrigger
          render={<Button variant="ghost" size="icon-tiny" aria-label={`Actions for ${label}`} />}
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">{children}</MenuPopup>
      </Menu>
    </div>
  );
}

const rowClass =
  "group/row flex min-w-0 items-start gap-1 rounded-md px-1.5 py-1 hover:bg-muted/40 focus-within:bg-muted/40";

export type LinkRow = Parameters<typeof selectLinks>[0][number] & {
  key: string;
  link: ReactNode;
  title: ReactNode;
  state: ReactNode;
  copyText: string;
  copyLabel?: string;
  copyValue?: string;
  onCopy?: () => void;
  menu: ReactNode;
  /** How a related thread is related. */
  relation?: string | undefined;
  /** What the agent or the tracker calls it, where that says more than its label. */
  name?: string | undefined;
  /** More about it in a few words. */
  about?: string | undefined;
  /** How it stands, such as "merged". */
  standing?: string | undefined;
  /** Where it opens: an address, a thread, or a place in the app. */
  href?: string | undefined;
  opens?: ScopedThreadRef | (() => void) | undefined;
  /** Shown in a full-width row beneath, such as the sources of an indexed link. */
  detail?: ReactNode;
};

const linkTabs = [
  { value: "all", label: "All" },
  { value: "ticket", label: "Tickets" },
  { value: "pull-request", label: "Pull requests" },
  { value: "file", label: "Files" },
] as const;

export const linkClass =
  "block min-w-0 max-w-full whitespace-nowrap font-mono text-primary hover:underline";

const emptyLinkTab: Record<LinksTab, string> = {
  all: "Tickets, pull requests, links and files appear here.",
  ticket: "No tickets linked in this thread yet.",
  "pull-request": "No pull requests linked in this thread yet.",
  file: "No files linked in this thread yet.",
};

/**
 * What Links lists for one thread. With `conversation` false it leaves out what the links index
 * serves, the conversation's files, web links and ticket mentions, so it reads no messages, and
 * reads only the thread's supplemental marks: its Xwing environments and link annotations, which
 * the caller matches against the indexed links.
 */
export function useThreadLinkRows(
  threadRef: ScopedThreadRef,
  conversation: boolean,
  copy: (value: string, key?: string) => void,
) {
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const shell = useThreadShell(threadRef);
  const workspace = useEnvironmentQuery(
    canRead
      ? threadWorkspaceGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const marks = useEnvironmentQuery(
    canRead
      ? threadMarksGet({
          environmentId: threadRef.environmentId,
          input: conversation
            ? { threadId: threadRef.threadId }
            : { threadId: threadRef.threadId, supplementalOnly: true },
        })
      : null,
  );
  const threadWorkMap = useEnvironmentQuery(
    canRead
      ? workMapSnapshot({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const linkStates = useLinkStates(threadRef, workspace.data?.items ?? []);
  const project = useProject(
    shell ? { environmentId: threadRef.environmentId, projectId: shell.projectId } : null,
  );
  const linkableMessages = useThreadLinkableMessages(conversation ? threadRef : null);
  const history = useThreadHistory(conversation ? threadRef : null);
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const theme = useRenderedAppearance();
  const preferences = useSideToolPreferences();
  const fileLinkRoot = shell?.worktreePath ?? project?.workspaceRoot;
  const files = conversation ? conversationFileLinks(linkableMessages, fileLinkRoot) : [];
  const openFileLink = (file: ConversationFileLink, range?: FileLinkRange) =>
    showThreadFile({ source: threadRef, path: file.panelPath, range });

  const shells = useThreadRelationshipShells(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const messagedBy = new Set(
    projection?.messages.flatMap((message) => [
      ...(message.origin &&
      "threadId" in message.origin &&
      message.origin.environmentId === threadRef.environmentId
        ? [message.origin.threadId]
        : []),
      ...(message.notification?.source.kind === "thread_reply" &&
      (message.notification.source.environmentId === undefined ||
        message.notification.source.environmentId === threadRef.environmentId)
        ? [message.notification.source.threadId]
        : []),
    ]),
  );
  const talkedWith = talkedWithThreads({
    threadId: threadRef.threadId,
    self: shell,
    shells,
    messagedBy,
    transfers: projection?.contextTransfers ?? [],
  });
  const related = withDelegates(
    talkedWith.map(({ entry, relation }) => ({
      id: entry.id,
      title: entry.title,
      branch: entry.branch ?? null,
      relation,
      role: relation === "Delegated to" ? (entry.delegateRole ?? null) : null,
    })),
    projection?.subagents ?? [],
  );
  const tickets = threadTickets(workspace.data?.items ?? [], conversation ? linkableMessages : []);
  const pullRequests = shell?.pullRequests ?? [];
  const directPrKeys = new Set(
    pullRequests.flatMap((pr) => [
      pr.url,
      `${pr.host.toLowerCase()}/${pr.repository.toLowerCase()}#${pr.number}`,
    ]),
  );
  const touchedEnvironmentPullRequests = (() => {
    const seen = new Set<string>(directPrKeys);
    const items: Array<{
      readonly url: string;
      readonly name: string;
      readonly title?: string;
      readonly state?: string;
      readonly environmentLabel: string;
    }> = [];
    for (const piece of threadWorkMap.data?.pieces ?? []) {
      const envLabel = [
        piece.xwingNumber !== undefined ? `#${piece.xwingNumber}` : null,
        piece.repositoryName,
      ]
        .filter(Boolean)
        .join(" · ");
      for (const pr of piece.pullRequests) {
        if (!/^https?:\/\//iu.test(pr.url)) continue;
        const canonical =
          pr.host && pr.repository && pr.number !== undefined
            ? `${pr.host.toLowerCase()}/${pr.repository.toLowerCase()}#${pr.number}`
            : pr.url;
        if (seen.has(pr.url) || seen.has(canonical)) continue;
        seen.add(pr.url);
        seen.add(canonical);
        const name =
          pr.repository && pr.number !== undefined
            ? `${pr.repository}#${pr.number}`
            : pr.url.replace(/^https?:\/\/[^/]+\//u, "");
        items.push({
          url: pr.url,
          name,
          ...(pr.title ? { title: pr.title } : {}),
          ...(pr.state ? { state: pr.state } : {}),
          environmentLabel: envLabel,
        });
      }
    }
    return items;
  })();
  // A pull request the thread lists keeps one row, which its annotation names for search.
  const listedPullRequests = new Set([
    ...directPrKeys,
    ...touchedEnvironmentPullRequests.flatMap(({ url }) => pullRequestKey(url) ?? []),
  ]);
  const pullRequestAnnotations = new Map<string, ThreadMark>();
  const markedLinks: ThreadMark[] = [];
  for (const mark of marks.data ?? []) {
    const key = pullRequestKey(mark.url);
    if (key !== null && listedPullRequests.has(key)) pullRequestAnnotations.set(key, mark);
    else markedLinks.push(mark);
  }
  const annotationSearch = (url: string) => {
    const key = pullRequestKey(url);
    const mark = key === null ? undefined : pullRequestAnnotations.get(key);
    return mark ? [mark.name, mark.description] : [];
  };
  const seenPullRequests = new Set(directPrKeys);
  for (const { url } of [...markedLinks, ...touchedEnvironmentPullRequests]) {
    const key = pullRequestKey(url);
    if (key !== null) seenPullRequests.add(key);
  }
  for (const mark of collectWorkspaceMarks(
    (conversation ? linkableMessages : []).map((message) => ({
      text: message.text,
      createdAt: message.startedAt ? DateTime.formatIso(message.startedAt) : "",
    })),
  )) {
    const key = pullRequestKey(mark.url);
    if (key === null || seenPullRequests.has(key)) continue;
    seenPullRequests.add(key);
    markedLinks.push(mark);
  }
  const linkRows: LinkRow[] = [
    ...tickets.map(({ key: ticket, mentionedAt }): LinkRow => {
      const known = linkStates.titledStateOf(ticket);
      const state = linkStates.liveStateOf(ticket);
      const url = known?.url;
      return {
        key: `ticket:${ticket}`,
        kind: "ticket",
        service: "Ticket",
        label: ticket,
        link: url ? (
          <ExternalToolLink href={url}>{ticket}</ExternalToolLink>
        ) : (
          <span className="block font-mono">
            <MiddleTruncate value={ticket} />
          </span>
        ),
        title: known?.title,
        about: known?.title,
        standing: state?.label,
        href: url,
        added: mentionedAt,
        state: (
          <Badge
            size="sm"
            variant={
              state?.state === "closed" ? "success" : state?.state === "open" ? "info" : "outline"
            }
          >
            {state?.label ?? (linkStates.checking(ticket) ? "Checking…" : "Unavailable")}
          </Badge>
        ),
        search: [known?.title, state?.label, known?.url],
        copyText: [ticket, state?.label, known?.url].filter(Boolean).join(" "),
        copyValue: ticket,
        copyLabel: "Copy ticket ID",
        menu: (
          <>
            <MenuItem onClick={() => copy(ticket, `ticket:${ticket}`)}>Copy ticket ID</MenuItem>
            {url ? <MenuItem onClick={() => copy(url)}>Copy link</MenuItem> : null}
            {known?.title ? (
              <MenuItem onClick={() => copy(`${ticket} ${known.title}`)}>
                Copy ID and title
              </MenuItem>
            ) : null}
            {url ? (
              <MenuItem render={<a href={url} target="_blank" rel="noreferrer" />}>
                Open ticket
              </MenuItem>
            ) : null}
          </>
        ),
      };
    }),
    ...pullRequests.map((pr): LinkRow => {
      const name = `${pr.repository}#${pr.number}`;
      const snapshot = pr.snapshot;
      const state = snapshot?.isDraft && snapshot.state === "open" ? "draft" : snapshot?.state;
      return {
        key: pr.url,
        kind: "pull-request",
        service: "Pull request",
        label: name,
        link: (
          <PullRequestToolLink href={pr.url} threadRef={threadRef}>
            {name}
          </PullRequestToolLink>
        ),
        title: snapshot?.title,
        name: snapshot ? `${snapshot.title} #${pr.number}` : undefined,
        standing: state,
        added: pr.linkedAt,
        state: <PullRequestLinkState state={state} />,
        search: [pr.url, snapshot?.title, state, ...annotationSearch(pr.url)],
        copyText: [pr.url, snapshot?.title].filter(Boolean).join(" "),
        copyValue: pr.url,
        menu: (
          <>
            <MenuItem onClick={() => copy(pr.url)}>Copy link</MenuItem>
            <MenuItem onClick={() => copy(name)}>Copy {name}</MenuItem>
            {snapshot ? (
              <MenuItem onClick={() => copy(snapshot.headBranch)}>Copy branch</MenuItem>
            ) : null}
            <WorkspaceLinkMenuItem href={pr.url} threadRef={threadRef}>
              Open pull request
            </WorkspaceLinkMenuItem>
          </>
        ),
      };
    }),
    ...touchedEnvironmentPullRequests.map((pr): LinkRow => ({
      key: pr.url,
      kind: "pull-request",
      service: "Pull request",
      label: pr.name,
      link: (
        <PullRequestToolLink href={pr.url} threadRef={threadRef}>
          {pr.name}
        </PullRequestToolLink>
      ),
      title: pr.title,
      about: [pr.title, pr.environmentLabel].filter(Boolean).join(" · "),
      standing: pr.state,
      state: (
        <>
          <PullRequestLinkState state={pr.state} />
          {pr.environmentLabel ? (
            <div className="mt-0.5">
              <Badge size="sm" variant="outline">
                {pr.environmentLabel}
              </Badge>
            </div>
          ) : null}
        </>
      ),
      search: [pr.url, pr.title, pr.state, pr.environmentLabel, ...annotationSearch(pr.url)],
      copyText: [pr.url, pr.title].filter(Boolean).join(" "),
      copyValue: pr.url,
      menu: (
        <>
          <MenuItem onClick={() => copy(pr.url)}>Copy link</MenuItem>
          <WorkspaceLinkMenuItem href={pr.url} threadRef={threadRef}>
            Open pull request
          </WorkspaceLinkMenuItem>
        </>
      ),
    })),
    ...markedLinks.map((mark): LinkRow => {
      const url = URL.parse(mark.url);
      const pr = sourceControlClients.parseChangeRequestUrl(mark.url)?.link;
      const inWorkspace = linkOpensInWorkspace(mark.url);
      const fallbackTitle =
        pr && url
          ? `${pr.repository} #${pr.number}`
          : url?.hostname
            ? [url.hostname, url.pathname.split("/").filter(Boolean).at(-1)]
                .filter(Boolean)
                .join(" / ")
            : undefined;
      const environmentId = mark.link?.xwingEnvironmentId;
      const label = mark.name ?? mark.url.replace(/^xwing-environment:/, "Xwing ");
      const openEnvironment = environmentId
        ? () =>
            useThreadContextSidebarStore.getState().show("work-map", {
              thread: threadRef,
              environmentId,
              section: "work-map:map",
            })
        : null;
      const time = formatSideToolTime(mark.timestamp, preferences.utc);
      const copyText = [
        time && preferences.utc ? `${time} UTC` : time,
        mark.service,
        mark.url,
        mark.description,
      ]
        .filter(Boolean)
        .join(" ");
      return {
        key: `mark:${mark.url}`,
        kind: pr ? "pull-request" : "mark",
        service: mark.service,
        label,
        link: mark.contextSource ? (
          <ThreadOpenLink
            thread={scopeThreadRef(threadRef.environmentId, mark.contextSource.threadId)}
            className={linkClass}
            aria-label={label}
          >
            <MiddleTruncate value={label} />
          </ThreadOpenLink>
        ) : openEnvironment ? (
          <button
            type="button"
            className={`${linkClass} text-left`}
            onClick={openEnvironment}
            aria-label={label}
          >
            <MiddleTruncate value={label} />
          </button>
        ) : inWorkspace ? (
          <PullRequestToolLink href={mark.url} threadRef={threadRef}>
            {label}
          </PullRequestToolLink>
        ) : (
          <ExternalToolLink href={mark.url}>{label}</ExternalToolLink>
        ),
        title: mark.description || fallbackTitle,
        name: mark.name,
        about: mark.description || undefined,
        opens: mark.contextSource
          ? scopeThreadRef(threadRef.environmentId, mark.contextSource.threadId)
          : (openEnvironment ?? undefined),
        added: mark.timestamp || undefined,
        state: (
          <Badge size="sm" variant="outline">
            {mark.service}
          </Badge>
        ),
        search: [mark.url, mark.description, fallbackTitle, time],
        copyText,
        copyValue: mark.url,
        menu: (
          <>
            <MenuItem onClick={() => copy(mark.url)}>Copy link</MenuItem>
            <MenuItem onClick={() => copy(copyText)}>Copy with details</MenuItem>
            {mark.description ? (
              <MenuItem onClick={() => copy(mark.description)}>Copy description</MenuItem>
            ) : null}
            {openEnvironment ? (
              <MenuItem onClick={openEnvironment}>Open in Work</MenuItem>
            ) : mark.contextSource ? null : inWorkspace ? (
              <WorkspaceLinkMenuItem href={mark.url} threadRef={threadRef}>
                Open link
              </WorkspaceLinkMenuItem>
            ) : (
              <MenuItem render={<a href={mark.url} target="_blank" rel="noreferrer" />}>
                Open link
              </MenuItem>
            )}
          </>
        ),
      };
    }),
    ...files.map((file): LinkRow => ({
      key: `file:${file.key}`,
      kind: "file",
      service: "File",
      label: file.basename,
      link: (
        <div className="flex min-w-0 items-center gap-1.5">
          <PierreEntryIcon
            pathValue={file.basename}
            kind="file"
            theme={theme}
            className="mt-0.5 size-3.5 shrink-0"
          />
          <button
            type="button"
            className={`${linkClass} text-left`}
            onClick={() => openFileLink(file)}
            aria-label={file.basename}
          >
            <MiddleTruncate value={file.basename} title={file.filePath} />
          </button>
        </div>
      ),
      title: (
        <>
          <MiddleTruncate value={file.panelPath} />
          {file.ranges.length ? (
            <div className="mt-0.5 flex flex-wrap gap-1">
              {file.ranges.map((range) => {
                const label = formatFileLinkRange(range);
                return (
                  <Button
                    key={label}
                    variant="outline"
                    size="micro"
                    aria-label={`Open ${file.basename} at line ${label}`}
                    onClick={() => openFileLink(file, range)}
                  >
                    {label}
                  </Button>
                );
              })}
            </div>
          ) : null}
        </>
      ),
      added: file.addedAt,
      state: (
        <Badge size="sm" variant="outline">
          File
        </Badge>
      ),
      search: [file.displayPath, ...file.ranges.map(formatFileLinkRange)],
      copyText: fileLinkCopyText(file),
      copyLabel: "Copy path",
      menu: (
        <>
          <MenuItem onClick={() => copy(file.filePath)}>Copy absolute path</MenuItem>
          {file.ranges.length ? (
            <MenuItem onClick={() => copy(fileLinkCopyText(file))}>Copy path and lines</MenuItem>
          ) : null}
          <MenuItem onClick={() => openFileLink(file)}>Open file</MenuItem>
          <FileRemoteMenuSection
            environmentId={threadRef.environmentId}
            cwd={fileLinkRoot}
            path={file.panelPath}
            ranges={file.ranges}
            formatRange={formatFileLinkRange}
            threadRef={threadRef}
          />
        </>
      ),
    })),
    ...related.map((entry): LinkRow => {
      const ref = scopeThreadRef(threadRef.environmentId, ThreadId.make(entry.id));
      const target = threadChipCopyTarget(ref, entry.title, configuredHostedAppUrl());
      return {
        key: `thread:${entry.id}`,
        kind: "thread",
        service: "Thread",
        label: entry.title,
        relation: entry.relation,
        about: entry.role ?? undefined,
        link: (
          <ThreadOpenLink
            thread={ref}
            // Delegated here, so it opens as this thread's task even beside another thread.
            hint={{ subagent: entry.relation === "Delegated to", title: entry.title }}
            className={linkClass}
            aria-label={entry.title}
          >
            <MiddleTruncate value={entry.title} />
          </ThreadOpenLink>
        ),
        title: entry.role ? <DelegateRoleChip role={entry.role} /> : undefined,
        state: (
          <Badge size="sm" variant="outline" title={entry.relation}>
            {entry.relation === "Delegated this thread" ? "Delegated" : entry.relation}
          </Badge>
        ),
        search: [entry.id, entry.relation, entry.role, entry.branch],
        copyText: target.value,
        copyLabel: "Copy thread link",
        onCopy: () => void copyThreadReference(target),
        menu: (
          <>
            <MenuItem onClick={() => void copyThreadReference(target)}>Copy thread link</MenuItem>
            <MenuItem onClick={() => copy(entry.id)}>Copy thread ID</MenuItem>
            {entry.branch ? (
              <MenuItem onClick={() => copy(entry.branch!)}>Copy branch</MenuItem>
            ) : null}
          </>
        ),
      };
    }),
  ];
  return {
    canRead,
    rows: linkRows,
    annotations: marks.data ?? [],
    workspace,
    marks,
    threadWorkMap,
    history,
    loadEarlierHistory,
  };
}

/** A GitHub pull request URL as `host/owner/repo#number`, so spellings of one pull request match. */
export function pullRequestKey(url: string): string | null {
  const link = githubPullRequest(url);
  return link ? `${link.host.toLowerCase()}/${link.repository.toLowerCase()}#${link.number}` : null;
}

/** Which Links filter a side panel reveal asks for, once, as it arrives. */
export function useLinksReveal(followsPanelReveal: boolean, onReveal: (threads: boolean) => void) {
  const requestedSection = useToolSidebarStore((state) =>
    followsPanelReveal ? state.revealSection : null,
  );
  const [seenReveal, setSeenReveal] = useState<typeof requestedSection>(null);
  if (requestedSection !== seenReveal) {
    setSeenReveal(requestedSection);
    if (requestedSection === "links:threads" || requestedSection === "links:links")
      onReveal(requestedSection === "links:threads");
  }
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Acknowledge the sidebar store's reveal once this thread's selection has committed.
  useLayoutEffect(() => {
    if (requestedSection === "links:threads" || requestedSection === "links:links")
      useToolSidebarStore.getState().consumeRevealSection(requestedSection);
  }, [requestedSection]);
}

/**
 * Links, files, and related threads for the current tool target, read from the loaded
 * conversation, for servers without a links index.
 */
export function ThreadLinks({
  threadRef,
  followsPanelReveal,
}: {
  threadRef: ScopedThreadRef;
  followsPanelReveal: boolean;
}) {
  const preferences = useSideToolPreferences();
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<LinksTab>("all");
  const [service, setService] = useState("all");
  useLinksReveal(followsPanelReveal, (threads) => {
    setTab("all");
    setService(threads ? "Thread" : "all");
  });
  const { copy, isCopied } = useSideToolCopy();
  const {
    canRead,
    rows: linkRows,
    workspace,
    marks,
    threadWorkMap,
    history,
    loadEarlierHistory,
  } = useThreadLinkRows(threadRef, true, copy);
  const services = [
    "Thread",
    ...new Set(linkRows.map((row) => row.service).filter((value) => value !== "Thread")),
  ].toSorted();
  const shown = selectLinks(linkRows, {
    tab,
    service,
    search,
    sort: preferences.sort,
  });
  const filtered = search.trim() !== "" || service !== "all" || tab !== "all";
  const copyLabel = filtered ? "Copy shown links" : "Copy all links";
  const showsFileHistory =
    (tab === "all" || tab === "file") &&
    (service === "all" || service === "File") &&
    (history.hasMoreHistory || history.error !== null);
  const loading =
    (tab === "ticket" && workspace.isPending) ||
    (tab === "all" && service === "all" && (marks.isPending || workspace.isPending));

  const rowsInService =
    service === "all" ? linkRows : linkRows.filter((row) => row.service === service);
  const selectTab = (value: string) => {
    const next = linkTabs.find((entry) => entry.value === value);
    if (next) setTab(next.value);
  };
  const copyLinks = () => copy(shown.map((row) => row.copyText).join("\n"), "all");
  const refreshLinks = () => {
    marks.refresh();
    workspace.refresh();
    threadWorkMap.refresh();
  };

  if (!canRead) return <SideToolEmpty>This connection cannot read links.</SideToolEmpty>;
  return (
    <Tabs.Root className="@container/side-tool min-w-0" value={tab} onValueChange={selectTab}>
      <SideToolStrip
        name="Links"
        views={
          <SideToolTabs
            label="Link types"
            value={tab}
            onChange={selectTab}
            tabs={linkTabs.map((entry) => ({
              ...entry,
              count:
                entry.value === "all"
                  ? rowsInService.length
                  : rowsInService.filter((row) => row.kind === entry.value).length,
            }))}
          />
        }
        search={{ label: "Filter links", value: search, onChange: setSearch }}
        filter={
          <Menu>
            <ToolFilterMenuTrigger
              label="Link filters"
              tooltip="Service and sort"
              active={service !== "all"}
            />
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>Service</MenuGroupLabel>
                <MenuRadioGroup
                  value={service}
                  onValueChange={(value) => setService(String(value))}
                >
                  <MenuRadioItem value="all">
                    <CheckedLabel>All services</CheckedLabel>
                  </MenuRadioItem>
                  {services.map((name) => (
                    <MenuRadioItem key={name} value={name}>
                      <CheckedLabel>{name}</CheckedLabel>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>Sort links</MenuGroupLabel>
                <MenuRadioGroup
                  value={preferences.sort}
                  onValueChange={(next) => {
                    if (
                      next === "newest" ||
                      next === "oldest" ||
                      next === "service" ||
                      next === "link"
                    )
                      preferences.setSort(next);
                  }}
                >
                  <MenuRadioItem value="newest">
                    <CheckedLabel>Newest first</CheckedLabel>
                  </MenuRadioItem>
                  <MenuRadioItem value="oldest">
                    <CheckedLabel>Oldest first</CheckedLabel>
                  </MenuRadioItem>
                  <MenuRadioItem value="service">
                    <CheckedLabel>By service</CheckedLabel>
                  </MenuRadioItem>
                  <MenuRadioItem value="link">
                    <CheckedLabel>By link</CheckedLabel>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
            </MenuPopup>
          </Menu>
        }
        actions={
          <>
            <SideToolUtcToggle utc={preferences.utc} onChange={preferences.setUtc} />
            <SideToolCopyButton
              label={copyLabel}
              copied={isCopied("all")}
              disabled={!shown.length}
              onCopy={copyLinks}
            />
            <ToolHeaderButton label="Refresh links" onClick={refreshLinks}>
              <RefreshCwIcon />
            </ToolHeaderButton>
          </>
        }
        overflowActions={
          <>
            <MenuCheckboxItem checked={preferences.utc} onCheckedChange={preferences.setUtc}>
              Show times in UTC
            </MenuCheckboxItem>
            <MenuItem disabled={!shown.length} onClick={copyLinks}>
              {isCopied("all") ? "Copied" : copyLabel}
            </MenuItem>
            <MenuItem onClick={refreshLinks}>Refresh links</MenuItem>
          </>
        }
      />
      <Tabs.Panel value={tab}>
        {shown.length ? (
          <LinkRowsTable label="Thread links" utc={preferences.utc}>
            {shown.map((row) => (
              <LinkTableRow
                key={row.key}
                row={row}
                utc={preferences.utc}
                copied={isCopied(row.key)}
                copy={copy}
              />
            ))}
          </LinkRowsTable>
        ) : (
          <SideToolEmpty icon={<LinkIcon />}>
            {loading
              ? "Loading links…"
              : service === "Thread" && !search.trim()
                ? "Threads this one delegates to, forks or messages appear here."
                : service !== "all" || search.trim()
                  ? "No links match."
                  : emptyLinkTab[tab]}
          </SideToolEmpty>
        )}
        {showsFileHistory ? (
          <div className="flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground">
            <span>Files from loaded messages</span>
            {history.hasMoreHistory ? (
              <Button
                variant="ghost-muted"
                size="micro"
                disabled={history.loading}
                onClick={() =>
                  void loadEarlierHistory({
                    environmentId: threadRef.environmentId,
                    input: { threadId: threadRef.threadId },
                  })
                }
              >
                {history.loading ? "Loading…" : "Load earlier"}
              </Button>
            ) : null}
            {history.error !== null ? <p role="status">{history.error}</p> : null}
          </div>
        ) : null}
        {marks.error ? (
          <p role="alert" className="px-2 py-1 text-xs">
            Could not load links.
          </p>
        ) : null}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

/** The Links table: each row's link, title, state, when it was added, and its actions. */
export function LinkRowsTable({
  label,
  utc,
  children,
}: {
  label: string;
  utc: boolean;
  children: ReactNode;
}) {
  return (
    <SideToolTable
      label={label}
      className="[&_[data-column=link]]:w-px [&_[data-column=state]]:w-px [&_[data-column=added]]:w-px [&_[data-column=actions]]:w-px @max-[500px]/side-tool:[&_[data-column=added]]:hidden @min-[500px]/side-tool:[&_[data-column=actions]]:w-20 @max-[340px]/side-tool:[&_td]:px-1 @max-[340px]/side-tool:[&_th]:px-1"
      headings={{
        link: "Link",
        title: "Title",
        state: "State",
        added: utc ? "Added (UTC)" : "Added",
        actions: <span className="sr-only">Actions</span>,
      }}
    >
      {children}
    </SideToolTable>
  );
}

/** One row of the Links table, with its detail beneath it while open. */
export function LinkTableRow({
  row,
  utc,
  copied,
  copy,
}: {
  row: LinkRow;
  utc: boolean;
  copied: boolean;
  copy: (value: string, key?: string) => void;
}) {
  const titleClassName =
    "truncate [contain:inline-size] @max-[340px]/side-tool:whitespace-normal @max-[340px]/side-tool:wrap-anywhere";
  return (
    <>
      <tr>
        {row.title === undefined ? (
          // A link without a title of its own takes that room too.
          <td data-column="untitled-link" colSpan={2}>
            <div className="[contain:inline-size]">{row.link}</div>
          </td>
        ) : (
          <>
            <td data-column="link">
              <div className="w-max max-w-[clamp(4.5rem,22cqw,8rem)] @min-[500px]/side-tool:max-w-[clamp(6rem,20cqw,15rem)]">
                {row.link}
              </div>
            </td>
            <td data-column="title" className="@min-[500px]/side-tool:text-muted-foreground">
              {typeof row.title === "string" ? (
                <Tooltip>
                  <TooltipTrigger render={<div className={titleClassName} />}>
                    {row.title}
                  </TooltipTrigger>
                  <TooltipPopup>{row.title}</TooltipPopup>
                </Tooltip>
              ) : (
                <div className={titleClassName}>{row.title}</div>
              )}
            </td>
          </>
        )}
        <td data-column="state">
          <div className="max-w-24 truncate">
            {row.state ?? <span className="hidden @min-[500px]/side-tool:inline">–</span>}
          </div>
        </td>
        <td data-column="added" className="text-muted-foreground">
          <div className="max-w-24 truncate">
            {row.added ? <SideToolTime value={row.added} utc={utc} /> : "–"}
          </div>
        </td>
        <td data-column="actions" className="@max-[500px]/side-tool:[&>div]:justify-end">
          <RowActions
            visible
            label={row.label}
            copyLabel={row.copyLabel ?? "Copy link"}
            copied={copied}
            onCopy={() =>
              row.onCopy ? row.onCopy() : copy(row.copyValue ?? row.copyText, row.key)
            }
          >
            {row.menu}
          </RowActions>
        </td>
      </tr>
      {row.detail ? (
        <tr className="hover:bg-transparent">
          <td colSpan={5} className="bg-muted/20">
            {row.detail}
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function ExternalToolLink({
  href,
  children,
  monospace = true,
}: {
  href: string;
  children: string;
  monospace?: boolean;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(linkClass, !monospace && "font-sans")}
      aria-label={children}
    >
      <MiddleTruncate value={children} />
    </a>
  );
}

/** A pull request link that opens in the workspace the way other links do; modified clicks stay native. */
export function PullRequestToolLink({
  href,
  threadRef,
  children,
  monospace = true,
}: {
  href: string;
  threadRef: ScopedThreadRef;
  children: string;
  monospace?: boolean;
}) {
  const openPrLink = useOpenPrLink(threadRef);
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(linkClass, !monospace && "font-sans")}
      aria-label={children}
      onClick={(event) => openPrLink(event, href)}
    >
      <MiddleTruncate value={children} />
    </a>
  );
}

/**
 * A row menu item that opens its link where the row's link opens it, keeping modified clicks
 * native.
 */
export function WorkspaceLinkMenuItem({
  href,
  threadRef,
  children,
}: {
  href: string;
  threadRef: ScopedThreadRef;
  children: string;
}) {
  const openPrLink = useOpenPrLink(threadRef);
  return (
    <MenuItem
      render={<a href={href} target="_blank" rel="noreferrer" />}
      onClick={(event) => openPrLink(event, href)}
    >
      {children}
    </MenuItem>
  );
}

/** Whether a link has a place in the workspace: a change request on a supported host, or a commit. */
export function linkOpensInWorkspace(url: string): boolean {
  return (
    sourceControlClients.parseChangeRequestUrl(url) !== null ||
    sourceControlClients.parseCommitUrl(url) !== null
  );
}

function githubPullRequest(url: string) {
  return URL.parse(url)?.hostname === "github.com"
    ? sourceControlClients.parseChangeRequestUrl(url)?.link
    : undefined;
}

function PullRequestLinkState({ state }: { state?: string | undefined }) {
  if (!state) return null;
  return (
    <Badge
      size="sm"
      variant={
        state === "merged"
          ? "success"
          : state === "open"
            ? "info"
            : state === "draft"
              ? "outline"
              : "secondary"
      }
    >
      {state}
    </Badge>
  );
}

function fileLinkCopyText(file: ConversationFileLink): string {
  return file.ranges.length
    ? file.ranges.map((range) => `${file.panelPath}:${formatFileLinkRange(range)}`).join("\n")
    : file.panelPath;
}

const artifactSorts: ReadonlyArray<{ readonly value: ArtifactSort; readonly label: string }> = [
  { value: "attention", label: "Questions first" },
  { value: "updated", label: "Recently updated" },
  { value: "oldest", label: "Oldest first" },
  { value: "title", label: "By title" },
];

/** The documents and pages agents publish for one thread, with their questions for you. */
export function ThreadArtifacts({ threadRef }: { threadRef: ScopedThreadRef }) {
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const workspace = useEnvironmentQuery(
    canRead
      ? threadWorkspaceGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const selection = useThreadContextSidebarStore((state) => state.artifactSelection);
  const open =
    selection &&
    (selection.thread === null ||
      (selection.thread.environmentId === threadRef.environmentId &&
        selection.thread.threadId === threadRef.threadId))
      ? selection.id
      : null;
  const setOpen = (id: string | null) =>
    useThreadContextSidebarStore.getState().selectArtifact(threadRef, id);
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<ArtifactShow>("all");
  const preferences = useSideToolPreferences();
  const { copy, isCopied } = useSideToolCopy();
  const nowMinute = useNowMinute();
  if (!canRead)
    return (
      <SideToolEmpty icon={<FilesIcon />}>This connection cannot read artifacts.</SideToolEmpty>
    );
  if (open !== null)
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-2.5 py-2">
        <Button variant="ghost" size="xs" className="self-start" onClick={() => setOpen(null)}>
          <ChevronLeftIcon />
          All artifacts
        </Button>
        <ArtifactsPanel
          key={open}
          inSidebar
          threadRef={threadRef}
          selectedId={open}
          workspaceMutationId={null}
          composerDraftTarget={threadRef}
        />
      </div>
    );
  const rows = (workspace.data?.artifacts ?? []).map((artifact) => {
    const latest = artifact.versions.at(-1);
    return {
      id: artifact.id,
      title: artifact.title,
      format: artifact.format,
      content: latest?.content,
      latest,
      updatedAt: latest?.createdAt,
      unanswered:
        latest?.questions.filter((question) => !latest.answers[question.id]?.submittedAt).length ??
        0,
    };
  });
  const shown = selectArtifacts(rows, { search, show, sort: preferences.artifactSort });
  const filtered = show !== "all" || search.trim() !== "";
  const clearFilters = () => {
    setSearch("");
    setShow("all");
  };
  return (
    <div className="@container/side-tool min-w-0">
      <SideToolStrip
        name="Artifacts"
        summary={
          workspace.data ? (
            <span className="text-muted-foreground tabular-nums">
              {filtered
                ? `${shown.length} of ${rows.length}`
                : `${rows.length} ${rows.length === 1 ? "artifact" : "artifacts"}`}
            </span>
          ) : null
        }
        search={{ label: "Search artifacts", value: search, onChange: setSearch }}
        filter={
          <Menu>
            <ToolFilterMenuTrigger
              label="Artifact filters"
              tooltip="Questions and sort"
              active={show !== "all"}
            />
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>Show</MenuGroupLabel>
                <MenuRadioGroup
                  value={show}
                  onValueChange={(value) => setShow(value === "unanswered" ? value : "all")}
                >
                  <MenuRadioItem value="all">
                    <CheckedLabel>All artifacts</CheckedLabel>
                  </MenuRadioItem>
                  <MenuRadioItem value="unanswered">
                    <CheckedLabel>With questions to answer</CheckedLabel>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>Sort artifacts</MenuGroupLabel>
                <MenuRadioGroup
                  value={preferences.artifactSort}
                  onValueChange={(next) => {
                    const sort = artifactSorts.find((entry) => entry.value === next);
                    if (sort) preferences.setArtifactSort(sort.value);
                  }}
                >
                  {artifactSorts.map((entry) => (
                    <MenuRadioItem key={entry.value} value={entry.value}>
                      <CheckedLabel>{entry.label}</CheckedLabel>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
            </MenuPopup>
          </Menu>
        }
        actions={
          <ToolHeaderButton label="Refresh artifacts" onClick={() => workspace.refresh()}>
            <RefreshCwIcon />
          </ToolHeaderButton>
        }
        overflowActions={<MenuItem onClick={() => workspace.refresh()}>Refresh artifacts</MenuItem>}
      />
      {!workspace.data ? (
        workspace.error ? (
          <p role="alert" className="px-3 py-2 text-xs">
            Could not load artifacts: {workspace.error}
          </p>
        ) : (
          <SideToolEmpty icon={<FilesIcon />}>Loading artifacts…</SideToolEmpty>
        )
      ) : shown.length ? (
        <ul aria-label="Thread artifacts" className="space-y-px px-1 py-1 text-xs">
          {shown.map(({ id, title, format, latest, unanswered }) => (
            <li key={id} className={rowClass}>
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => setOpen(id)}
              >
                <span className="block break-words font-medium leading-5">{title}</span>
                <span className="flex flex-wrap items-center gap-x-1.5 text-3xs text-muted-foreground">
                  <span>
                    v{latest?.version ?? 1} · {format === "html" ? "HTML" : "Markdown"}
                    {latest ? (
                      <>
                        {" · "}
                        <Tooltip>
                          <TooltipTrigger render={<time dateTime={latest.createdAt} />}>
                            {formatElapsedDurationLabel(latest.createdAt, minuteTickMs(nowMinute))}
                          </TooltipTrigger>
                          <TooltipPopup>
                            {formatSideToolTime(latest.createdAt, preferences.utc)}
                            {preferences.utc ? " UTC" : ""}
                          </TooltipPopup>
                        </Tooltip>
                      </>
                    ) : null}
                  </span>
                  {unanswered ? (
                    <Badge size="sm" variant="warning">
                      {unanswered} unanswered
                    </Badge>
                  ) : null}
                </span>
              </button>
              <RowActions
                label={title}
                copyLabel="Copy content"
                copied={isCopied(`content:${id}`)}
                onCopy={() => latest && copy(latest.content, `content:${id}`)}
              >
                <MenuItem onClick={() => setOpen(id)}>Open</MenuItem>
                <MenuSeparator />
                <MenuItem
                  disabled={!latest}
                  onClick={() => latest && copy(latest.content, `content:${id}`)}
                >
                  Copy content
                </MenuItem>
                <MenuItem onClick={() => copy(title, `title:${id}`)}>Copy title</MenuItem>
                <MenuItem onClick={() => copy(id, `id:${id}`)}>Copy ID</MenuItem>
              </RowActions>
            </li>
          ))}
        </ul>
      ) : rows.length ? (
        <Empty size="compact">
          <EmptyMedia variant="icon">
            <SearchIcon />
          </EmptyMedia>
          <EmptyDescription>
            {search.trim()
              ? `No artifacts match “${search.trim()}”.`
              : "No artifacts have questions waiting for you."}
          </EmptyDescription>
          <Button size="xs" variant="outline" onClick={clearFilters}>
            Show all artifacts
          </Button>
        </Empty>
      ) : (
        <SideToolEmpty icon={<FilesIcon />}>
          Documents and pages agents publish for this thread appear here, with any questions they
          ask you.
        </SideToolEmpty>
      )}
    </div>
  );
}

export function ThreadSummary({ threadRef }: { threadRef: ScopedThreadRef }) {
  const shell = useThreadShell(threadRef);
  // Archived threads leave the shell list, so only then read the thread itself.
  const detail = useEnvironmentThread(
    shell ? null : threadRef.environmentId,
    shell ? null : threadRef.threadId,
  );
  const thread = shell ?? Option.getOrNull(detail.data)?.thread ?? null;
  return (
    <div className="space-y-2 break-words">
      <p>{thread?.title ?? "Thread unavailable"}</p>
      <p className="text-muted-foreground">{thread?.worktreePath}</p>
      <p>{thread?.branch}</p>
      <ThreadOpenLink thread={threadRef} className="text-primary hover:underline">
        Open conversation details
      </ThreadOpenLink>
    </div>
  );
}

export function ThreadEnvironments({ threadRef }: { threadRef: ScopedThreadRef }) {
  const selection = useThreadContextSidebarStore((state) => state.environmentSelection);
  const selectedId =
    selection?.thread.environmentId === threadRef.environmentId &&
    selection.thread.threadId === threadRef.threadId
      ? selection.id
      : undefined;
  const supported = useXwingEnvironmentsSupport(threadRef.environmentId);
  const usage = useThreadEnvironmentUsage(threadRef, true);
  const shell = useThreadShell(threadRef);
  const [browseXwing, setBrowseXwing] = useState(false);
  // This connection cannot read what is attached, so it claims nothing about it.
  if (!usage.canRead) return null;
  const attached =
    shell?.developmentEnvironment != null ||
    usage.environments.length > 0 ||
    usage.missing.length > 0;
  if (supported && (attached || browseXwing || selectedId !== undefined)) {
    return (
      <XwingEnvironmentsPanel
        threadRef={threadRef}
        selectedId={selectedId}
        visible
        onSelect={(id) => useThreadContextSidebarStore.getState().selectEnvironment(threadRef, id)}
      />
    );
  }
  return supported && !usage.usage.isPending ? (
    <section className="space-y-2 text-xs">
      <SectionHeading>Xwing</SectionHeading>
      <p className="text-muted-foreground">No Xwing environment is attached to this thread.</p>
      <Button variant="outline" size="sm" onClick={() => setBrowseXwing(true)}>
        Browse Xwing
      </Button>
    </section>
  ) : null;
}

/** The thread's folder and branch, for a view that cannot show its workspace controls. */
export function ThreadWorkspaceSummary({ threadRef }: { threadRef: ScopedThreadRef }) {
  const shell = useThreadShell(threadRef);
  const project = useProject(
    shell ? { environmentId: threadRef.environmentId, projectId: shell.projectId } : null,
  );
  const path = shell?.worktreePath ?? project?.workspaceRoot ?? null;
  return (
    <section className="space-y-2">
      <SectionHeading>Workspace</SectionHeading>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
        <dt className="text-muted-foreground">{shell?.worktreePath ? "Worktree" : "Folder"}</dt>
        <dd className="min-w-0 break-all font-mono text-3xs leading-4">{path ?? "Unavailable"}</dd>
        <dt className="text-muted-foreground">Branch</dt>
        <dd className="min-w-0 break-all font-mono text-3xs leading-4">
          {shell?.branch ?? "None"}
        </dd>
      </dl>
    </section>
  );
}

export function ThreadInspect({
  threadRef,
  draftId,
}: {
  threadRef: ScopedThreadRef;
  /** Set on a draft route, where the composer keys its state by draft. */
  draftId?: DraftId;
}) {
  const shell = useThreadShell(threadRef);
  const [section, setSection] = useState<ThreadInspectSection>("loads");
  const draftSession = useComposerDraftStore((store) =>
    shell !== null
      ? null
      : draftId
        ? store.getDraftSession(draftId)
        : store.getDraftSessionByRef(threadRef),
  );
  const draftModel = useComposerDraftModelState(draftId ?? threadRef);
  const provider = draftModel.activeProvider;
  const model = provider ? draftModel.modelSelectionByProvider[provider]?.model : undefined;
  return (
    <ThreadInspectPanel
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
      section={section}
      onSectionChange={setSection}
      visible
      startedThread={shell !== null}
      draft={
        draftSession === null
          ? undefined
          : {
              draft: {
                projectId: draftSession.projectId,
                worktreePath: draftSession.worktreePath,
                interactionMode: draftSession.interactionMode,
              },
              ...(provider ? { providerInstanceId: provider } : {}),
              ...(model ? { model } : {}),
            }
      }
    />
  );
}
