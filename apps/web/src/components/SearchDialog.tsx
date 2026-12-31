import { OTHER_HITS, otherHitsGroup, useOpenedHits, useOtherHits } from "../profiles/otherHits";
import { useProfiles } from "../profiles/profiles";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import { scratchProjectFolderLabel } from "@weave/client-runtime/operations/projects";
import { rankPickerProjects } from "@weave/client-runtime/project-picker";
import { selectProjectGroupingSettings } from "@weave/client-runtime/state/project-grouping";
import { deriveEnvironmentHomeDirectory } from "@weave/client-runtime/state/projects";
import { isMacPlatform } from "@weave/shared/keybindings";
import {
  foldSearchQuery,
  messageSearchTokens,
  rankSearchItems,
  scoreThreadSearch,
} from "@weave/shared/paletteSearch";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useClientSettings } from "../hooks/useSettings";
import {
  buildSidebarProjectPickerEntries,
  buildSidebarProjectSnapshots,
} from "../sidebarProjectGrouping";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useProjects, useServerConfigs } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { primaryServerKeybindingsAtom } from "../state/server";
import { ProjectFavicon } from "./ProjectFavicon";
import { CommandPaletteContent } from "./CommandPaletteContent";
import {
  searchTabForKey,
  type SearchTab,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { CommandPaletteEmptyState, CommandPaletteResults } from "./CommandPaletteResults";
import {
  CommandPaletteThreadQueryContext,
  useCommandPaletteThreadItems,
} from "./CommandPaletteThreadItems";
import { ProjectFilePicker } from "./files/ProjectFilePicker";
import { buildLookInCommandsItem } from "./lookInCommandsItem";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";

const PAGE_SIZE = 10;

export function SearchDialog(props: {
  readonly initialQuery: string;
  readonly setOpen: (open: boolean) => void;
}) {
  const [tab, setTab] = useState<SearchTab>("threads");
  const [query, setQuery] = useState(props.initialQuery);
  const [allMachines, setAllMachines] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const { activeThread, routeThreadRef, handleNewThread } = useHandleNewThread();
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const preferredEnvironmentId =
    [routeThreadRef?.environmentId, primaryEnvironmentId, hostEnvironmentId]
      .map((id) => connected.find((environment) => environment.environmentId === id)?.environmentId)
      .find((id) => id !== undefined) ?? null;
  const environmentIds = connected
    .filter(
      (environment) =>
        allMachines ||
        preferredEnvironmentId === null ||
        environment.environmentId === preferredEnvironmentId,
    )
    .map((environment) => environment.environmentId);
  const environmentSet = new Set(environmentIds);
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const envLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectGroups = buildSidebarProjectSnapshots({
    projects,
    groupScratchProjects: true,
    scratchLabel: (project) =>
      scratchProjectFolderLabel(project, serverConfigs.get(project.environmentId)),
    resolveHomeDirectory: (environmentId) =>
      deriveEnvironmentHomeDirectory(serverConfigs.get(environmentId)),
    settings: groupingSettings,
    primaryEnvironmentId: preferredEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => envLabels.get(environmentId) ?? null,
  });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const threadSearchQuery = tab === "threads" ? query : "";
  const threadSearch = useCommandPaletteThreadItems({
    activeThread: activeThread ?? null,
    threadSearchQuery,
    environmentIds: tab === "threads" ? environmentIds : [],
    messageLimit: 50,
    includeTitleMatches: true,
  });
  const normalizedQuery = foldSearchQuery(query);
  const { open: openProfile } = useProfiles();
  const openedHits = useOpenedHits(query);
  const hitsOf = (found: Pick<typeof threadSearch, "threadItems" | "threadMessageItems">) => {
    const messageByValue = new Map(found.threadMessageItems.map((item) => [item.value, item]));
    const scopedThreads = found.threadItems.filter(
      (item) => item.threadRef && environmentSet.has(item.threadRef.environmentId),
    );
    const titleMatches = normalizedQuery
      ? rankSearchItems(scopedThreads, (item, options) =>
          scoreThreadSearch(normalizedQuery, item.threadSearch!, threadSearch.now, options),
        ).map(({ item }) => messageByValue.get(item.value) ?? item)
      : scopedThreads;
    const listed = new Set(titleMatches.map((item) => item.value));
    return normalizedQuery
      ? [
          ...titleMatches,
          ...found.threadMessageItems.filter(
            (item) =>
              !listed.has(item.value) &&
              item.threadRef &&
              environmentSet.has(item.threadRef.environmentId),
          ),
        ]
      : titleMatches;
  };
  const threadItems = hitsOf(threadSearch);
  const otherHits =
    tab === "threads" && normalizedQuery
      ? threadSearch.others.map(({ profile, ...found }) => ({ profile, hits: hitsOf(found) }))
      : [];
  const shownHits = useOtherHits(
    query,
    { isPending: threadSearch.isSearchPending, awaitsHome: threadSearch.awaitsHome },
    Object.fromEntries(
      otherHits.map(({ profile, hits }) => [profile.id, hits.map(({ value }) => value)]),
    ),
  );
  const otherHitsGroups = otherHits.flatMap(({ profile, hits }) =>
    otherHitsGroup({
      profile,
      shown: shownHits(profile),
      hits,
      opened: openedHits,
      nothingIn: threadItems.length === 0 && !threadSearch.isSearchPending ? openProfile : null,
    }),
  );
  const rankedProjects = rankPickerProjects(
    buildSidebarProjectPickerEntries({
      groups: projectGroups,
      preferredProjectRef: null,
      preferredEnvironmentId,
      allowedEnvironmentIds: environmentSet,
    }).map(({ group, targetProject, activeMembers }) => ({
      key: group.projectKey,
      environmentId: targetProject.environmentId,
      title: group.displayName,
      workspaceRoot: targetProject.workspaceRoot,
      pinned: group.pinned,
      activity: Math.max(...activeMembers.map((member) => Date.parse(member.updatedAt) || 0)),
      target: targetProject,
      activeMembers,
      group,
    })),
    allMachines ? null : preferredEnvironmentId,
    query,
  );
  const projectItems: CommandPaletteActionItem[] = rankedProjects.map(
    ({ group, target, activeMembers, key }) => ({
      kind: "action",
      value: `project:${key}`,
      title: group.displayName,
      description: target.workspaceRoot,
      searchTerms: [group.displayName, ...activeMembers.map((member) => member.workspaceRoot)],
      icon: <ProjectFavicon project={group.icon} className="size-4 shrink-0" />,
      run: async () => {
        await handleNewThread(scopeProjectRef(target.environmentId, target.id));
      },
    }),
  );
  const items = tab === "threads" ? threadItems : projectItems;
  const shownItems = items.slice(0, shown);
  // Rows, so the arrow keys and Enter reach them: Tab switches tabs here.
  const showMoreItem: CommandPaletteActionItem = {
    kind: "action",
    value: "search:show-more",
    title: "Show more",
    searchTerms: [],
    icon: <ChevronDownIcon className="size-4 text-muted-foreground" />,
    keepOpen: true,
    run: async () => {
      setShown(shown + PAGE_SIZE);
      setHighlighted(null);
    },
  };
  const listItems = [
    ...shownItems,
    ...(items.length > shown ? [showMoreItem] : []),
    ...(tab === "threads" && threadSearch.retrySearchItem !== null
      ? [threadSearch.retrySearchItem]
      : []),
  ];
  // Titles match from the first letter; messages need a longer word.
  const isTooShortForMessages =
    tab === "threads" && normalizedQuery.length > 0 && messageSearchTokens(query).long.length === 0;
  const lookInCommandsItem =
    items.length === 0 && !threadSearch.isSearchPending ? buildLookInCommandsItem(query) : null;
  const resultGroups = [
    ...(listItems.length > 0 ? [{ value: tab, label: "", items: listItems }] : []),
    ...otherHitsGroups,
    ...(lookInCommandsItem ? [{ value: "commands", label: "", items: [lookInCommandsItem] }] : []),
  ];
  // The first row is highlighted until another one is.
  const highlightedValue = highlighted ?? resultGroups[0]?.items[0]?.value;
  const executeItem = (item: CommandPaletteActionItem | CommandPaletteSubmenuItem) => {
    if (item.kind !== "action") return;
    if (!item.keepOpen) props.setOpen(false);
    void item.run();
  };
  const tooShortHint = isTooShortForMessages ? (
    <p role="status" className="px-4 py-2 text-xs text-muted-foreground">
      Messages are searched from three letters on.
    </p>
  ) : null;
  const changeQuery = (value: string) => {
    setQuery(value);
    setShown(PAGE_SIZE);
    setHighlighted(null);
  };
  const changeTab = (value: SearchTab) => {
    setTab(value);
    setShown(PAGE_SIZE);
    setHighlighted(null);
  };

  const canSwitchMachine =
    tab !== "files" && connected.length > 1 && preferredEnvironmentId !== null;
  const switchMachine = () => {
    setAllMachines(!allMachines);
    setShown(PAGE_SIZE);
  };

  return (
    <div
      className="contents"
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing) return;
        // By place, not letter: Option+M types a character on a Mac.
        if (
          canSwitchMachine &&
          event.code === "KeyM" &&
          event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) switchMachine();
          return;
        }
        const next = searchTabForKey(tab, event);
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        changeTab(next);
      }}
    >
      <div className="flex shrink-0 items-center gap-1 border-b px-3 py-2">
        <div role="tablist" aria-label="Search categories" className="flex gap-1">
          {(["threads", "projects", "files"] as const).map((value) => (
            <Button
              key={value}
              role="tab"
              aria-selected={tab === value}
              variant={tab === value ? "secondary" : "ghost"}
              size="sm"
              onClick={() => changeTab(value)}
            >
              {value === "threads" ? "Threads" : value === "projects" ? "Projects" : "Files"}
            </Button>
          ))}
        </div>
        <span className="ml-auto text-xs text-muted-foreground">Tab ⇥ switch</span>
      </div>
      {tab === "files" ? (
        <ProjectFilePicker
          query={query}
          onQueryChange={changeQuery}
          setOpen={props.setOpen}
          offerCommands
        />
      ) : (
        <CommandPaletteContent
          key={tab}
          aria-label={`Search ${tab}`}
          autoHighlight="always"
          mode="none"
          value={query}
          onValueChange={changeQuery}
          inputProps={{
            placeholder:
              tab === "threads"
                ? "Search thread messages and titles…"
                : "Search projects by name or path…",
          }}
          onItemHighlighted={(value) => setHighlighted(typeof value === "string" ? value : null)}
          footerActionLabel={
            highlightedValue === showMoreItem.value
              ? "Show more"
              : highlightedValue?.startsWith(OTHER_HITS)
                ? "Open or close"
                : highlightedValue !== undefined &&
                    highlightedValue === threadSearch.retrySearchItem?.value
                  ? "Retry"
                  : highlightedValue !== undefined && highlightedValue === lookInCommandsItem?.value
                    ? "Look in commands"
                    : tab === "threads"
                      ? "Open thread"
                      : "New thread"
          }
          footerTrailing={
            canSwitchMachine ? (
              <Button size="xs" variant="ghost" aria-pressed={allMachines} onClick={switchMachine}>
                {allMachines ? "All connected machines" : "Current machine"}
                <Kbd>{isMacPlatform(navigator.platform) ? "⌥M" : "Alt+M"}</Kbd>
              </Button>
            ) : null
          }
        >
          <CommandPaletteThreadQueryContext value={threadSearchQuery}>
            {listItems.length === 0 && otherHitsGroups.length === 0 ? (
              <CommandPaletteEmptyState
                isActionsOnly={false}
                emptyStateMessage={
                  tab === "threads" && threadSearch.isSearchPending
                    ? "Searching thread messages…"
                    : isTooShortForMessages
                      ? "No matching titles."
                      : "No matches."
                }
              />
            ) : null}
            {items.length === 0 ? tooShortHint : null}
            {resultGroups.length > 0 ? (
              <CommandPaletteResults
                groups={resultGroups}
                highlightedItemValue={highlighted}
                isActionsOnly={false}
                keybindings={keybindings}
                onExecuteItem={executeItem}
              />
            ) : null}
          </CommandPaletteThreadQueryContext>
          {items.length > 0 ? tooShortHint : null}
        </CommandPaletteContent>
      )}
    </div>
  );
}
