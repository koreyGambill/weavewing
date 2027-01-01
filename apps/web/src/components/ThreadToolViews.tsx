import {
  AuthOrchestrationReadScope,
  ThreadId,
  type ScopedThreadRef,
  type ThreadMark,
} from "@weave/contracts";
import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  changeRequestIdentity,
  sourceControlClients,
} from "@weave/client-runtime/source-control-clients";
import * as Option from "effect/Option";
import { use, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ThreadDetailsConversations,
  useThreadDetailsDestinations,
} from "./chat/ThreadDetailsDestination";
import type { DetailsHostKind, DetailsPart } from "./ToolSidebar.logic";
import { configuredHostedAppUrl } from "../hostedPairing";
import type { OwnThing } from "./library/libraryItems.logic";
import { useEnvironmentThread } from "../state/threads";
import { workMapSnapshot } from "../state/workMap";
import { copyThreadReference } from "../lib/copyThreadReference";
import { useOpenPrLink } from "../lib/openPullRequestLink";
import { threadTickets } from "../threadTickets";
import { formatSideToolTime, useSideToolPreferences } from "./SideToolFrame";
import { useShareThreadWorkspace } from "./ThreadToolsAttention";
import {
  useProject,
  useQuietThreadProjection,
  useThreadRelationshipShells,
  useThreadShell,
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
import { useRegisterDetails } from "./threadToolsHost";
import { Button } from "./ui/button";
import { MenuItem } from "./ui/menu";
import { useThreadEnvironmentUsage } from "./xwing/ThreadEnvironments";
import { XwingEnvironmentsPanel } from "./xwing/XwingEnvironmentsPanel";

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

/** Something a thread itself lists in its Library. */
export type LinkRow = OwnThing & {
  readonly copyText: string;
  readonly menu: ReactNode;
  /** How a related thread is related. */
  readonly relation?: string | undefined;
  /** What the agent or the tracker calls it, where that says more than its label. */
  readonly name?: string | undefined;
  /** More about it in a few words. */
  readonly about?: string | undefined;
  /** How it stands, such as "merged". */
  readonly standing?: string | undefined;
  /** Where it opens: an address, a thread, or a place in the app. */
  readonly href?: string | undefined;
  readonly opens?: ScopedThreadRef | (() => void) | undefined;
};

/**
 * What a thread itself lists beside what its messages name: its tickets, pull requests, Xwing
 * environments, related threads, and the names agents gave its links.
 */
export function useThreadLinkRows(
  threadRef: ScopedThreadRef,
  copy: (value: string, key?: string) => void,
) {
  useShareThreadWorkspace(threadRef);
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
          input: { threadId: threadRef.threadId, supplementalOnly: true },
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
  const preferences = useSideToolPreferences();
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
  const tickets = threadTickets(workspace.data?.items ?? [], []);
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
  const linkRows: LinkRow[] = [
    ...tickets.map(({ key: ticket, mentionedAt }): LinkRow => {
      const known = linkStates.titledStateOf(ticket);
      const state = linkStates.liveStateOf(ticket);
      const url = known?.url;
      return {
        key: `ticket:${ticket}`,
        kind: "ticket",
        label: ticket,
        about: known?.title,
        standing: state?.label,
        href: url,
        added: mentionedAt,
        search: [known?.title, state?.label, known?.url],
        copyText: [ticket, state?.label, known?.url].filter(Boolean).join(" "),
        copyValue: ticket,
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
        label: name,
        name: snapshot ? `${snapshot.title} #${pr.number}` : undefined,
        standing: state,
        added: pr.linkedAt,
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
      label: pr.name,
      about: [pr.title, pr.environmentLabel].filter(Boolean).join(" · "),
      standing: pr.state,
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
        label,
        name: mark.name,
        about: mark.description || undefined,
        opens: mark.contextSource
          ? scopeThreadRef(threadRef.environmentId, mark.contextSource.threadId)
          : (openEnvironment ?? undefined),
        added: mark.timestamp || undefined,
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
    ...related.map((entry): LinkRow => {
      const ref = scopeThreadRef(threadRef.environmentId, ThreadId.make(entry.id));
      const target = threadChipCopyTarget(ref, entry.title, configuredHostedAppUrl());
      return {
        key: `thread:${entry.id}`,
        kind: "thread",
        label: entry.title,
        relation: entry.relation,
        about: entry.role ?? undefined,
        search: [entry.id, entry.relation, entry.role, entry.branch],
        copyText: target.value,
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
  return { rows: linkRows, workspace, marks, threadWorkMap };
}

/** A pull or merge request's address as `host/owner/repo#number`, so spellings of one match. */
export const pullRequestKey = (url: string) => changeRequestIdentity(url)?.key ?? null;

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
