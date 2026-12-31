import { useProfiles } from "../profiles/profiles";
import { homeOf, isShownIn } from "../profiles/profiles.logic";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { findForMessageMatch } from "@weave/client-runtime/state/thread-find";
import { openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  claimThreadOpen,
  nextShownOrder,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
} from "@weave/client-runtime/state/thread-search";
import {
  foldSearchQuery,
  PALETTE_MESSAGE_LIMIT,
  pickedQuery,
  rankMessageMatches,
} from "@weave/shared/paletteSearch";
import type { EnvironmentId, Profile, ThreadId } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { RotateCwIcon } from "lucide-react";
import { createContext, use, useState } from "react";

import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../providerInstances";
import { useDelegatedUnderParent, useVisibleThreadShells } from "../state/entities";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadSearch } from "../state/queries";
import { primaryServerProvidersAtom } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import type { SidebarThreadSummary } from "../types";
import { buildThreadActionItems, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { useEnvironmentLookups, useProjectLookups } from "./CommandPaletteLookups";
import { ThreadCommandSubtitle } from "./ThreadCommandSubtitle";
import { ThreadGlyph } from "./ThreadGlyph";
import { Badge } from "./ui/badge";
import {
  ThreadRowLeadingStatus,
  ThreadRowTrailingStatus,
  ThreadSearchPullRequestNumber,
} from "./ThreadStatusIndicators";

function useProviderEntryByEnvironmentAndInstanceId() {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const providersByEnvironment = useEnvironmentProviders();
  return new Map<string, ProviderInstanceEntry>(
    environments.flatMap((environment) => {
      const serverConfig = environment.serverConfig;
      const derived = deriveProviderInstanceEntries(
        providersByEnvironment.get(environment.environmentId) ??
          (environment.environmentId === primaryEnvironmentId ? providers : []),
      );
      const entries = serverConfig
        ? applyProviderInstanceSettings(derived, serverConfig.settings, null)
        : derived;
      return entries.map(
        (entry) => [`${environment.environmentId}:${entry.instanceId}`, entry] as const,
      );
    }),
  );
}

function useConnectedThreadSearch(
  query: string,
  selectedEnvironmentIds?: ReadonlyArray<EnvironmentId>,
  limit?: number,
) {
  const { environments } = useEnvironments();
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const environmentIds: ReadonlyArray<EnvironmentId> = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId);
  // The palette matches environment names when there are several; older rows must match the same.
  const environmentLabels =
    environments.length > 1
      ? Object.fromEntries(
          environmentIds.flatMap((environmentId) => {
            const label = projectEnvironmentLocationById.get(environmentId)?.label;
            return label === undefined || label === null ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  return useThreadSearch(selectedEnvironmentIds ?? environmentIds, query, {
    ...(environmentLabels === undefined ? {} : { environmentLabels }),
    ...(limit === undefined ? {} : { limit }),
  });
}

export const CommandPaletteThreadQueryContext = createContext("");

function PalettePullRequestNumber({ thread }: { thread: SidebarThreadSummary }) {
  return (
    <ThreadSearchPullRequestNumber
      thread={thread}
      query={use(CommandPaletteThreadQueryContext)}
      settled={thread.settledOverride === "settled"}
    />
  );
}

function ThreadSettledBadge({ settled }: { settled: boolean }) {
  return (
    <Badge size="sm" variant={settled ? "secondary" : "success"}>
      {settled ? "Settled" : "Active"}
    </Badge>
  );
}

type ActiveThread = { readonly environmentId: EnvironmentId; readonly id: ThreadId };

function useThreadItems(
  activeEnvironmentId: EnvironmentId | undefined,
  activeThreadId: ThreadId | undefined,
  runThread: (thread: SidebarThreadSummary) => Promise<void>,
) {
  const threads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const { projectEnvironmentLocationById } = useEnvironmentLookups();
  const providerEntryByEnvironmentAndInstanceId = useProviderEntryByEnvironmentAndInstanceId();
  const { presentedProjectByKey } = useProjectLookups();
  const { environments } = useEnvironments();
  const activeThread =
    activeEnvironmentId && activeThreadId
      ? { environmentId: activeEnvironmentId, id: activeThreadId }
      : null;
  const threadItems = buildThreadActionItems({
    threads,
    delegatedUnderParent,
    ...(environments.length > 1
      ? {
          environmentLabelOf: (thread: (typeof threads)[number]) =>
            projectEnvironmentLocationById.get(thread.environmentId)?.label ?? null,
        }
      : {}),
    ...(activeThread ? { activeThread } : {}),
    projectByKey: presentedProjectByKey,
    // Hidden from the row's accessible name, which starts with the thread title.
    icon: (thread) => (
      <span aria-hidden className="contents">
        <ThreadGlyph threadId={thread.id} seed={thread.glyphSeed} className="size-4" />
      </span>
    ),
    renderLeadingContent: (thread) => <ThreadRowLeadingStatus thread={thread} />,
    renderTrailingContent: (thread) => (
      <>
        <PalettePullRequestNumber thread={thread} />
        <ThreadRowTrailingStatus thread={thread} />
        <ThreadSettledBadge settled={thread.settledOverride === "settled"} />
      </>
    ),
    renderDescription: (thread, { projectTitle }) => {
      const modelInstanceId =
        thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
      const providerEntry =
        providerEntryByEnvironmentAndInstanceId.get(`${thread.environmentId}:${modelInstanceId}`) ??
        null;
      return (
        <ThreadCommandSubtitle
          project={presentedProjectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null}
          projectTitle={projectTitle ?? null}
          environmentLabel={
            projectEnvironmentLocationById.get(thread.environmentId)?.label ?? "Remote"
          }
          branch={thread.branch}
          worktreePath={thread.worktreePath}
          isCurrent={
            thread.id === activeThread?.id && thread.environmentId === activeThread.environmentId
          }
          driverKind={providerEntry?.driverKind ?? null}
          providerDisplayName={
            thread.runtime?.providerName ?? providerEntry?.displayName ?? modelInstanceId
          }
          acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
          acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
        />
      );
    },
    runThread,
  });
  const itemByValue = new Map(threadItems.map((item) => [item.value, item]));
  const { profiles, open } = useProfiles();
  /** Another profile's threads, which the open one does not list. */
  const elsewhere = new Map<string, Profile>(
    open === null
      ? []
      : threads.flatMap((thread) => {
          const home = isShownIn(thread, open, profiles) ? undefined : homeOf(thread, profiles);
          return home ? [[`thread:${thread.environmentId}:${thread.id}`, home] as const] : [];
        }),
  );
  return { threadItems, itemByValue, elsewhere };
}

/** A row, so the arrow keys and Enter reach it: Tab switches tabs in the search dialog. */
function buildRetrySearchItem(retry: () => void): CommandPaletteActionItem {
  return {
    kind: "action",
    value: "thread-search:retry",
    title: "Could not search all messages. Retry",
    searchTerms: [],
    icon: <RotateCwIcon className="size-4 text-muted-foreground" />,
    keepOpen: true,
    run: async () => retry(),
  };
}

/** The open profile, or the only one. */
const HERE = "";

/** Matches thread titles locally and retrieves matching messages from connected environments. */
export function useCommandPaletteThreadItems(input: {
  readonly activeThread: ActiveThread | null;
  readonly threadSearchQuery: string;
  readonly environmentIds?: ReadonlyArray<EnvironmentId>;
  readonly messageLimit?: number;
  readonly includeTitleMatches?: boolean;
}) {
  const { activeThread, threadSearchQuery } = input;
  const navigate = useNavigate();
  const messageSearch = useConnectedThreadSearch(
    threadSearchQuery,
    input.environmentIds,
    input.messageLimit,
  );
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  // Ranking is relative to when the palette opened, so rows do not reorder as time passes.
  const [now] = useState(() => Date.now());
  // Reads the query at selection time so typing does not invalidate the thread items.
  const runThread = useStableCallback(async (thread: SidebarThreadSummary) => {
    // A pick sends its open with the query, always, so the server records
    // it; the thread view then skips its own open. The open thread is no pick.
    const isOpen =
      activeThread?.environmentId === thread.environmentId && activeThread.id === thread.id;
    if (threadSearchQuery.trim().length > 0 && !threadSearchQuery.startsWith(">") && !isOpen) {
      claimThreadOpen(thread.environmentId, thread.id, Date.now());
    }
    if (
      threadSearchQuery.trim().length > 0 &&
      !threadSearchQuery.startsWith(">") &&
      thread.lastVisitedAt !== undefined &&
      !isOpen
    ) {
      void visitThread({
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          visitedAt: thread.updatedAt,
          opened: true,
          searchQuery: pickedQuery(threadSearchQuery),
        },
      });
    }
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  });
  const { threadItems, itemByValue, elsewhere } = useThreadItems(
    activeThread?.environmentId,
    activeThread?.id,
    runThread,
  );
  const itemForMatch = (match: EnvironmentThreadSearchMatch) =>
    itemByValue.get(`thread:${match.environmentId}:${match.threadId}`);
  const rankedMessageItems = rankMessageMatches(
    messageSearch.matches,
    (match) => itemForMatch(match)?.threadSearch,
    foldSearchQuery(threadSearchQuery),
    now,
    { withoutTitleMatches: !input.includeTitleMatches },
  ).flatMap((match) => {
    const item = itemForMatch(match);
    if (!item) return [];
    // The snippet replaces the project line, so a message row is as tall as a title row.
    const { description: _description, ...rest } = item;
    return [
      {
        ...rest,
        // When the matching message was written, not when the thread last moved.
        ...(match.messageCreatedAt
          ? { timestamp: formatRelativeTimeLabel(match.messageCreatedAt) }
          : {}),
        threadContentMatch: {
          source: match.source,
          snippet: match.snippet,
          query: messageSearch.query,
        },
        // Opens the thread with find on the word at the matched message, so it is in view.
        run: async () => {
          await item.run();
          openThreadFindOnQuery(
            scopedThreadKey(scopeThreadRef(match.environmentId, match.threadId)),
            findForMessageMatch(match, messageSearch.query),
          );
        },
      },
    ];
  });

  // Rows already shown keep their places when a slower environment answers.
  // Each profile has places of its own, so none takes another's.
  const [shownOrders, setShownOrders] = useState<Readonly<Record<string, ShownOrder>>>({});
  const messageItemByValue = new Map(rankedMessageItems.map((item) => [item.value, item]));
  const orders: Record<string, ShownOrder> = {};
  const itemsOf = (profileId: string) => {
    const isMine = ({ value }: { readonly value: string }) =>
      (elsewhere.get(value)?.id ?? HERE) === profileId;
    const order = nextShownOrder(
      shownOrders[profileId] ?? null,
      messageSearch.query,
      rankedMessageItems.filter(isMine).map((item) => item.value),
      input.messageLimit ?? PALETTE_MESSAGE_LIMIT,
    );
    orders[profileId] = order;
    return {
      threadItems: threadItems.filter(isMine),
      threadMessageItems: order.keys
        .slice(0, order.shown)
        .flatMap((value) => messageItemByValue.get(value) ?? []),
    };
  };
  const here = itemsOf(HERE);
  const others = [...new Set(elsewhere.values())].map((profile) => ({
    profile,
    ...itemsOf(profile.id),
  }));
  if (Object.entries(orders).some(([id, order]) => order !== shownOrders[id]))
    setShownOrders(orders);

  return {
    ...here,
    /** The other profiles' threads, which are never mixed in; see `otherHitsGroup`. */
    others,
    now,
    isSearchPending: messageSearch.isPending,
    awaitsHome: messageSearch.awaitsHome,
    retrySearchItem: messageSearch.failed ? buildRetrySearchItem(messageSearch.retry) : null,
  };
}
