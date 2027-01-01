import { usePickableThreadShells } from "../profiles/pickableThreads";
import { otherHitsGroup, useOpenedHits, useOtherHits } from "../profiles/otherHits";
import { livesElsewhere, profileElsewhere, useProfiles } from "../profiles/profiles";
import { groupsIn } from "../profiles/profiles.logic";
import { useOnlyProfileOn } from "../profiles/otherComputers";
import { profilePaletteItems } from "../profiles/paletteItems";
import { confirmCloseArc } from "./initiative/closeArc";
import { openInitiative } from "./initiative/openInitiative";
import { canOpenThreadInWorkmap, openThreadInWorkmap } from "../views/workmap/openInWorkmap";
import { useCanEditGoals, useGroupProjection } from "./initiative/state";
import { sameThread } from "@weave/client-runtime/goals";
import {
  canHandoffThreadAtom,
  cannotHandoffThreadAtom,
  openThreadHandoff,
  useLinksNeedingRenewal,
  usePeerLinkHosts,
} from "../state/peerLinks";
import { ArrowDownWideNarrowIcon, ArrowRightIcon, CircleCheckIcon, QrCodeIcon } from "lucide-react";
import { sidebarSort } from "./sidebar/sidebarSort";
import { canHaveDelegates } from "@weave/client-runtime/state/thread-settled";
import { readCanSettleDelegates, useSettleFinishedDelegates } from "../state/delegateSettlement";
import { projectSettleTargets } from "../state/delegateSettlement.logic";
import { openConnectWizard, PAIR_ACTION_LABEL } from "./settings/environments/connectWizardStore";
import { DraftProjectPicker } from "./chat/DraftProjectPicker";
import { openAskThreads } from "./AskThreadsDialog";
import { askEffect } from "./askThreads.logic";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { openDraftProjectPicker } from "~/draftProjectPicker";
import { openCommandPalette } from "~/commandPaletteBus";
import { lastFocusedTerminalFind } from "~/lib/terminalFocus";
import { stepThreadBookmark, useThreadBookmarkCount } from "./chat/threadBookmarkActions";
import { bookmarkInPlaceNavigation } from "./reviews/bookmarks.logic";
import { toggleSideArea, useToolSidebarStore } from "../toolSidebarStore";
import { resolveSideAreaThread } from "./ToolSidebar.logic";
import { useGlobalViewEnvironmentId } from "../views/globalViewEnvironment";
import { viewDefinition } from "../views/viewRegistry";
import { bitwingAvailable } from "../state/bitwing";
import { changeableChannelEnvironmentsAtom, channelsAtom } from "../state/channels";
import { openLibrarySearch } from "./library/librarySearchStore";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import { openChangeThreadFolder } from "./chat/changeThreadFolderDialogState";
import { changeThreadFolder } from "../state/xwingEnvironments";
import { ThreadContextDragGhost } from "./chat/ThreadContextDragGhost";
import { threadPullRequestLinkMode } from "@weave/client-runtime/thread-pull-request-compatibility";
import { visibleThreadPullRequests } from "@weave/shared/threadPullRequests";

import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import {
  canCreateProjectInEnvironment,
  getCloneDestinationBrowsePath,
  getCloneDestinationForPickedFolder,
  getCloneDestinationPath,
  getCloneDirectoryLeafName,
  getCloneDirectoryPath,
  getDefaultCloneUrl,
  getNewProjectPathPreview,
  getNewProjectPublishTarget,
  getNewProjectPublishTargets,
  getNewProjectRepository,
  githubIncompleteOwnerRepositoryMessage,
  normalizePastedCloneUrl,
  addProjectRemoteSourceLabel,
  addProjectRemoteSourcePathHint,
  addProjectRemoteSourceProvider,
  sortAddProjectProviderSources,
  type AddProjectRemoteSource,
  type AddProjectRemoteSourceReadiness,
} from "@weave/client-runtime/operations/projects";
import { sourceControlClients } from "@weave/client-runtime/source-control-clients";
import { connectionStatusText } from "@weave/client-runtime/connection";
import { resolveThreadReferenceCopyTarget } from "@weave/client-runtime/thread-reference";
import {
  canPreloadBrowsePath,
  createBrowseNavigationCoordinator,
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
  getFilesystemBrowseTabCompletion,
} from "@weave/client-runtime/state/filesystem";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  type DesktopWslState,
  type EnvironmentId,
  type FilesystemBrowseResult,
  type GroupId,
  SourceControlProviderKind,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  resolveEnvironmentMachineKind,
} from "@weave/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BellIcon,
  BellOffIcon,
  HashIcon,
  BoxesIcon,
  BookmarkIcon,
  BugIcon,
  ChartNoAxesColumnIcon,
  CheckIcon,
  ChevronRightIcon,
  CornerLeftUpIcon,
  FileSearchIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderPlusIcon,
  MessageSquareDashedIcon,
  LinkIcon,
  Link2OffIcon,
  MessageSquareIcon,
  PaletteIcon,
  RotateCcwIcon,
  SettingsIcon,
  MonitorIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  TextSearchIcon,
  HourglassIcon,
  ScrollTextIcon,
  ZapIcon,
  CalendarClockIcon,
  ClockIcon,
  CalendarDaysIcon,
  CalendarPlusIcon,
  ExternalLinkIcon,
  ScaleIcon,
} from "lucide-react";
import { dispatchMenuAction, hasMenuAction } from "../shortcuts/dispatcher";
import { openThreadFind } from "./chat/threadFindStore";
import { dispatchPreviewAction } from "./preview/previewActionBus";
import { previewBridge } from "./preview/previewBridge";
import {
  useDeferredValue,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { LegendListRef } from "@legendapp/list/react";
import { useAtomValue } from "@effect/atom-react";

import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { useDesktopLocalBootstraps } from "../connection/useDesktopLocalBootstraps";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useOpenPanelPullRequestUrl } from "../hooks/useOpenPanelPullRequestUrl";
import { copyThreadReference } from "../lib/copyThreadReference";
import { dropdownHoldsFocus, restoreDropdownFocus } from "../lib/dropdownFocus";
import {
  queueWorkspaceFocusFromPalette,
  restoreWorkspaceFocusFromPalette,
} from "../lib/workspaceFocus";
import {
  composerPromptLink,
  copyPromptLink,
  promptLinkRepositoryOf,
} from "./promptLinks/copyPromptLink";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { desktopLocalBackendId } from "../connection/desktopLocal";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { primaryServerSettingsAtom, serverEnvironment } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { sourceControlEnvironment } from "../state/sourceControl";
import { CommandId } from "@weave/contracts";
import { useGroupMutation } from "./sidebar/useGroupMutation";
import { isSidebarGroupVisible } from "./sidebar/useServerThreadGroups";
import { GroupNameDialog, type GroupCreationTarget } from "./sidebar/GroupNameDialog";
import { groupProjectionsAtom, writableGroupEnvironmentsAtom } from "../state/groups";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { useOpenLink } from "../browser/useOpenLink";
import {
  fileLinkPreflight,
  resolveFileRemoteActions,
} from "@weave/client-runtime/file-remote-actions";
import { useScratchProject } from "../hooks/useScratchProject";
import { useStartTriage } from "../hooks/useStartTriage";
import { pickTriageEnvironment } from "../lib/triageTarget";
import { useNewProject } from "../hooks/useNewProject";
import { reportProjectFailure, useProjectPin } from "../hooks/useProjectGroupUpdate";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { usePreferredEnvironmentId } from "../state/preferredEnvironment";
import {
  useAnyEnvironmentHiding,
  useDelegatedUnderParent,
  useHiddenThreadKeys,
  useEnvironmentThreadRefs,
  useProjects,
  useServerConfigs,
  waitForProject,
  readThreadShells,
} from "../state/entities";
import { isShownUnderParent, visibleLinkedThreads } from "@weave/client-runtime/state/threads";
import {
  resolveThreadActionProjectRef,
  startNewThreadFromContext,
  threadHasStarted,
} from "../lib/chatThreadActions";
import {
  appendBrowsePathSegment,
  ensureBrowseDirectoryPath,
  findProjectByPath,
  getBrowseDirectoryPath,
  hasTrailingPathSeparator,
  inferProjectTitleFromPath,
  isExplicitRelativeProjectPath,
  isFilesystemBrowseQuery,
  isUnsupportedWindowsProjectPath,
  resolveProjectPathForDispatch,
} from "@weave/client-runtime/state/projects";
import { resolvePastedPath } from "@weave/shared/path";
import {
  dispatchCommandPalette,
  getCommandPaletteReturnFocus,
  useCommandPaletteMount,
  useCommandPalettePopupMount,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { hasLiveQuestions } from "./waiting/waitingStrip.logic";
import { waitingCardsEnvironmentIdsAtom } from "../state/threadQuestions";
import { toggleTrackAnswer, useTrackedAnswerDraft } from "./answers/trackedAnswerDraft";
import { useCanTrackAnswerTarget } from "./answers/trackedAnswers-availability";
import { useComposerDraftStore } from "../composerDraftStore";
import { useQueuedRunEditTarget } from "./chat/useQueuedRunEdit";
import { openTrackedAnswersSection } from "./answers/AnswersSection";
import { readMuteMenu, STILL_IN_BANNER, useChannelMute } from "./channels/ChannelMute";
import { openChannels } from "./channels/channelNavigation";
import { openWaitingView } from "./waiting/threadList/WaitingOnYouRow";
import { openThreadInstructions } from "./decisions/decisionReveal";
import { openWaitingTile } from "./questions/openThreadQuestions";
import { goToNextWaiting } from "./waiting/threadList/nextWaitingCommand";
import { openWaitingList } from "./waiting/threadList/waitingListCommand";
import { waitingThreadsAtom } from "./waiting/threadList/waitingOnYou";
import {
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import { getLatestThreadForProject } from "@weave/client-runtime/state/thread-sort";
import {
  cn,
  getLocalFileManagerName,
  isMacPlatform,
  isWindowsPlatform,
  newProjectId,
  randomUUID,
} from "../lib/utils";
import { buildThreadRouteParams } from "../threadRoutes";
import { useAvailableSettingsSearchItems } from "./settings/useAvailableSettingsSearchItems";
import {
  applyWslEnvironmentConfiguration,
  parseWslUncPath,
  resolveProjectPickerTarget,
  resolveWslProjectSelection,
} from "../wslPaths";
import {
  resolveCommandPaletteProject,
  ADDON_ICON_CLASS,
  browseInputEndPaddingClass,
  buildBrowseGroups,
  buildRootGroups,
  buildLinkedThreadActionItems,
  buildCommandPaletteRows,
  findHighlightedCommandPaletteItem,
  type CommandPaletteActionItem,
  type CommandPaletteOpenIntent,
  type CommandPaletteReturnContext,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
  filterCommandPaletteGroups,
  buildNestedSearchItems,
  filterPinnedBrowseEntries,
  getCommandPaletteInputPlaceholder,
  getCommandPaletteMode,
  ITEM_ICON_CLASS,
  RECENT_THREAD_LIMIT,
  createCommandPaletteSearchState,
  type CommandPaletteGroup,
  resolveAddProjectEntry,
  buildEnvironmentChoice,
  type AddProjectCloneFlow,
  type AddProjectEnvironmentOption,
  buildPaletteRemoteSourceReadiness,
  errorMessage,
  getEnvironmentBrowsePlatform,
  remoteProjectInputPlaceholder,
  reduceCommandPaletteSearchState,
  type SearchOverlayMode,
} from "./CommandPalette.logic";
import { resolveEnvironmentOptionLabel } from "./BranchToolbar.logic";
import { CommandPaletteContent, type PendingInputSelection } from "./CommandPaletteContent";
import {
  selectCommandPaletteClientSettings,
  useEnvironmentLookups,
  useProjectLookups,
  useSortedProjectGroups,
} from "./CommandPaletteLookups";
import {
  CommandPaletteSubmitButton,
  NewProjectPublishHostPicker,
  NewProjectSummary,
  RemoteRepositorySummary,
  remoteProjectSourceIcon,
  sourceControlHostIcon,
} from "./CommandPaletteAddProject";
import {
  CommandPaletteThreadQueryContext,
  useCommandPaletteThreadItems,
} from "./CommandPaletteThreadItems";
import { useCommandPaletteThemeItems } from "./CommandPaletteThemeItems";
import {
  CommandPaletteVirtualizedResults,
  scrollCommandPaletteRowIntoView,
} from "./CommandPaletteResults";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { Checkbox } from "./ui/checkbox";
import { SearchDialog } from "./SearchDialog";
import { ProjectFilePicker } from "./files/ProjectFilePicker";
import { openLinkPullRequestDialog } from "./pullRequest/LinkPullRequestDialog";
import { ProjectContentSearchDialog } from "./search/ProjectContentSearchDialog";
import { settingsForThisPlatform, SETTINGS_SECTION_LABELS } from "./settings/settingsSearch";
import { primaryServerKeybindingsAtom } from "../state/server";
import { resolveShortcutCommand, threadJumpIndexFromCommand } from "../keybindings";
import { tileLayoutPaletteItems, tilePaletteItems } from "./chat/tilePaletteItems";
import { TILE_LAYOUTS_SETTINGS_TARGET } from "./chat/TileLayoutDialog";
import { CommandDialog, CommandDialogPopup, CommandFooterAction } from "./ui/command";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { suggestAppAccessForRemote } from "./sourceControlAppAccessToast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { ComposerHandleContext, useComposerHandleContext } from "../composerHandleContext";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import {
  pickableProjectGroups,
  SCRATCH_PROJECT_DEFAULT_TITLE,
} from "@weave/client-runtime/state/project-grouping";
import { buildSidebarProjectPickerEntries } from "../sidebarProjectGrouping";
import { threadRecentUse } from "@weave/shared/paletteSearch";
import { APP_BASE_NAME } from "~/branding";

const EMPTY_BROWSE_ENTRIES: FilesystemBrowseResult["entries"] = [];
const ADD_PROJECT_ENTRY_GROUP = "add-project";
const NEW_THREAD_IN_GROUP = "projects";

/** The submenu an open intent starts in; its groups resolve while rendering. */
function openIntentView(intent: CommandPaletteOpenIntent | null): CommandPaletteView | null {
  switch (intent?.kind) {
    case "add-project":
      return {
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups:
          intent.start?.step === "folder"
            ? []
            : [
                intent.start?.step === "clone"
                  ? { value: `sources:${intent.start.environmentId}`, label: "Sources", items: [] }
                  : { value: ADD_PROJECT_ENTRY_GROUP, label: "", items: [] },
              ],
        ...(intent.start?.step === "folder" ? { initialQuery: intent.start.query } : {}),
      };
    case "new-thread-in":
      return {
        addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: NEW_THREAD_IN_GROUP, label: "Projects", items: [] }],
      };
    case "change-theme":
      return {
        addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: "themes", label: "Change theme", items: [] }],
      };
    case "search":
    case "files":
    case undefined:
      return null;
  }
}

export function CommandPalette({ children }: { children: ReactNode }) {
  useCommandPaletteMount();
  const state = useCommandPaletteStore();
  const setOpen = (open: boolean) => dispatchCommandPalette({ _tag: "SetOpen", open });
  const openChildSearch = (mode: "files" | "content", context: CommandPaletteReturnContext) =>
    dispatchCommandPalette({ _tag: "OpenChildSearch", mode, context });
  const composerHandleRef = useRef<ChatComposerHandle | null>(null);
  const [groupCreation, setGroupCreation] = useState<GroupCreationTarget | null>(null);

  return (
    <ComposerHandleContext value={composerHandleRef}>
      <ThreadContextDragGhost />
      <CommandDialog
        open={state.open}
        onOpenChange={(open, eventDetails) => {
          if (
            !open &&
            eventDetails.reason === "escape-key" &&
            state.mode !== "command" &&
            state.mode !== "search"
          ) {
            eventDetails.cancel();
            dispatchCommandPalette({ _tag: "BackToCommand" });
            return;
          }
          setOpen(open);
        }}
      >
        <div className="contents" inert={state.open}>
          {children}
        </div>
        <CommandPaletteDialog
          mode={state.mode}
          session={state.session}
          openIntent={state.openIntent}
          setOpen={setOpen}
          openChildSearch={openChildSearch}
          initialContext={state.restoredSearch}
          onCreateGroup={setGroupCreation}
        />
      </CommandDialog>
      {groupCreation ? (
        <GroupNameDialog target={groupCreation} onClose={() => setGroupCreation(null)} />
      ) : null}
    </ComposerHandleContext>
  );
}

function CommandPalettePopupMountMarker() {
  useCommandPalettePopupMount();
  return null;
}

function CommandPaletteDialog(props: {
  readonly mode: SearchOverlayMode;
  readonly session: number;
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly openChildSearch: (
    mode: "files" | "content",
    context: CommandPaletteReturnContext,
  ) => void;
  readonly initialContext: CommandPaletteReturnContext | undefined;
  readonly onCreateGroup: (target: GroupCreationTarget) => void;
}) {
  const composerHandleRef = useComposerHandleContext();

  return (
    <CommandDialogPopup
      aria-label={
        props.mode === "search"
          ? "Search"
          : props.mode === "files"
            ? "File picker"
            : props.mode === "content"
              ? "Search project contents"
              : "Command palette"
      }
      className={cn("overflow-hidden", props.mode === "content" && "h-105")}
      data-command-palette="true"
      data-palette-mode={props.mode}
      data-testid="command-palette"
      finalFocus={() => {
        if (restoreWorkspaceFocusFromPalette()) return false;
        const returnFocus = getCommandPaletteReturnFocus();
        if (returnFocus === false) return false;
        if (dropdownHoldsFocus()) {
          restoreDropdownFocus();
          return false;
        }
        if (returnFocus instanceof HTMLElement && returnFocus.closest("[data-terminal-owner]"))
          return returnFocus;
        const composer = composerHandleRef?.current;
        // Behind the Settings modal the composer is inert and cannot take focus.
        if (!composer || document.querySelector("[data-app-modal]")) return returnFocus;
        composer.focusAtEnd();
        return false;
      }}
      onBackdropPointerDown={() => {
        props.setOpen(false);
      }}
    >
      <CommandPalettePopupMountMarker />
      {props.mode === "search" ? (
        <SearchDialog
          key={props.session}
          initialQuery={props.openIntent?.kind === "search" ? props.openIntent.query : ""}
          setOpen={props.setOpen}
        />
      ) : props.mode === "files" ? (
        <ProjectFilePicker
          key={props.session}
          setOpen={props.setOpen}
          {...(props.openIntent?.kind === "files"
            ? {
                initialQuery: props.openIntent.query,
                ...(props.openIntent.reveal ? { reveal: props.openIntent.reveal } : {}),
              }
            : {})}
        />
      ) : props.mode === "content" ? (
        <ProjectContentSearchDialog onOpenChange={props.setOpen} />
      ) : (
        <OpenCommandPaletteDialog
          key={props.session}
          openIntent={props.openIntent}
          setOpen={props.setOpen}
          openChildSearch={props.openChildSearch}
          initialContext={props.initialContext}
          onCreateGroup={props.onCreateGroup}
        />
      )}
    </CommandDialogPopup>
  );
}

function useSettingsPaletteItems(searching: boolean): ReadonlyArray<CommandPaletteActionItem> {
  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  if (!searching) return [];
  // Every setting goes to the palette's own matcher, so settings get the same
  // word starts and typo tolerance as threads.
  return settingsForThisPlatform(availableSettingsSearchItems).map((item) => ({
    kind: "action",
    value: `setting:${item.id}`,
    searchTerms: [item.title, SETTINGS_SECTION_LABELS[item.to], ...(item.searchTerms ?? [])],
    title: item.title,
    description: `Settings · ${SETTINGS_SECTION_LABELS[item.to]}`,
    ...(item.secondary ? { secondary: true } : {}),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({
        to: item.to,
        hash: item.targetId ?? item.id,
        replace: pathname === item.to,
        hashScrollIntoView: false,
      });
    },
  }));
}

function OpenCommandPaletteDialog(props: {
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly openChildSearch: (
    mode: "files" | "content",
    context: CommandPaletteReturnContext,
  ) => void;
  readonly initialContext: CommandPaletteReturnContext | undefined;
  readonly onCreateGroup: (target: GroupCreationTarget) => void;
}) {
  const navigate = useNavigate();
  const { openChildSearch, setOpen } = props;
  // Keyed by palette session: the intent and restored search only seed this
  // mount, and closing must not change what the closing palette shows.
  const [initialSearch] = useState(
    () =>
      props.initialContext ?? {
        query: props.openIntent?.kind === "search" ? props.openIntent.query : "",
        linkedThreadSearch: props.openIntent?.kind === "search" ? props.openIntent : null,
      },
  );
  const linkedThreadSearch = initialSearch.linkedThreadSearch;
  // Rows were captured when the palette opened; drop any hidden since then.
  const hiddenKeys = useHiddenThreadKeys();
  const linkedEnvironmentId = linkedThreadSearch?.linkedThreads?.environmentId ?? null;
  const hidingAnywhere = useAnyEnvironmentHiding();
  const linkedThreadRefs = useEnvironmentThreadRefs(linkedEnvironmentId);
  const [searchState, dispatchSearch] = useReducer(reduceCommandPaletteSearchState, null, () => {
    const view = props.initialContext ? null : openIntentView(props.openIntent);
    return view
      ? { query: view.initialQuery ?? "", views: [{ view, parentQuery: "" }] }
      : createCommandPaletteSearchState(initialSearch.query);
  });
  const { query, views: viewStack } = searchState;
  const setQuery = (query: string) => dispatchSearch({ type: "query", query });
  /** The text Enter was pressed on before the list had caught up with it. */
  const [enteredQuery, setEnteredQuery] = useState<string | null>(null);
  const laggingQuery = useDeferredValue(query);
  const deferredQuery = enteredQuery === query ? query : laggingQuery;
  const isActionsOnly = deferredQuery.startsWith(">");
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);
  const resultListRef = useRef<LegendListRef | null>(null);
  // A pushed view drops the typed highlight until the user moves it again.
  const highlightClearedRef = useRef(viewStack.length > 0);
  // Entering or leaving browse mode remounts the input; carry the caret across it.
  const remountSelectionRef = useRef<PendingInputSelection | null>(null);
  function clearTypedHighlight(): void {
    highlightClearedRef.current = true;
    setHighlightedItemValue(null);
  }
  const clientSettings = useClientSettings(selectCommandPaletteClientSettings);
  const linksNeedingRenewal = useLinksNeedingRenewal(
    usePeerLinkHosts().map((environment) => environment.environmentId),
  );
  const createProject = useAtomCommand(projectEnvironment.create, {
    reportFailure: false,
  });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });
  const onProjectReady =
    props.openIntent?.kind === "add-project" ? props.openIntent.onProjectReady : undefined;
  const isForNewThreads =
    props.openIntent?.kind === "add-project" &&
    props.openIntent.start?.step === "folder" &&
    props.openIntent.start.forNewThreads === true;
  const {
    scratchWorkspaceLabelFor,
    startScratchThread,
    defaultPlace: readDefaultPlace,
    defaultPlaceLabel,
    startDefaultPlace,
  } = useScratchProject();
  // New thread's own place, from the one default-place resolver.
  const defaultPlace = readDefaultPlace();
  const defaultProjectRef = defaultPlace.kind === "project" ? defaultPlace.projectRef : null;
  const startTriage = useStartTriage();
  const lookupRepository = useAtomQueryRunner(sourceControlEnvironment.repository, {
    reportFailure: false,
  });
  const loadFileLink = useAtomQueryRunner(sourceControlEnvironment.fileLink, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  const loadBrowsePath = useAtomQueryRunner(filesystemEnvironment.browse, {
    reportFailure: false,
    reportDefect: false,
  });
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const stopThreadSession = useAtomCommand(threadEnvironment.stopSession, {
    reportFailure: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const channels = useAtomValue(channelsAtom);
  const mutableEnvironments = useAtomValue(changeableChannelEnvironmentsAtom);
  const muteChannel = useChannelMute();
  const waitingOnYouVisible = useAtomValue(waitingThreadsAtom).waiting.length > 0;
  const { environments } = useEnvironments();
  const desktopLocalBootstraps = useDesktopLocalBootstraps();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const preferredEnvironmentId = usePreferredEnvironmentId();
  const settingsSearchItems = useSettingsPaletteItems(
    !isActionsOnly && deferredQuery.trim().length > 0,
  );
  const { activeDraftThread, activeThread, handleNewThread } = useHandleNewThread();
  const layoutEnvironmentId = activeThread?.environmentId ?? activeDraftThread?.environmentId;
  const layoutSettings = useAtomValue(
    layoutEnvironmentId
      ? serverEnvironment.settingsValueAtom(layoutEnvironmentId)
      : primaryServerSettingsAtom,
  );
  const tileLayouts = layoutSettings?.tileLayouts ?? [];
  const hasLayoutProject = Boolean(
    (activeThread?.projectId ?? activeDraftThread?.projectId) &&
    environments.find((environment) => environment.environmentId === layoutEnvironmentId)
      ?.serverConfig?.environment.capabilities.projectSettingsOverrides,
  );
  const paletteRouteTarget = useThreadRouteTarget();
  const projects = useProjects();
  const referenceThreadRef = activeThread
    ? scopeThreadRef(activeThread.environmentId, activeThread.id)
    : null;
  const openPanelPullRequestUrl = useOpenPanelPullRequestUrl(referenceThreadRef);
  const activeThreadServerConfig = useServerConfigs().get(
    activeThread?.environmentId ?? ("" as EnvironmentId),
  );
  const initiativeEnvironmentId = activeThread?.environmentId ?? null;
  const initiativeProjection = useGroupProjection(initiativeEnvironmentId).data;
  const canEditGoals = useCanEditGoals(initiativeEnvironmentId);
  const leadInitiative =
    activeThread &&
    initiativeProjection?.groups.find(
      (group) =>
        group.kind === "initiative" &&
        sameThread(group.leadThread, scopeThreadRef(activeThread.environmentId, activeThread.id)),
    );
  const activeInitiative =
    leadInitiative ??
    (activeThread &&
      initiativeProjection?.groups.find(
        (group) =>
          group.kind === "initiative" &&
          initiativeProjection.memberships.some(
            (link) =>
              link.groupId === group.id &&
              sameThread(link.thread, scopeThreadRef(activeThread.environmentId, activeThread.id)),
          ),
      ));
  const canChangeActiveThreadFolder = useAtomValue(
    changeThreadFolder.permissionAtom(activeThread?.environmentId ?? preferredEnvironmentId),
  );
  const waitingCardsEnvironmentIds = useAtomValue(waitingCardsEnvironmentIdsAtom);
  const trackThreadRef = activeThread
    ? scopeThreadRef(activeThread.environmentId, activeThread.id)
    : null;
  const queuedTrackTarget = useQueuedRunEditTarget(trackThreadRef);
  const trackDraftTarget =
    paletteRouteTarget?.kind === "draft"
      ? paletteRouteTarget.draftId
      : (queuedTrackTarget ?? trackThreadRef);
  const trackDraftEnvironmentId =
    activeThread?.environmentId ?? activeDraftThread?.environmentId ?? null;
  const tracking = useTrackedAnswerDraft(trackDraftTarget);
  const draftProviderInstanceId = useComposerDraftStore((store) =>
    trackDraftTarget === null
      ? null
      : (store.getComposerDraft(trackDraftTarget)?.activeProvider ?? store.stickyActiveProvider),
  );
  const canAnswer = useCanTrackAnswerTarget(
    trackThreadRef,
    trackDraftEnvironmentId === null
      ? undefined
      : {
          environmentId: trackDraftEnvironmentId,
          instanceId: draftProviderInstanceId ?? activeThread?.modelSelection.instanceId ?? null,
        },
  );
  const canToggleTracking = useEnvironmentScope(
    trackDraftEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const canHandoffActiveThread = useAtomValue(
    activeThread === null
      ? cannotHandoffThreadAtom
      : canHandoffThreadAtom(activeThread.environmentId),
  );
  const activeThreadReferenceCopyTarget =
    referenceThreadRef === null
      ? null
      : resolveThreadReferenceCopyTarget({
          threadRef: referenceThreadRef,
          title: activeThread?.title ?? "",
          openPanelPullRequestUrl,
          pullRequests: activeThread?.pullRequests,
          linkedPullRequestUrl:
            activeThread?.linkedPullRequest?.url ?? activeThread?.branchPullRequest?.url ?? null,
          hostedAppUrl: configuredHostedAppUrl(),
        });
  const copyActiveThreadReference = async () => {
    if (activeThreadReferenceCopyTarget === null) return;
    await copyThreadReference(activeThreadReferenceCopyTarget);
  };
  // Threads the sidebar shows under their parent open there, so opening a project never lands on one.
  const delegatedUnderParent = useDelegatedUnderParent();
  const threads = usePickableThreadShells().filter(
    (thread) =>
      !isShownUnderParent(
        { environmentId: thread.environmentId, threadId: thread.id },
        thread.lineage,
        delegatedUnderParent,
      ),
  );
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const { changeThemeItem, changeAppearanceItem, themeEditorItem } = useCommandPaletteThemeItems();
  const currentView = viewStack.at(-1)?.view ?? null;
  const isLinkedSearch = linkedThreadSearch?.linkedThreads !== undefined;
  const threadSearchQuery =
    isLinkedSearch && currentView === null && !isActionsOnly ? deferredQuery : "";
  const [browseGeneration, setBrowseGeneration] = useState(0);
  const [browseNavigation] = useState(createBrowseNavigationCoordinator);
  const [addProjectEnvironmentId, setAddProjectEnvironmentId] = useState<EnvironmentId | null>(
    () =>
      (props.openIntent?.kind === "add-project" ? props.openIntent.start?.environmentId : null) ??
      null,
  );
  const cloneSourcesOnly =
    props.openIntent?.kind === "add-project" && props.openIntent.start?.step === "clone";
  const [isPickingProjectFolder, setIsPickingProjectFolder] = useState(false);
  const [addProjectCloneFlow, setAddProjectCloneFlow] = useState<AddProjectCloneFlow | null>(null);
  const [newProjectFlow, setNewProjectFlow] = useState<{
    readonly environmentId: EnvironmentId;
    readonly sourcesEnvironmentId: EnvironmentId | null;
  } | null>(null);
  const [newProjectPublishes, setNewProjectPublishes] = useState(false);
  const [newProjectPublishKind, setNewProjectPublishKind] =
    useState<SourceControlProviderKind | null>(null);
  const [isCreatingNewProject, setIsCreatingNewProject] = useState(false);
  // State lags a render behind, so a repeated Enter could start a second create.
  const newProjectSubmittingRef = useRef(false);
  const createNewProject = useNewProject();
  const cloneLookupGeneration = useRef(0);
  const [isRemoteProjectLookingUp, setIsRemoteProjectLookingUp] = useState(false);
  const [isRemoteProjectCloning, setIsRemoteProjectCloning] = useState(false);
  const { environmentLabelById } = useEnvironmentLookups();
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const contextualProjectRef = resolveThreadActionProjectRef({
    activeDraftThread,
    activeThread: activeThread ?? undefined,
    defaultProjectRef,
    handleNewThread,
  });
  const projectPickerEntries = buildSidebarProjectPickerEntries({
    groups: pickableProjectGroups(projectGroups),
    preferredProjectRef: contextualProjectRef,
    preferredEnvironmentId,
  });
  const addProjectEnvironmentInputs = environments.map((environment) => {
    const isPrimary = environment.entry.target._tag === "PrimaryConnectionTarget";
    return {
      environmentId: environment.environmentId,
      label: resolveEnvironmentOptionLabel({
        isPrimary,
        environmentId: environment.environmentId,
        runtimeLabel: environment.label,
      }),
      isPrimary,
      machine: resolveEnvironmentMachineKind(environment.serverConfig),
      isConnected: canCreateProjectInEnvironment(environment.connection.phase),
      status: connectionStatusText(environment.connection),
    };
  });
  const addProjectEnvironmentChoice = buildEnvironmentChoice(
    addProjectEnvironmentInputs,
    preferredEnvironmentId,
  );
  const addProjectEnvironmentOptions = addProjectEnvironmentChoice.options;
  const defaultAddProjectEnvironmentId = addProjectEnvironmentChoice.defaultEnvironmentId;
  const wslAddProjectEnvironmentOption =
    addProjectEnvironmentOptions.find((option) => {
      if (!option.isConnected) {
        return false;
      }
      const environment = environments.find(
        (candidate) => candidate.environmentId === option.environmentId,
      );
      return environment
        ? desktopLocalBackendId(environment.entry.target)?.startsWith("wsl:") === true
        : false;
    }) ?? null;
  const browseEnvironmentId = addProjectEnvironmentId ?? defaultAddProjectEnvironmentId;
  const canCreateProject = useEnvironmentScope(browseEnvironmentId, AuthOrchestrationOperateScope);
  const browseEnvironment =
    environments.find((environment) => environment.environmentId === browseEnvironmentId) ?? null;
  const browseEnvironmentIsDesktopLocal =
    browseEnvironment !== null && isDesktopLocalConnectionTarget(browseEnvironment.entry.target);
  // pickFolder routes desktop-local environments by pool id, not catalog environmentId.
  const browseDesktopInstanceId = (() => {
    if (!browseEnvironmentIsDesktopLocal || browseEnvironment === null) {
      return null;
    }
    const displayUrl = browseEnvironment.displayUrl;
    if (displayUrl === null) {
      return null;
    }
    return (
      desktopLocalBootstraps.find((bootstrap) => bootstrap.httpBaseUrl === displayUrl)?.id ?? null
    );
  })();
  const sourceControlDiscovery = useEnvironmentQuery(
    browseEnvironmentId === null
      ? null
      : sourceControlEnvironment.discovery({
          environmentId: browseEnvironmentId,
          input: {},
        }),
  );
  const browseEnvironmentPlatform = getEnvironmentBrowsePlatform(
    browseEnvironment?.serverConfig?.environment.platform.os,
  );
  const isRemoteProjectCloneFlow = addProjectCloneFlow !== null;
  const isRemoteProjectRepositoryStep = addProjectCloneFlow?.step === "repository";
  const pinnedCloneDirectoryName =
    addProjectCloneFlow?.step === "confirm"
      ? getCloneDirectoryLeafName(
          addProjectCloneFlow.remoteUrl,
          environments.find(
            (candidate) => candidate.environmentId === addProjectCloneFlow.environmentId,
          )?.serverConfig?.settings.ghqCloneLayout === true,
          addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.remoteUrl,
        )
      : "";
  const canBrowsePaths =
    browseEnvironmentId !== null && !isRemoteProjectRepositoryStep && newProjectFlow === null;
  const browsePath = getFilesystemBrowsePath(query, browseEnvironmentPlatform, canBrowsePaths);
  const isBrowsing = browsePath.isBrowsing;
  const browseDirectoryPath = browsePath.directoryPath;
  const paletteMode = getCommandPaletteMode({ currentView, isBrowsing });
  const getAddProjectInitialQueryForEnvironment = (environmentId: EnvironmentId | null): string => {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    const environmentSettings = environment?.serverConfig?.settings ?? null;
    const baseDirectory = environmentSettings?.addProjectBaseDirectory?.trim() ?? "";
    if (baseDirectory.length === 0) {
      return "~/";
    }
    return ensureBrowseDirectoryPath(baseDirectory);
  };

  const { projectByKey } = useProjectLookups();

  const activeThreadKey = activeThread
    ? scopedThreadKey(scopeThreadRef(activeThread.environmentId, activeThread.id))
    : null;
  const activeThreadBookmarkCount = useThreadBookmarkCount(activeThreadKey);
  const previewPanelThreadRef = activeThread
    ? scopeThreadRef(activeThread.environmentId, activeThread.id)
    : activeDraftThread
      ? scopeThreadRef(activeDraftThread.environmentId, activeDraftThread.threadId)
      : null;
  const activeThreadPreviewOpen = useRightPanelStore(
    (state) => selectActiveRightPanel(state.byThreadKey, previewPanelThreadRef) === "preview",
  );
  const activeFileSurface = useRightPanelStore((state) => {
    const surface = selectActiveRightPanelSurface(state.byThreadKey, previewPanelThreadRef);
    return surface?.kind === "file" && surface.attachment === undefined ? surface : null;
  });
  const openForgeLink = useOpenLink(previewPanelThreadRef);
  const canReadDecisions = useEnvironmentScope(
    activeThread?.environmentId ?? null,
    AuthOrchestrationReadScope,
  );
  // Work's Activity and Bitwing tabs read the side panel's thread, the locked one first, else the
  // primary environment.
  const lockedThread = useToolSidebarStore((state) => state.locked);
  const workEnvironmentId = useGlobalViewEnvironmentId(
    resolveSideAreaThread(
      lockedThread,
      activeThread ? scopeThreadRef(activeThread.environmentId, activeThread.id) : null,
    ),
  );
  const canReadWorkActivity = useEnvironmentScope(workEnvironmentId, AuthOrchestrationReadScope);
  const canReadBitwing = useAtomValue(bitwingAvailable(workEnvironmentId));
  const canReadActiveFiles = useEnvironmentScope(
    activeThread?.environmentId ?? null,
    AuthFilesystemReadScope,
  );
  const supportsThreadFind =
    environments.find((environment) => environment.environmentId === activeThread?.environmentId)
      ?.serverConfig?.threadFind === true;
  const currentProjectEnvironmentId =
    activeThread?.environmentId ?? activeDraftThread?.environmentId ?? null;
  const currentProjectId = activeThread?.projectId ?? activeDraftThread?.projectId ?? null;
  const [pickerEnvironmentId, setPickerEnvironmentId] = useState<EnvironmentId | null>(
    currentProjectEnvironmentId ?? defaultProjectRef?.environmentId ?? primaryEnvironmentId,
  );
  const supportsTriage = (environmentId: EnvironmentId | null) =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.environment.capabilities.triage === true;
  const triageEnvironmentId = pickTriageEnvironment({
    onScreen: currentProjectEnvironmentId,
    primary: primaryEnvironmentId,
    connected: environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => environment.environmentId),
    supportsTriage,
  });
  const canTriage =
    useAtomValue(serverEnvironment.prepareTriage.permissionAtom(triageEnvironmentId)) &&
    supportsTriage(triageEnvironmentId);
  const currentProject = resolveCommandPaletteProject(
    projectByKey,
    currentProjectEnvironmentId,
    currentProjectId,
  );
  const settleDelegates = useSettleFinishedDelegates();
  const currentProjectCwd = currentProject?.workspaceRoot ?? null;
  const currentProjectCwdForBrowse =
    browseEnvironmentId && currentProjectEnvironmentId === browseEnvironmentId
      ? currentProjectCwd
      : null;
  const getBrowseCwdForEnvironment = (environmentId: EnvironmentId | null): string | null =>
    environmentId && currentProjectEnvironmentId === environmentId ? currentProjectCwd : null;
  const relativePathNeedsActiveProject =
    isExplicitRelativeProjectPath(query.trim()) && currentProjectCwdForBrowse === null;
  const browseAccess = useFilesystemReadAccess(browseEnvironmentId);
  const hasBrowseTarget =
    isBrowsing &&
    browsePath.directoryPath.length > 0 &&
    browseEnvironmentId !== null &&
    !relativePathNeedsActiveProject;
  const browseQuery = useEnvironmentQuery(
    browseAccess.canReadFiles && hasBrowseTarget
      ? filesystemEnvironment.browse({
          environmentId: browseEnvironmentId,
          input: {
            partialPath: browsePath.directoryPath,
            ...(currentProjectCwdForBrowse ? { cwd: currentProjectCwdForBrowse } : {}),
          },
        })
      : null,
  );
  const browseResult = browseQuery.data;
  const isBrowsePending = hasBrowseTarget && (browseAccess.isPending || browseQuery.isPending);
  const browseAccessError =
    hasBrowseTarget && !browseAccess.isPending && !browseAccess.canReadFiles
      ? (browseAccess.error ?? "This connection cannot browse host folders.")
      : null;
  const browseEntries = browseResult?.entries ?? EMPTY_BROWSE_ENTRIES;
  const { visibleEntries: visibleBrowseEntries, exactEntry: exactBrowseEntry } =
    pinnedCloneDirectoryName
      ? filterPinnedBrowseEntries({
          browseEntries,
          filterQuery: browsePath.filterQuery,
          pinnedDirectoryName: pinnedCloneDirectoryName,
          caseSensitive: !isWindowsPlatform(browseEnvironmentPlatform),
        })
      : filterFilesystemBrowseEntries(browseEntries, browsePath.filterQuery);

  const prefetchBrowsePath = async (
    partialPath: string,
    environmentId: EnvironmentId | null = browseEnvironmentId,
    cwd: string | null = currentProjectCwdForBrowse,
  ): Promise<void> => {
    if (!environmentId) {
      return;
    }
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    if (
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
      !canPreloadBrowsePath(environment?.connection.phase)
    ) {
      return;
    }

    await loadBrowsePath({
      environmentId,
      input: {
        partialPath,
        ...(cwd ? { cwd } : {}),
      },
    });
  };

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- invalidates the browse navigation coordinator and in-flight clone lookups when the palette session unmounts
  useEffect(
    () => () => {
      browseNavigation.invalidate();
      // A replaced or closed session must not report its in-flight lookup.
      cloneLookupGeneration.current += 1;
    },
    [browseNavigation],
  );

  const {
    threadItems: allThreadItems,
    threadMessageItems,
    others: otherProfiles,
    now: searchNow,
    isSearchPending: isThreadSearchPending,
    awaitsHome,
    retrySearchItem,
  } = useCommandPaletteThreadItems({ activeThread: activeThread ?? null, threadSearchQuery });
  const { open: openProfile, profiles } = useProfiles();
  const openedHits = useOpenedHits(deferredQuery);
  // Recent means used recently: written in or opened, whichever is later. The
  // open thread would always lead that list, so it is left out.
  const activeThreadValue = activeThread
    ? `thread:${activeThread.environmentId}:${activeThread.id}`
    : null;
  const recentThreadItems = allThreadItems
    .filter((item) => item.value !== activeThreadValue)
    .toSorted(
      (left, right) =>
        (right.threadSearch ? threadRecentUse(right.threadSearch) : 0) -
        (left.threadSearch ? threadRecentUse(left.threadSearch) : 0),
    )
    .slice(0, RECENT_THREAD_LIMIT);

  const pushPaletteView = useStableCallback((view: CommandPaletteView): void => {
    browseNavigation.invalidate();
    dispatchSearch({ type: "push", view });
    highlightClearedRef.current = true;
    setHighlightedItemValue(null);
  });

  function popView(): void {
    browseNavigation.invalidate();
    setAddProjectCloneFlow(null);
    setNewProjectFlow(null);
    if (viewStack.length <= 1) {
      setAddProjectEnvironmentId(null);
    } else if (newProjectFlow?.sourcesEnvironmentId) {
      setAddProjectEnvironmentId(newProjectFlow.sourcesEnvironmentId);
    }
    dispatchSearch({ type: "back" });
    setHighlightedItemValue(null);
  }

  function handleQueryChange(nextQuery: string, source: EventTarget | null): void {
    browseNavigation.invalidate();
    clearTypedHighlight();
    const resolvedQuery = canBrowsePaths ? resolvePastedPath(query, nextQuery) : nextQuery;
    // A rewritten paste has no matching offsets, so its caret lands at the end.
    if (
      source instanceof HTMLInputElement &&
      resolvedQuery === nextQuery &&
      (canBrowsePaths && isFilesystemBrowseQuery(resolvedQuery, browseEnvironmentPlatform)) !==
        isBrowsing
    ) {
      remountSelectionRef.current = {
        value: resolvedQuery,
        start: source.selectionStart,
        end: source.selectionEnd,
        direction: source.selectionDirection,
      };
    }
    setQuery(resolvedQuery);
    if (nextQuery === "" && currentView?.initialQuery) {
      popView();
    }
  }

  const startAddProjectBrowse = async (
    environmentId: EnvironmentId,
    initialQuery = getAddProjectInitialQueryForEnvironment(environmentId),
  ): Promise<void> => {
    const initialBrowsePath = getBrowseDirectoryPath(initialQuery);
    const browseCwd = getBrowseCwdForEnvironment(environmentId);
    const view: CommandPaletteView = {
      addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
      groups: [],
      initialQuery,
    };

    await browseNavigation.run(
      () =>
        initialBrowsePath.length > 0
          ? prefetchBrowsePath(initialBrowsePath, environmentId, browseCwd)
          : Promise.resolve(),
      () => {
        setAddProjectEnvironmentId(environmentId);
        setAddProjectCloneFlow(null);
        pushPaletteView(view);
      },
    );
  };

  const startAddProjectClone = (
    environmentId: EnvironmentId,
    source: AddProjectRemoteSource,
  ): void => {
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow({ step: "repository", environmentId, source });
    pushPaletteView({
      addonIcon: remoteProjectSourceIcon(source, ADDON_ICON_CLASS),
      groups: [],
      initialQuery: "",
    });
  };

  const newProjectsRootFor = (environmentId: EnvironmentId | null): string | null =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.newProjectsRoot ?? null;

  const offeredProvidersFor = (environmentId: EnvironmentId | null) =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.settings.offeredSourceControlProviders;

  const startNewProject = (
    environmentId: EnvironmentId,
    sourcesEnvironmentId: EnvironmentId | null,
  ): void => {
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow(null);
    setNewProjectFlow({ environmentId, sourcesEnvironmentId });
    setNewProjectPublishes(false);
    setNewProjectPublishKind(null);
    pushPaletteView({
      addonIcon: <FolderGit2Icon className={ADDON_ICON_CLASS} />,
      groups: [],
    });
  };

  const openSourceControlSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/source-control" });
  };

  const buildAddProjectSourceGroups = (
    environmentId: EnvironmentId,
    readinessBySource: AddProjectRemoteSourceReadiness,
  ): CommandPaletteView["groups"] => {
    const sourceItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> =
      cloneSourcesOnly
        ? []
        : [
            {
              kind: "action",
              value: `action:add-project:${environmentId}:local`,
              searchTerms: ["local", "folder", "directory", "browse"],
              title: "Local folder",
              description: "Browse a folder on disk",
              icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
              keepOpen: true,
              run: async () => {
                await startAddProjectBrowse(environmentId);
              },
            },
          ];

    if (!cloneSourcesOnly && newProjectsRootFor(environmentId) !== null) {
      sourceItems.unshift({
        kind: "action",
        value: `action:add-project:${environmentId}:new`,
        searchTerms: ["new project", "create", "empty", "repository", "git init"],
        title: "New project",
        description: "Start a new Git repository from a name",
        icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
        keepOpen: true,
        run: async () => {
          startNewProject(environmentId, environmentId);
        },
      });
    }

    const orderedSources: ReadonlyArray<AddProjectRemoteSource> = [
      "url",
      ...sortAddProjectProviderSources(readinessBySource, offeredProvidersFor(environmentId)),
    ];

    for (const source of orderedSources) {
      const label = addProjectRemoteSourceLabel(source);
      const title = source === "url" ? "Git URL" : `${label} repository`;
      const description =
        source === "url"
          ? "Clone from a remote URL"
          : `Clone ${label} ${addProjectRemoteSourcePathHint(source)}`;
      const readiness = readinessBySource(source);
      const disabledHint = readiness.hint;

      const titleTrailingContent = readiness.ready ? undefined : (
        <span className="ml-auto">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="warning-outline"
                  size="micro"
                  onClick={() => {
                    openSourceControlSettings();
                  }}
                >
                  Setup Required
                </Button>
              }
            />
            <TooltipPopup align="end" side="left">
              {disabledHint ?? "Open Settings -> Source control to configure this provider."}
            </TooltipPopup>
          </Tooltip>
        </span>
      );

      if (!readiness.ready) {
        sourceItems.push({
          kind: "action",
          value: `action:add-project:${environmentId}:${source}:not-ready`,
          searchTerms: ["clone", "remote", "repository", "repo", "git", label, "setup required"],
          title,
          description,
          disabled: true,
          icon: remoteProjectSourceIcon(source, ITEM_ICON_CLASS),
          ...(titleTrailingContent ? { titleTrailingContent } : {}),
          run: async () => {},
        });
        continue;
      }

      sourceItems.push({
        kind: "action",
        value: `action:add-project:${environmentId}:${source}`,
        searchTerms: ["clone", "remote", "repository", "repo", "git", label],
        title,
        description,
        icon: remoteProjectSourceIcon(source, ITEM_ICON_CLASS),
        ...(titleTrailingContent ? { titleTrailingContent } : {}),
        keepOpen: true,
        run: async () => {
          startAddProjectClone(environmentId, source);
        },
      });
    }

    return [{ value: `sources:${environmentId}`, label: "Sources", items: sourceItems }];
  };

  const startAddProjectSourceSelection = (environmentId: EnvironmentId): void => {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    if (!canCreateProjectInEnvironment(environment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Environment unavailable",
          description: `${environment?.label ?? "The selected environment"} is not connected.`,
        }),
      );
      return;
    }
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow(null);
    pushPaletteView({
      addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
      groups: buildAddProjectSourceGroups(
        environmentId,
        buildPaletteRemoteSourceReadiness(
          browseEnvironmentId === environmentId ? sourceControlDiscovery.data : null,
        ),
      ),
    });
  };

  const buildEnvironmentItem = (
    option: AddProjectEnvironmentOption,
    value: string,
    run: (environmentId: EnvironmentId) => void,
  ): CommandPaletteActionItem => ({
    kind: "action",
    value,
    searchTerms: [option.label, option.environmentId, option.isPrimary ? "this device" : ""],
    title: option.label,
    description: [
      option.isPreferred ? "Preferred" : null,
      option.isConnected
        ? option.isPrimary
          ? "This device"
          : option.environmentId
        : option.status,
    ]
      .filter((part) => part !== null)
      .join(" · "),
    disabled: !option.isConnected,
    icon: <EnvironmentMachineIcon kind={option.machine} className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    run: async () => {
      run(option.environmentId);
    },
  });
  const addProjectEnvironmentItems = addProjectEnvironmentOptions.map((option) =>
    buildEnvironmentItem(
      option,
      `action:add-project:environment:${option.environmentId}`,
      startAddProjectSourceSelection,
    ),
  );
  const newProjectEnvironmentOptions = addProjectEnvironmentOptions.filter(
    (option) => option.isConnected && newProjectsRootFor(option.environmentId) !== null,
  );

  const addProjectEnvironmentGroups = [
    {
      value: "environments",
      label: "Environments",
      items: addProjectEnvironmentItems,
    },
  ];
  const openConnectionSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/connections" });
  };
  const addProjectEntry = resolveAddProjectEntry(
    addProjectEnvironmentOptions,
    defaultAddProjectEnvironmentId,
  );

  const openAddProjectFlow = () => {
    switch (addProjectEntry.kind) {
      case "connect-environment":
        openConnectionSettings();
        return;
      case "choose-environment":
        pushPaletteView({
          addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
          groups: addProjectEnvironmentGroups,
        });
        return;
      case "choose-source":
        startAddProjectSourceSelection(addProjectEntry.environmentId);
        return;
    }
  };

  // The view an "Add project" intent opens to follows the environments as they
  // connect, so it resolves here instead of being fixed when the palette opened.
  const addProjectEntryGroups = (): ReadonlyArray<CommandPaletteGroup> => {
    switch (addProjectEntry.kind) {
      case "connect-environment":
        return [
          {
            value: ADD_PROJECT_ENTRY_GROUP,
            label: "",
            items: [
              {
                kind: "action",
                value: "action:add-project:connect-environment",
                searchTerms: ["connect", "environment", "connection", "settings"],
                title: "Connect an environment",
                description: "No connected environment can add a project",
                icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
                keepOpen: true,
                run: async () => {
                  openConnectionSettings();
                },
              },
            ],
          },
        ];
      case "choose-environment":
        return addProjectEnvironmentGroups;
      case "choose-source":
        return buildAddProjectSourceGroups(
          addProjectEntry.environmentId,
          buildPaletteRemoteSourceReadiness(
            browseEnvironmentId === addProjectEntry.environmentId
              ? sourceControlDiscovery.data
              : null,
          ),
        );
    }
  };

  const openNewProjectFlow = () => {
    const firstOption = newProjectEnvironmentOptions[0];
    if (firstOption) startNewProject(firstOption.environmentId, null);
  };

  const actionItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [];

  const initiativesEnabled = useClientSettings((settings) => settings.initiativesEnabled);
  const writableGroupEnvironments = useAtomValue(writableGroupEnvironmentsAtom);
  const everyGroupProjection = useAtomValue(groupProjectionsAtom);
  const groupProjections = groupsIn(everyGroupProjection, openProfile, profiles);
  const dispatchGroup = useGroupMutation();
  const setInitiativeStatus = async (
    environmentId: EnvironmentId,
    groupId: GroupId,
    status: "active" | "done",
  ) => {
    await dispatchGroup({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        commands: [{ type: "group.set-status", groupId, status }],
      },
    });
  };
  const onlyProfileOn = useOnlyProfileOn();
  const targetProject =
    currentProject && onlyProfileOn(currentProject.environmentId) === null
      ? currentProject
      : (projects.find(
          ({ environmentId }) =>
            writableGroupEnvironments.has(environmentId) && onlyProfileOn(environmentId) === null,
        ) ?? currentProject);
  if (targetProject && writableGroupEnvironments.has(targetProject.environmentId)) {
    const kinds = initiativesEnabled ? (["group", "initiative"] as const) : (["group"] as const);
    for (const kind of kinds) {
      actionItems.push({
        kind: "action",
        value: `action:new-${kind}`,
        title: kind === "initiative" ? "New arc" : "New thread folder",
        searchTerms: kind === "initiative" ? ["arc", kind, "create"] : ["folder", kind, "create"],
        icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          props.onCreateGroup({
            kind,
            project: scopeProjectRef(targetProject.environmentId, targetProject.id),
          });
        },
      });
    }
  }
  if (initiativesEnabled) {
    const open = [...groupProjections.values()].flatMap((projection) =>
      projection.groups.filter((group) => group.kind === "initiative" && group.status !== "done"),
    );
    if (open.length > 0) {
      actionItems.push({
        kind: "submenu",
        value: "action:open-initiatives",
        title: "Arcs",
        searchTerms: ["arc", "initiative", "initiatives", "open", "objective"],
        icon: <FolderIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <FolderIcon className={ADDON_ICON_CLASS} />,
        groups: [
          {
            value: "initiatives",
            label: "Arcs",
            items: open.map((group) => ({
              kind: "action" as const,
              value: `action:open-initiative:${group.id}`,
              title: group.name,
              searchTerms: [group.name],
              icon: <FolderIcon className={ITEM_ICON_CLASS} />,
              run: async () => {
                openInitiative(group.homeProject.environmentId, group.id);
              },
            })),
          },
        ],
      });
    }
    const done = [...groupProjections.values()].flatMap((projection) =>
      projection.groups.filter((group) => group.kind === "initiative" && group.status === "done"),
    );
    if (done.length > 0) {
      actionItems.push({
        kind: "submenu",
        value: "action:done-initiatives",
        title: "Done arcs",
        searchTerms: ["arc", "initiative", "initiatives", "done", "reopen"],
        icon: <FolderIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <FolderIcon className={ADDON_ICON_CLASS} />,
        groups: done.map((group) => ({
          value: group.id,
          label: group.name,
          items: [
            {
              kind: "action",
              value: `action:open-done:${group.id}`,
              title: `Open ${group.name}`,
              searchTerms: [group.name],
              icon: <FolderIcon className={ITEM_ICON_CLASS} />,
              run: async () => {
                openInitiative(group.homeProject.environmentId, group.id);
              },
            },
            ...(writableGroupEnvironments.has(group.homeProject.environmentId)
              ? [
                  {
                    kind: "action" as const,
                    value: `action:reopen-initiative:${group.id}`,
                    title: `Reopen ${group.name}`,
                    searchTerms: [group.name],
                    icon: <FolderIcon className={ITEM_ICON_CLASS} />,
                    run: () =>
                      setInitiativeStatus(group.homeProject.environmentId, group.id, "active"),
                  },
                ]
              : []),
          ],
        })),
      });
    }
  }
  const currentInitiative =
    activeInitiative && initiativeEnvironmentId
      ? { environmentId: initiativeEnvironmentId, group: activeInitiative }
      : undefined;
  if (
    initiativesEnabled &&
    currentInitiative &&
    writableGroupEnvironments.has(currentInitiative.environmentId)
  ) {
    const { environmentId, group } = currentInitiative;
    const done = group.status === "done";
    actionItems.push({
      kind: "action",
      value: done ? "action:reopen-current-initiative" : "action:mark-initiative-done",
      title: done ? "Reopen arc" : "Mark arc done",
      searchTerms: [group.name, "arc", "initiative", "status", done ? "reopen" : "done"],
      icon: done ? (
        <RotateCcwIcon className={ITEM_ICON_CLASS} />
      ) : (
        <CheckIcon className={ITEM_ICON_CLASS} />
      ),
      run: async () => {
        if (done || (await confirmCloseArc(environmentId, group.id)))
          await setInitiativeStatus(environmentId, group.id, done ? "active" : "done");
      },
    });
  }
  if (activeThread && writableGroupEnvironments.has(activeThread.environmentId)) {
    const projection = groupProjections.get(activeThread.environmentId);
    const memberships = new Set(
      projection?.memberships
        .filter(
          (member) => member.relation === "member" && member.thread.threadId === activeThread.id,
        )
        .map((member) => member.groupId),
    );
    const choices =
      projection?.groups.filter(
        (group) => isSidebarGroupVisible(group, initiativesEnabled) && !memberships.has(group.id),
      ) ?? [];
    if (choices.length > 0) {
      actionItems.push({
        kind: "submenu",
        value: "action:add-thread-to-group",
        title: initiativesEnabled ? "Add to arc or thread folder" : "Add to thread folder",
        searchTerms: [
          "add thread to group",
          "folder",
          "membership",
          ...(initiativesEnabled ? ["arc", "initiative"] : []),
        ],
        icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups: [
          {
            value: "add-thread-to-group",
            label: initiativesEnabled ? "Arcs and thread folders" : "Thread folders",
            items: choices.map((group) => ({
              kind: "action",
              value: `action:add-thread-to-group:${group.id}`,
              title: group.name,
              searchTerms: [group.name],
              icon: <FolderIcon className={ITEM_ICON_CLASS} />,
              run: async () => {
                await dispatchGroup({
                  environmentId: activeThread.environmentId,
                  input: {
                    commandId: CommandId.make(randomUUID()),
                    commands: [
                      { type: "membership.add", groupId: group.id, threadId: activeThread.id },
                    ],
                  },
                });
              },
            })),
          },
        ],
      });
    }
  }

  if (projects.length > 0) {
    // Without a current project this would repeat New thread's own entry below.
    const activeProjectTitle =
      currentProject === undefined
        ? null
        : (projectPickerEntries.find((entry) => entry.isPreferred)?.group.displayName ??
          currentProject.title);

    if (activeProjectTitle) {
      actionItems.push({
        kind: "action",
        value: "action:new-thread",
        searchTerms: ["new thread", "chat", "create", "draft"],
        title: (
          <>
            New thread in <span className="font-semibold">{activeProjectTitle}</span>
          </>
        ),
        searchTitle: `New thread in ${activeProjectTitle}`,
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        shortcutCommand: "chat.newLocal",
        run: async () => {
          await startNewThreadFromContext({
            activeDraftThread,
            activeThread: activeThread ?? undefined,
            defaultProjectRef,
            handleNewThread,
          });
        },
      });
    }

    actionItems.push({
      kind: "submenu",
      value: "action:new-thread-in",
      searchTerms: ["new thread", "project", "pick", "choose", "select"],
      title: "New thread in...",
      icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
      groups: [{ value: NEW_THREAD_IN_GROUP, label: "Projects", items: [] }],
    });
  }

  if (activeDraftThread) {
    actionItems.push({
      kind: "action",
      value: "action:change-draft-project",
      title: "Change project or folder…",
      searchTerms: ["project", "folder", "machine", "switch", "draft"],
      icon: <FolderIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "projectPicker.open",
      run: async () => {
        openDraftProjectPicker(
          paletteRouteTarget?.kind === "draft" ? paletteRouteTarget.draftId : null,
        );
      },
    });
  }

  if (defaultPlace.kind !== "none") {
    actionItems.push({
      kind: "action",
      value: "action:new-thread-default-place",
      searchTerms: ["new thread", "default folder", "default place", "no project", "chat"],
      title: `New thread in ${defaultPlaceLabel(defaultPlace) ?? "the default place"}`,
      ...(defaultPlace.unavailable === null
        ? {}
        : { description: `Default is unavailable: ${defaultPlace.unavailable}` }),
      icon: <MessageSquareDashedIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.new",
      run: async () => {
        await startDefaultPlace();
      },
    });
  }

  if (triageEnvironmentId !== null && canTriage) {
    actionItems.push({
      kind: "action",
      value: "action:triage",
      searchTerms: ["triage", "bug", "issue", "report", "broken", "debug", "help", "support"],
      title: "Triage an issue",
      description: `An agent investigates a ${APP_BASE_NAME} problem and helps file an issue`,
      icon: <BugIcon className={ITEM_ICON_CLASS} />,
      run: () => startTriage(triageEnvironmentId),
    });
  }

  if (activeThreadKey !== null && supportsThreadFind) {
    actionItems.push({
      kind: "action",
      value: "find-current-thread",
      title: "Find in current thread",
      searchTerms: ["find", "search", "messages", "plans"],
      icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.find",
      run: async () => {
        openThreadFind(activeThreadKey);
      },
    });
  }

  if (activeThreadKey !== null && activeThreadBookmarkCount > 0) {
    for (const direction of ["next", "previous"] as const) {
      actionItems.push({
        kind: "action",
        value: `bookmark-${direction}`,
        title: direction === "next" ? "Next bookmark" : "Previous bookmark",
        searchTerms: ["bookmark", "jump", direction],
        icon: <BookmarkIcon className={ITEM_ICON_CLASS} />,
        shortcutCommand: direction === "next" ? "chat.nextBookmark" : "chat.previousBookmark",
        run: async () => {
          const step = stepThreadBookmark(activeThreadKey, direction);
          if (step) await navigate(bookmarkInPlaceNavigation(step.environmentId, step.bookmark));
        },
      });
    }
  }

  const focusedTerminalFind = previewPanelThreadRef
    ? lastFocusedTerminalFind(previewPanelThreadRef)
    : null;
  if (focusedTerminalFind) {
    actionItems.push({
      kind: "action",
      value: "find-in-terminal",
      title: "Find in terminal",
      searchTerms: ["find", "search", "terminal", "scrollback"],
      icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "terminal.find",
      run: async () => {
        focusedTerminalFind();
      },
    });
  }

  if (activeThreadPreviewOpen && previewBridge) {
    actionItems.push({
      kind: "action",
      value: "find-in-browser-page",
      title: "Find on page in browser",
      searchTerms: ["find", "search", "browser", "preview", "page"],
      icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "preview.find",
      run: async () => {
        dispatchPreviewAction("find");
      },
    });
  }

  const promptLinkTarget = paletteRouteTarget
    ? paletteRouteTarget.kind === "server"
      ? paletteRouteTarget.threadRef
      : paletteRouteTarget.draftId
    : null;
  const promptLinkProjectRef = activeThread ?? activeDraftThread;
  const promptLinkInput =
    promptLinkTarget === null
      ? null
      : {
          target: promptLinkTarget,
          project: projects.find(
            (project) =>
              project.environmentId === promptLinkProjectRef?.environmentId &&
              project.id === promptLinkProjectRef.projectId,
          ),
          providers:
            (promptLinkProjectRef
              ? providersByEnvironment.get(promptLinkProjectRef.environmentId)
              : undefined) ?? [],
          threadModelSelection: activeThread?.modelSelection ?? null,
          threadStarted: threadHasStarted(activeThread),
        };
  const plainPromptLink = promptLinkInput
    ? composerPromptLink({ ...promptLinkInput, withContext: false })
    : null;
  if (promptLinkInput !== null && plainPromptLink !== null) {
    actionItems.push({
      kind: "action",
      value: "action:copy-prompt-link",
      searchTerms: ["copy", "share", "prompt", "link"],
      title: "Copy prompt link",
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      run: () => copyPromptLink(plainPromptLink),
    });
    if (promptLinkRepositoryOf(promptLinkInput.project) !== null) {
      const contextLink = composerPromptLink({ ...promptLinkInput, withContext: true });
      if (contextLink !== null) {
        actionItems.push({
          kind: "action",
          value: "action:copy-prompt-link-with-context",
          searchTerms: ["copy", "share", "prompt", "link", "repository", "model"],
          title: "Copy prompt link with repo and model",
          icon: <LinkIcon className={ITEM_ICON_CLASS} />,
          run: () => copyPromptLink(contextLink),
        });
      }
    }
  }

  if (activeThreadReferenceCopyTarget !== null) {
    actionItems.push({
      kind: "action",
      value: "action:copy-thread-reference",
      searchTerms:
        activeThreadReferenceCopyTarget.kind === "pull-request"
          ? ["copy", "pull request", "link", "reference"]
          : ["copy", "thread", "thread id", "reference"],
      title:
        activeThreadReferenceCopyTarget.kind === "pull-request" ? "Copy PR link" : "Copy thread",
      description: activeThreadReferenceCopyTarget.description,
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "thread.copyReference",
      run: copyActiveThreadReference,
    });
  }

  if (
    activeThread !== null &&
    threadPullRequestLinkMode(activeThreadServerConfig?.environment.capabilities) !== "unsupported"
  ) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:link-pull-request",
      searchTerms: ["link", "pull request", "pr", "attach", "stack"],
      title: "Link pull request to thread",
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        openLinkPullRequestDialog(threadRef);
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:open-thread-pull-requests",
      searchTerms: ["pull requests", "linked", "stack", "prs"],
      title: "Show linked pull requests",
      disabled: visibleThreadPullRequests(activeThread.pullRequests).length === 0,
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore.getState().open(threadRef, "pull-requests");
      },
    });
  }

  const activeFileRoot = activeThread
    ? (activeThread.worktreePath ??
      projectByKey.get(`${activeThread.environmentId}:${activeThread.projectId}`)?.workspaceRoot)
    : undefined;
  if (activeThread !== null && activeFileSurface !== null && activeFileRoot) {
    const environmentId = activeThread.environmentId;
    const project = projectByKey.get(`${environmentId}:${activeThread.projectId}`);
    const preflight = fileLinkPreflight({
      canReadFiles: canReadActiveFiles,
      identity: project?.repositoryIdentity,
    });
    const forge = preflight.forge;
    const path = activeFileSurface.relativePath;
    const line = activeFileSurface.revealLine ?? undefined;
    const endLine = activeFileSurface.revealEndLine;
    actionItems.push({
      kind: "action",
      value: "action:open-file-on-forge",
      searchTerms: ["open", "file", "source", "remote", "browser", forge],
      title: `Open current file on ${forge}`,
      description: preflight.disabledReason ?? activeFileSurface.relativePath,
      disabled: preflight.disabledReason !== null,
      icon: <ExternalLinkIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const result = await loadFileLink({
          environmentId,
          input: {
            cwd: activeFileRoot,
            path,
            ...(line === undefined ? {} : { line }),
            ...(endLine === undefined ? {} : { endLine }),
          },
        });
        const [action] = resolveFileRemoteActions(
          result._tag === "Success"
            ? { status: "ready", link: result.value }
            : { status: "failed" },
        );
        if (action?.url == null) throw new Error(action?.disabledReason ?? "No link for this file");
        await openForgeLink(action.url);
      },
    });
  }

  if (activeInitiative && initiativeEnvironmentId) {
    for (const add of [false, true]) {
      if (add && (!leadInitiative || !canEditGoals)) continue;
      actionItems.push({
        kind: "action",
        value: add ? "action:add-goal" : "action:open-initiative",
        title: add ? "Add goal" : "Open arc",
        searchTerms: [activeInitiative.name, "arc", "initiative", "goal"],
        icon: <FolderIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          openInitiative(initiativeEnvironmentId, activeInitiative.id, { add });
        },
      });
    }
  }

  if (activeThread !== null) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:change-thread-folder",
      title: "Change folder…",
      searchTerms: ["folder", "directory", "move", "cwd", "location"],
      icon: <FolderIcon className={ITEM_ICON_CLASS} />,
      disabled: !canChangeActiveThreadFolder,
      run: async () => {
        openChangeThreadFolder(threadRef);
      },
    });
  }

  if (
    activeThread !== null &&
    canHaveDelegates(activeThread) &&
    readCanSettleDelegates(activeThread.environmentId)
  ) {
    const thread = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:settle-finished-delegates",
      title: "Settle finished delegates in this thread",
      icon: <CircleCheckIcon className={ITEM_ICON_CLASS} />,
      searchTerms: ["bulk settle", "helpers", "subagents"],
      run: () => settleDelegates([thread], "thread"),
    });
  }

  if (currentProject) {
    const targets = projectSettleTargets(
      [scopeProjectRef(currentProject.environmentId, currentProject.id)],
      readThreadShells(),
      readCanSettleDelegates,
    );
    if (targets.length > 0) {
      actionItems.push({
        kind: "action",
        value: "action:settle-project-finished-delegates",
        title: "Settle finished delegates in this project",
        icon: <CircleCheckIcon className={ITEM_ICON_CLASS} />,
        searchTerms: ["bulk settle", "helpers", "subagents", currentProject.title],
        run: () => settleDelegates(targets, "project"),
      });
    }
  }

  if (activeThread && activeThread.archivedAt === null && canHandoffActiveThread) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:handoff-thread",
      title: "Continue on another machine…",
      icon: <ArrowRightIcon className={ITEM_ICON_CLASS} />,
      searchTerms: ["handoff", "move", "machine", "transfer"],
      run: async () => {
        openThreadHandoff(threadRef);
      },
    });
  }

  if (activeThread !== null) {
    const thread = activeThread;
    actionItems.push({
      kind: "action",
      value: "action:restart-agent-session",
      searchTerms: ["restart", "reset", "reload", "agent", "session", "skills", "plugins", "mcp"],
      title: "Restart agent session",
      icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const { environmentId } = thread;
        if (thread.runtime !== null) {
          const stopped = await stopThreadSession({
            environmentId,
            input: { threadId: thread.id },
          });
          if (stopped._tag === "Failure") throw squashAtomCommandFailure(stopped);
        }
        toastManager.add({
          type: "success",
          title: "Agent session will restart",
          description: "Your next message starts a fresh session.",
        });
        const project = projectByKey.get(`${environmentId}:${thread.projectId}`);
        if (!project) return;
        const refreshed = await refreshProviders({
          environmentId,
          input: {
            instanceId: thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
            cwd: thread.worktreePath ?? project.workspaceRoot,
            fresh: true,
          },
        });
        if (refreshed._tag === "Failure") throw squashAtomCommandFailure(refreshed);
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:search",
    searchTerms: ["search", "threads", "context", "messages", "projects", "files"],
    title: "Search threads, projects and files",
    icon: <FileSearchIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "search.toggle",
    keepOpen: true,
    run: async () => {
      openCommandPalette({ query: "" });
    },
  });

  actionItems.push({
    kind: "action",
    value: "action:open-file-picker",
    searchTerms: ["go to file", "open file", "file picker", "find file", "quick open"],
    title: "Go to file",
    icon: <FileSearchIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    shortcutCommand: "filePicker.toggle",
    run: async () => {
      openChildSearch("files", { query, linkedThreadSearch });
    },
  });

  actionItems.push({
    kind: "action",
    value: "action:search-project-contents",
    searchTerms: ["search project", "find in files", "grep", "content search", "text search"],
    title: "Search project contents",
    icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    shortcutCommand: "projectSearch.toggle",
    run: async () => {
      openChildSearch("content", { query, linkedThreadSearch });
    },
  });

  if (newProjectEnvironmentOptions.length > 0) {
    actionItems.push({
      kind: "action",
      value: "action:new-project",
      searchTerms: ["new project", "create project", "empty", "repository", "repo", "git init"],
      title: "New project",
      icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
      keepOpen: true,
      run: async () => {
        openNewProjectFlow();
      },
    });
  }

  const addProjectAction: CommandPaletteActionItem = {
    kind: "action",
    value: "action:add-project",
    searchTerms: [
      "add project",
      "folder",
      "directory",
      "browse",
      "clone",
      "remote",
      "repository",
      "repo",
      "git",
      ...sourceControlClients.definitions.flatMap((definition) =>
        definition.pickerLabel
          .toLowerCase()
          .split(/[^a-z0-9]+/u)
          .filter(Boolean),
      ),
      "url",
      "environment",
    ],
    title: "Add project",
    icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    run: async () => {
      openAddProjectFlow();
    },
  };
  actionItems.push(addProjectAction);

  if (wslAddProjectEnvironmentOption) {
    actionItems.push({
      kind: "action",
      value: "action:add-project:wsl-folder",
      searchTerms: ["add project", "open", "wsl", "linux", "folder", "directory"],
      title: "Open WSL folder",
      description: wslAddProjectEnvironmentOption.label,
      icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
      keepOpen: true,
      run: async () => {
        await startAddProjectBrowse(wslAddProjectEnvironmentOption.environmentId);
      },
    });
  }

  actionItems.push(changeThemeItem);
  actionItems.push(changeAppearanceItem);

  actionItems.push(themeEditorItem);

  if (environments.some((environment) => environment.serverConfig !== null)) {
    actionItems.push({
      kind: "action",
      value: "action:pull-requests",
      searchTerms: [
        ...new Set(
          sourceControlClients.definitions.flatMap((definition) => {
            const shortLabel = definition.changeRequest.shortLabel.toLowerCase();
            return [
              definition.changeRequest.plural,
              `${shortLabel}s`,
              shortLabel,
              ...definition.label.toLowerCase().split(/[^a-z0-9]+/u),
            ].filter(Boolean);
          }),
        ),
        "review",
        "merge",
        "branch",
      ],
      title: "Pull requests",
      icon: <PullRequestGlyph.pullRequest className={ITEM_ICON_CLASS} />,
      run: async () => {
        useToolSidebarStore.getState().dispatch({
          type: "show",
          view: "work-map",
          section: "work-map:pull-requests",
        });
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:usage",
    searchTerms: ["usage", "use", "tokens", "cost", "spend", "limits", "stats", "analytics"],
    title: "Open usage",
    icon: <ChartNoAxesColumnIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "usage.open",
    run: async () => {
      await navigate({ to: "/usage" });
    },
  });

  const work = viewDefinition("work-map");
  actionItems.push({
    kind: "action",
    value: "action:work",
    title: "Work",
    searchTerms: ["work map", "environments", "xwing", "stages", "gates"],
    icon: <work.icon className={ITEM_ICON_CLASS} />,
    run: async () => {
      useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map" });
    },
  });
  actionItems.push({
    kind: "action",
    value: "action:workmap",
    title: "Workmap",
    searchTerms: ["workmap", "map", "arcs", "initiatives", "lanes", "canvas", "stalled", "work"],
    icon: <work.icon className={ITEM_ICON_CLASS} />,
    run: async () => {
      useToolSidebarStore
        .getState()
        .dispatch({ type: "show", view: "work-map", section: "work-map:workmap" });
    },
  });
  if (activeThread && canOpenThreadInWorkmap(activeThread)) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:workmap-thread",
      title: "Open in Workmap",
      searchTerms: ["workmap", "map", "locate", "current thread", "arc", "initiative"],
      icon: <work.icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openThreadInWorkmap(threadRef);
      },
    });
  }
  if (canReadWorkActivity) {
    actionItems.push({
      kind: "action",
      value: "action:work-activity",
      title: "Activity",
      searchTerms: ["runs", "timeline", "work"],
      icon: <work.icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useToolSidebarStore.getState().dispatch({
          type: "show",
          view: "work-map",
          section: "work-map:activity",
        });
      },
    });
  }

  if (canReadBitwing) {
    actionItems.push({
      kind: "action",
      value: "action:work-bitwing",
      title: "Bitwing",
      searchTerms: ["tickets", "groups", "ledger", "work"],
      icon: <work.icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useToolSidebarStore.getState().dispatch({
          type: "show",
          view: "work-map",
          section: "work-map:bitwing",
        });
      },
    });
  }

  if (window.matchMedia("(min-width: 768px)").matches)
    actionItems.push({
      kind: "action",
      value: "action:tool-sidebar",
      title: "Toggle side panel",
      searchTerms: ["calendar", "status", "details", "right", "sidebar", "panel", "tools", "views"],
      icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "toolSidebar.toggle",
      run: async () => {
        toggleSideArea();
      },
    });

  actionItems.push({
    kind: "action",
    value: "action:reload-app",
    title: "Reload App",
    searchTerms: ["reload", "refresh", "app"],
    icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
    run: async () => window.location.reload(),
  });

  if (activeThread) actionItems.push(...tilePaletteItems(ITEM_ICON_CLASS));
  if (activeThread || activeDraftThread)
    actionItems.push(...tileLayoutPaletteItems(ITEM_ICON_CLASS, tileLayouts, hasLayoutProject));
  actionItems.push({
    kind: "action",
    value: "action:manage-tile-layouts",
    title: "Manage Tile Layouts",
    searchTerms: ["tile", "layout", "rename", "delete", "settings"],
    icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate(TILE_LAYOUTS_SETTINGS_TARGET);
    },
  });

  for (const direction of [1, -1] as const) {
    const title = direction === 1 ? "Focus Next Workspace Area" : "Focus Previous Workspace Area";
    actionItems.push({
      kind: "action",
      value: `action:workspace-focus:${direction}`,
      title,
      searchTerms: [title, "accessibility", "navigation", "focus", "F6"],
      icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: direction === 1 ? "workspace.focusNext" : "workspace.focusPrevious",
      run: async () => {
        queueWorkspaceFocusFromPalette(direction);
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:setup",
    searchTerms: [
      "import",
      "projects",
      "conversations",
      "sessions",
      "claude",
      "codex",
      "terminal",
      "wezterm",
      "history",
      "setup",
      "welcome",
      "onboarding",
      "wsl",
    ],
    title: "Import conversations",
    icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/welcome" });
    },
  });

  if (
    activeThread !== null &&
    activeThreadServerConfig?.environment.capabilities.workspaceVersion === 2
  ) {
    actionItems.push({
      kind: "action",
      value: "action:reviews",
      title: "Open documents",
      searchTerms: ["artifacts", "library", "workspace", "reviews", "questions", "reminders"],
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useThreadContextSidebarStore.getState().show("links", { section: "links:artifacts" });
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:notes",
      title: "Open notes",
      searchTerms: ["notes", "markdown", "personal notes"],
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore
          .getState()
          .open(scopeThreadRef(activeThread.environmentId, activeThread.id), "notes");
      },
    });
  }

  if (
    trackDraftTarget !== null &&
    trackDraftEnvironmentId !== null &&
    waitingCardsEnvironmentIds.includes(trackDraftEnvironmentId) &&
    canAnswer
  ) {
    actionItems.push({
      kind: "action",
      value: "action:track-answer",
      title: "Track the answer to this message",
      searchTerms: ["track", "answer", "question"],
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      checked: tracking.track,
      disabled: !canToggleTracking,
      keepOpen: true,
      shortcutCommand: "composer.trackAnswer",
      titleTrailingContent: (
        <span className="text-muted-foreground">{tracking.track ? "On" : "Off"}</span>
      ),
      run: async () => toggleTrackAnswer(trackDraftTarget),
    });
  }
  if (
    activeThread !== null &&
    activeThreadServerConfig?.environment.capabilities.scheduledMessages === true &&
    hasMenuAction("composer.sendLater")
  ) {
    actionItems.push({
      kind: "action",
      value: "action:send-later",
      title: "Send later",
      searchTerms: ["schedule", "message", "later", "delay"],
      icon: <CalendarClockIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "composer.sendLater",
      run: async () => dispatchMenuAction("composer.sendLater"),
    });
  }
  if (
    activeThread !== null &&
    activeThreadServerConfig?.environment.capabilities.threadAskSeveral === true &&
    readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)
  ) {
    actionItems.push({
      kind: "action",
      value: "action:message-several-threads",
      title: "Message several threads…",
      searchTerms: ["ask", "broadcast", "send", "replies", "selected"],
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const collector = scopeThreadRef(activeThread.environmentId, activeThread.id);
        const shells = readThreadShells();
        const { selectedThreadKeys } = useThreadSelectionStore.getState();
        const selected = shells.filter((thread) =>
          selectedThreadKeys.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
        );
        const picked = selected.length > 0;
        openAskThreads({
          collector,
          picked,
          threads: picked
            ? selected
            : shells.filter(
                (thread) =>
                  thread.environmentId === collector.environmentId && askEffect(thread) !== "wakes",
              ),
        });
      },
    });
  }
  if (activeThread !== null && waitingCardsEnvironmentIds.includes(activeThread.environmentId)) {
    actionItems.push({
      kind: "action",
      value: "action:show-tracked-answers",
      title: "Show tracked answers",
      searchTerms: ["history", "checklist", "answers"],
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const ref = scopeThreadRef(activeThread.environmentId, activeThread.id);
        openTrackedAnswersSection(ref);
      },
    });
  }

  if (
    activeThread !== null &&
    hasLiveQuestions(activeThread.waiting, activeThread.waitingCounts) &&
    waitingCardsEnvironmentIds.includes(activeThread.environmentId)
  ) {
    actionItems.push({
      kind: "action",
      value: "action:questions",
      title: "Open Collaboration on this thread's questions",
      searchTerms: ["collaboration", "waiting", "questions", "answers", "agent questions"],
      icon: <HourglassIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openWaitingTile(scopeThreadRef(activeThread.environmentId, activeThread.id));
      },
    });
  }

  if (activeThread !== null) {
    const library = viewDefinition("links");
    actionItems.push({
      kind: "action",
      value: "action:library",
      title: "Open Library",
      searchTerms: [
        "library",
        "links",
        "artifacts",
        "tickets",
        "pull requests",
        "files",
        "documents",
        "related threads",
      ],
      icon: <library.icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useThreadContextSidebarStore.getState().show("links");
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:library-everything",
      title: "Find something an agent made",
      searchTerms: ["library", "search", "artifacts", "pictures", "pages", "files", "links"],
      icon: <library.icon className={ITEM_ICON_CLASS} />,
      run: async () => openLibrarySearch(),
    });
    actionItems.push({
      kind: "action",
      value: "action:thread-context",
      title: "Show thread views",
      searchTerms: [
        "thread tools",
        "side panel",
        "list",
        "library",
        "artifacts",
        "marks",
        "related threads",
        "details",
        "context",
      ],
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const { threadView } = useToolSidebarStore.getState();
        useThreadContextSidebarStore.getState().show(threadView);
      },
    });
  }

  const sortSidebar = sidebarSort();
  if (sortSidebar !== null) {
    for (const scope of ["threads", "everything"] as const) {
      actionItems.push({
        kind: "action",
        value: `action:sort-${scope}-by-recency`,
        title: `Sort ${scope} by recency`,
        searchTerms: ["thread list", "sidebar", "order", "reorder", "recent", "latest"],
        icon: <ArrowDownWideNarrowIcon className={ITEM_ICON_CLASS} />,
        run: async () => sortSidebar(scope),
      });
    }
  }

  if (activeThread !== null && canReadDecisions) {
    actionItems.push({
      kind: "action",
      value: "action:decisions",
      title: "Open this thread's overrides",
      searchTerms: [
        "context",
        "overrides",
        "exceptions",
        "temporary",
        "instructions",
        "decisions",
        "standing instructions",
        "thread record",
        "in force",
        "withdraw",
        "decision history",
        "new thread",
        "compaction",
        "drafts",
      ],
      icon: <ScaleIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openThreadInstructions(scopeThreadRef(activeThread.environmentId, activeThread.id));
      },
    });
  }

  if (
    activeThread !== null &&
    activeThreadServerConfig?.environment.capabilities.xwingEnvironments === true
  ) {
    actionItems.push({
      kind: "action",
      value: "action:development-environments",
      title: "Open development environments",
      searchTerms: ["xwing", "environments", "development environments", "checkouts", "apps"],
      icon: <BoxesIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useThreadContextSidebarStore.getState().show("work-map", {
          thread: scopeThreadRef(activeThread.environmentId, activeThread.id),
          section: "work-map:map",
        });
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:pair-device",
    title: PAIR_ACTION_LABEL,
    searchTerms: ["pair", "phone", "tablet", "qr", "qr code", "mobile", "connect", "remote access"],
    icon: <QrCodeIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      openConnectWizard();
      await navigate({ to: "/settings/connections" });
    },
  });

  actionItems.push(...profilePaletteItems(ITEM_ICON_CLASS));

  actionItems.push({
    kind: "action",
    value: "action:next-waiting",
    title: "Go to next thread that needs you",
    searchTerms: ["next", "waiting", "needs you", "approval", "question", "task", "inbox"],
    icon: <HourglassIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "waiting.next",
    run: async () => {
      if (!goToNextWaiting()) openWaitingView();
    },
  });

  if (waitingOnYouVisible) {
    actionItems.push({
      kind: "action",
      value: "action:waiting-on-you",
      title: "Open Collaboration",
      searchTerms: [
        "collaboration",
        "waiting",
        "waiting on you",
        "questions",
        "tasks",
        "notifications",
        "alerts",
      ],
      icon: <HourglassIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "waiting.show",
      run: async () => {
        if (!openWaitingList()) openWaitingView();
      },
    });
  }
  if (
    environments.find((environment) => environment.environmentId === primaryEnvironmentId)
      ?.serverConfig?.environment.capabilities.calendarSubscriptions === true
  ) {
    actionItems.push(
      {
        kind: "action",
        value: "action:calendar",
        title: "Open calendar",
        searchTerms: ["calendar", "agenda", "events", "schedule", "today", "meetings"],
        icon: <CalendarDaysIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" });
        },
      },
      {
        kind: "action",
        value: "action:calendar-add",
        title: "Add calendar subscription",
        searchTerms: [
          "calendar",
          "subscribe",
          "ical",
          "ics",
          "webcal",
          "google",
          "outlook",
          "icloud",
        ],
        icon: <CalendarPlusIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          await navigate({ to: "/settings/calendar", search: { add: true } });
        },
      },
    );
  }
  const feed = viewDefinition("inbox");
  actionItems.push({
    kind: "action",
    value: "action:inbox",
    title: "Open Channels",
    searchTerms: ["feed", "inbox", "notifications", "alerts", "snoozed", "dismissed"],
    icon: <feed.icon className={ITEM_ICON_CLASS} />,
    run: async () => {
      openChannels();
    },
  });
  for (const entry of channels) {
    const ChannelIcon = entry.channel.kind === "alerts" ? BellIcon : HashIcon;
    actionItems.push({
      kind: "action",
      value: `action:channel:${entry.key}`,
      title: `Open channel: ${entry.label}`,
      searchTerms: ["channels", entry.channel.slug],
      icon: <ChannelIcon className={ITEM_ICON_CLASS} />,
      run: async () => openChannels(entry.key),
    });
    if (!mutableEnvironments.has(entry.environmentId)) continue;
    const { now, lengths, keepsBanner } = readMuteMenu([entry]);
    const MuteIcon = now.id === "unmute" ? BellIcon : BellOffIcon;
    const muteItem = {
      searchTerms: ["channels", "mute", "notifications", entry.channel.slug],
      ...(keepsBanner ? { description: STILL_IN_BANNER } : {}),
    };
    actionItems.push({
      ...muteItem,
      kind: "action",
      value: `action:channel-mute:${entry.key}`,
      title: `${now.label}: ${entry.label}`,
      icon: <MuteIcon className={ITEM_ICON_CLASS} />,
      run: () => muteChannel([entry], now.id),
    });
    if (lengths.length > 0)
      actionItems.push({
        ...muteItem,
        kind: "submenu",
        value: `action:channel-mute-for:${entry.key}`,
        title: `Mute for…: ${entry.label}`,
        icon: <ClockIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <ClockIcon className={ADDON_ICON_CLASS} />,
        groups: [
          {
            value: "lengths",
            label: `Mute ${entry.label} for`,
            items: lengths.map(({ id, label }) => ({
              kind: "action" as const,
              value: `action:channel-mute-for:${entry.key}:${id}`,
              title: label,
              searchTerms: [],
              icon: <ClockIcon className={ITEM_ICON_CLASS} />,
              run: () => muteChannel([entry], id),
            })),
          },
        ],
      });
  }

  actionItems.push({
    kind: "action",
    value: "action:automations",
    title: "Open automations",
    searchTerms: ["automations", "scheduled tasks", "schedules", "runs", "webhooks", "triggers"],
    icon: <ZapIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      useThreadContextSidebarStore
        .getState()
        .show(
          "automations",
          activeThread
            ? { thread: scopeThreadRef(activeThread.environmentId, activeThread.id) }
            : {},
        );
    },
  });

  actionItems.push({
    kind: "action",
    value: "action:scripts",
    title: "Open scripts",
    searchTerms: ["scripts", "run", "shell", "files", "output"],
    icon: <ScrollTextIcon className={ITEM_ICON_CLASS} />,
    run: async () => useThreadContextSidebarStore.getState().show("scripts"),
  });

  for (const link of linksNeedingRenewal) {
    actionItems.push({
      kind: "action",
      value: `action:renew-link:${link.from}:${link.to}`,
      searchTerms: ["renew", "link", "expired", "environment", link.fromLabel, link.toLabel],
      title:
        link.lacksFullAccessTo.length === 0
          ? `Renew ${link.fromLabel}'s link to ${link.toLabel}`
          : `View ${link.fromLabel}'s link to ${link.toLabel}`,
      description: [
        link.refused ? `${link.toLabel} refused it` : "Expired",
        ...(link.lacksFullAccessTo.length === 0
          ? []
          : [`renew from a device with full access to ${link.lacksFullAccessTo.join(" and ")}`]),
      ].join(" · "),
      icon: <Link2OffIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/connections" });
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:settings",
    searchTerms: ["settings", "preferences", "configuration", "keybindings"],
    title: "Open settings",
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/settings" });
    },
  });

  // Every group, so an archived project's thread still opens its own settings.
  const currentProjectGroup =
    (contextualProjectRef
      ? projectGroups.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === contextualProjectRef.environmentId &&
              ref.projectId === contextualProjectRef.projectId,
          ),
        )
      : null) ?? null;
  if (currentProjectGroup && canPinProjectGroup(currentProjectGroup)) {
    actionItems.push({
      kind: "action",
      value: "action:project-pin",
      searchTerms: ["pin", "unpin", "project", "favorite"],
      title: currentProjectGroup.pinned ? "Unpin project" : "Pin project",
      description: currentProjectGroup.displayName,
      icon: currentProjectGroup.pinned ? (
        <PinOffIcon className={ITEM_ICON_CLASS} />
      ) : (
        <PinIcon className={ITEM_ICON_CLASS} />
      ),
      run: async () => toggleProjectGroupPin(currentProjectGroup),
    });
  }
  const contextualProjectGroup = currentProjectGroup ?? projectGroups[0] ?? null;
  if (contextualProjectGroup) {
    actionItems.push({
      kind: "action",
      value: "action:project-settings",
      searchTerms: [
        "project",
        "settings",
        "name",
        "icon",
        "scripts",
        "model",
        "workspace",
        "grouping",
        "checkout",
        "remove",
        "weave.json",
      ],
      title: "Project settings",
      description: contextualProjectGroup.displayName,
      icon: <FolderIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/projects/$projectKey",
          params: { projectKey: contextualProjectGroup.projectKey },
        });
      },
    });
  }

  const rootGroups = buildRootGroups({
    actionItems,
    recentThreadItems: isLinkedSearch ? recentThreadItems : [],
  });
  const sourceSelectionViewValue =
    addProjectEnvironmentId === null ? null : `sources:${addProjectEnvironmentId}`;
  const activeGroups =
    addProjectEnvironmentId !== null &&
    currentView !== null &&
    currentView.groups[0]?.value === sourceSelectionViewValue
      ? buildAddProjectSourceGroups(
          addProjectEnvironmentId,
          buildPaletteRemoteSourceReadiness(sourceControlDiscovery.data),
        )
      : currentView?.groups[0]?.value === ADD_PROJECT_ENTRY_GROUP
        ? addProjectEntryGroups()
        : currentView?.groups[0]?.value === "themes"
          ? changeThemeItem.groups
          : currentView?.groups[0]?.value === "appearance"
            ? changeAppearanceItem.groups
            : (currentView?.groups ?? rootGroups);

  const isLinkedThreadSearch =
    linkedThreadSearch?.linkedThreads !== undefined && deferredQuery === linkedThreadSearch.query;
  const linkedItems =
    isLinkedThreadSearch && linkedThreadSearch?.linkedThreads
      ? buildLinkedThreadActionItems({
          ...linkedThreadSearch.linkedThreads,
          threads: visibleLinkedThreads(
            linkedThreadSearch.linkedThreads.threads,
            linkedThreadSearch.linkedThreads.environmentId,
            linkedThreadRefs,
            hiddenKeys,
            hidingAnywhere,
          ),
          query: linkedThreadSearch.query,
          icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
          runThread: async (thread) => {
            await navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
            });
          },
        })
      : [];
  const filteredGroups = filterCommandPaletteGroups({
    activeGroups,
    query: deferredQuery,
    isInSubmenu: currentView !== null,
    ...(deferredQuery.trim().length > 0
      ? {
          allOptions: {
            rootGroups,
            nestedItems: buildNestedSearchItems(actionItems, deferredQuery),
          },
        }
      : {}),
    projectSearchItems: [],
    settingsSearchItems,
    threadSearchItems: isLinkedThreadSearch
      ? linkedItems.filter(({ threadRef }) => !threadRef || !livesElsewhere(threadRef))
      : isLinkedSearch
        ? allThreadItems
        : [],
    threadMessageItems: isLinkedThreadSearch ? [] : threadMessageItems,
    now: searchNow,
  });

  const hasThreadHits = filteredGroups.some(
    ({ value }) => value === "threads-search" || value === "threads-messages",
  );
  const otherHits =
    currentView !== null ||
    !isLinkedSearch ||
    deferredQuery.trim().length === 0 ||
    deferredQuery.startsWith(">")
      ? []
      : otherProfiles.map(({ profile, threadItems, threadMessageItems }) => ({
          profile,
          hits: filterCommandPaletteGroups({
            activeGroups: [],
            query: deferredQuery,
            isInSubmenu: false,
            projectSearchItems: [],
            threadSearchItems: isLinkedThreadSearch
              ? linkedItems.filter(
                  ({ threadRef }) => threadRef && profileElsewhere(threadRef)?.id === profile.id,
                )
              : threadItems,
            threadMessageItems: isLinkedThreadSearch ? [] : threadMessageItems,
            now: searchNow,
          }).flatMap(({ items }) => items),
        }));
  // A pull request's threads came with it, so nothing is left to look for.
  const awaitsHits = isThreadSearchPending && !isLinkedThreadSearch;
  const shownHits = useOtherHits(
    deferredQuery,
    { isPending: awaitsHits, awaitsHome },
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
      nothingIn: hasThreadHits || awaitsHits ? null : openProfile,
    }),
  );

  const handleAddProjectForEnvironment = async (input: {
    readonly environmentId: EnvironmentId;
    readonly rawCwd: string;
    readonly platform: string;
    readonly currentProjectCwd: string | null;
  }) => {
    const environment = environments.find(
      (candidate) => candidate.environmentId === input.environmentId,
    );
    if (!canCreateProjectInEnvironment(environment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Environment unavailable",
          description: `${environment?.label ?? "The selected environment"} is not connected.`,
        }),
      );
      return;
    }
    const rawCwd = input.rawCwd;

    if (isUnsupportedWindowsProjectPath(rawCwd.trim(), input.platform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to add project",
          description: "Windows-style paths are only supported on Windows.",
        }),
      );
      return;
    }

    if (isExplicitRelativeProjectPath(rawCwd.trim()) && !input.currentProjectCwd) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to add project",
          description: "Relative paths require an active project.",
        }),
      );
      return;
    }

    const cwd = resolveProjectPathForDispatch(rawCwd, input.currentProjectCwd);
    if (cwd.length === 0) return;

    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === input.environmentId),
      cwd,
    );
    if (existing) {
      // Adding an archived project's folder again brings the project back.
      if (existing.archivedAt != null) {
        void updateProject({
          environmentId: existing.environmentId,
          input: { projectId: existing.id, archived: false },
        }).then((result) => reportProjectFailure("Failed to unarchive project", result));
      }
      const latestThread = getLatestThreadForProject(
        threads.filter((thread) => thread.environmentId === existing.environmentId),
        existing.id,
        clientSettings.sidebarThreadSortOrder,
      );
      if (!onProjectReady && latestThread && latestThread.settledOverride !== "settled") {
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(latestThread.environmentId, latestThread.id),
          ),
        });
      } else {
        const existingRef = scopeProjectRef(existing.environmentId, existing.id);
        const navigationResult = await settlePromise(() =>
          onProjectReady ? onProjectReady(existingRef) : handleNewThread(existingRef),
        );
        if (navigationResult._tag === "Failure") {
          const error = squashAtomCommandFailure(navigationResult);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to open project",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
          return;
        }
      }
      setOpen(false);
      return;
    }

    if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Cannot add project",
          description: "This connection cannot add projects.",
        }),
      );
      return;
    }
    const projectId = newProjectId();
    const createResult = await createProject({
      environmentId: input.environmentId,
      input: {
        projectId,
        title: isForNewThreads ? SCRATCH_PROJECT_DEFAULT_TITLE : inferProjectTitleFromPath(cwd),
        workspaceRoot: cwd,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    if (createResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(createResult)) {
        const error = squashAtomCommandFailure(createResult);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: isForNewThreads ? "Could not use this folder" : "Failed to add project",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
      return;
    }

    const createdRef = scopeProjectRef(input.environmentId, projectId);
    const navigationResult = await settlePromise(() =>
      onProjectReady ? onProjectReady(createdRef) : handleNewThread(createdRef),
    );
    if (navigationResult._tag === "Failure") {
      const error = squashAtomCommandFailure(navigationResult);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to add project",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
      return;
    }
    setOpen(false);
  };

  const handleAddProject = async (rawCwd: string) => {
    if (!browseEnvironmentId) return;
    await handleAddProjectForEnvironment({
      environmentId: browseEnvironmentId,
      rawCwd,
      platform: browseEnvironmentPlatform,
      currentProjectCwd: currentProjectCwdForBrowse,
    });
  };

  const newProjectPublishTargets =
    newProjectFlow === null
      ? []
      : getNewProjectPublishTargets(
          sourceControlDiscovery.data ?? null,
          offeredProvidersFor(newProjectFlow.environmentId),
        );
  const newProjectPublishTarget = getNewProjectPublishTarget(
    newProjectPublishTargets,
    newProjectPublishKind,
  );
  const newProjectName = query.trim();
  // A path as a name would become one long folder name, so it goes to the folder browser instead.
  const newProjectNameIsPath =
    newProjectFlow !== null && isFilesystemBrowseQuery(newProjectName, browseEnvironmentPlatform);
  const canSubmitNewProject =
    newProjectFlow !== null &&
    newProjectName.length > 0 &&
    !isCreatingNewProject &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase);

  async function submitNewProject(): Promise<void> {
    if (newProjectFlow === null || !canSubmitNewProject || newProjectSubmittingRef.current) {
      return;
    }
    if (newProjectNameIsPath) {
      popView();
      await startAddProjectBrowse(newProjectFlow.environmentId, newProjectName);
      return;
    }
    newProjectSubmittingRef.current = true;
    setIsCreatingNewProject(true);
    const created = await settlePromise(() =>
      createNewProject({
        environmentId: newProjectFlow.environmentId,
        name: newProjectName,
        publishTo: newProjectPublishes ? newProjectPublishTarget : null,
      }),
    );
    newProjectSubmittingRef.current = false;
    setIsCreatingNewProject(false);
    if (created._tag === "Failure") throw squashAtomCommandFailure(created);
    if (created.value) setOpen(false);
  }

  function getDefaultCloneDestination(
    environmentId: EnvironmentId,
    remoteUrl: string,
    repository?: string,
  ): string {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    return getCloneDestinationPath(
      getAddProjectInitialQueryForEnvironment(environmentId),
      getCloneDirectoryPath(
        remoteUrl,
        environment?.serverConfig?.settings.ghqCloneLayout === true,
        repository,
      ),
    );
  }

  async function submitAddProjectCloneFlow(destinationPathInput?: string): Promise<void> {
    if (!addProjectCloneFlow) {
      return;
    }
    if (!canCreateProjectInEnvironment(browseEnvironment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Environment unavailable",
          description: `${browseEnvironment?.label ?? "The selected environment"} is not connected.`,
        }),
      );
      return;
    }

    if (addProjectCloneFlow.step === "repository") {
      const rawRepository = query.trim();
      if (rawRepository.length === 0 || isRemoteProjectLookingUp) {
        return;
      }

      const incompleteOwnerMessage = githubIncompleteOwnerRepositoryMessage(
        addProjectCloneFlow.source,
        rawRepository,
      );
      if (incompleteOwnerMessage) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Repository name incomplete",
            description: incompleteOwnerMessage,
          }),
        );
        return;
      }

      const provider = addProjectRemoteSourceProvider(addProjectCloneFlow.source);
      if (!provider) {
        const remoteUrl = normalizePastedCloneUrl(rawRepository);
        const destinationPath = getDefaultCloneDestination(
          addProjectCloneFlow.environmentId,
          remoteUrl,
        );
        setAddProjectCloneFlow({
          step: "confirm",
          environmentId: addProjectCloneFlow.environmentId,
          source: addProjectCloneFlow.source,
          repositoryInput: rawRepository,
          repository: null,
          remoteUrl,
        });
        setHighlightedItemValue(null);
        setQuery(destinationPath);
        setBrowseGeneration((generation) => generation + 1);
        return;
      }

      setIsRemoteProjectLookingUp(true);
      const lookupGeneration = ++cloneLookupGeneration.current;
      const lookupResult = await lookupRepository({
        environmentId: addProjectCloneFlow.environmentId,
        input: {
          provider,
          repository: rawRepository,
        },
      });
      if (lookupGeneration !== cloneLookupGeneration.current) return;
      setIsRemoteProjectLookingUp(false);
      if (lookupResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(lookupResult)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Repository lookup failed",
              description: errorMessage(squashAtomCommandFailure(lookupResult)),
            }),
          );
        }
        return;
      }
      const repository = lookupResult.value;
      const remoteUrl = getDefaultCloneUrl(repository);
      const destinationPath = getDefaultCloneDestination(
        addProjectCloneFlow.environmentId,
        remoteUrl,
        repository.nameWithOwner,
      );
      setAddProjectCloneFlow({
        step: "confirm",
        environmentId: addProjectCloneFlow.environmentId,
        source: addProjectCloneFlow.source,
        repositoryInput: rawRepository,
        repository,
        remoteUrl,
      });
      setHighlightedItemValue(null);
      setQuery(destinationPath);
      setBrowseGeneration((generation) => generation + 1);
      return;
    }

    const rawDestination = (destinationPathInput ?? query).trim();
    if (
      !readEnvironmentScope(addProjectCloneFlow.environmentId, AuthSourceControlWriteScope) ||
      !readEnvironmentScope(addProjectCloneFlow.environmentId, AuthOrchestrationOperateScope)
    ) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Clone unavailable",
          description: "This connection needs permission to write source control and add projects.",
        }),
      );
      return;
    }
    if (rawDestination.length === 0 || isRemoteProjectCloning) return;

    if (isUnsupportedWindowsProjectPath(rawDestination, browseEnvironmentPlatform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Clone failed",
          description: "Windows-style paths are only supported on Windows.",
        }),
      );
      return;
    }

    if (isExplicitRelativeProjectPath(rawDestination) && !currentProjectCwdForBrowse) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Clone failed",
          description: "Relative paths require an active project.",
        }),
      );
      return;
    }

    const destinationPath = resolveProjectPathForDispatch(
      rawDestination,
      currentProjectCwdForBrowse,
    );
    if (destinationPath.length === 0) {
      return;
    }

    setIsRemoteProjectCloning(true);
    const startResult = await startProjectClone({
      environmentId: addProjectCloneFlow.environmentId,
      input: {
        projectId: newProjectId(),
        title: inferProjectTitleFromPath(destinationPath),
        // oxlint-disable-next-line react/purity -- runs in an event handler (oxc#27309)
        createdAt: new Date().toISOString(),
        remoteUrl: addProjectCloneFlow.remoteUrl,
        destinationPath,
      },
    });
    setIsRemoteProjectCloning(false);
    if (startResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(startResult)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Clone failed",
            description: errorMessage(squashAtomCommandFailure(startResult)),
          }),
        );
      }
      return;
    }
    setOpen(false);
    void suggestAppAccessForRemote(
      addProjectCloneFlow.environmentId,
      addProjectCloneFlow.remoteUrl,
    );
    const projectRef = scopeProjectRef(
      addProjectCloneFlow.environmentId,
      startResult.value.projectId,
    );
    await waitForProject(projectRef, 3_000).catch(() => null);
    const navigationResult = await settlePromise(() =>
      onProjectReady ? onProjectReady(projectRef) : handleNewThread(projectRef),
    );
    if (navigationResult._tag === "Failure") {
      const error = squashAtomCommandFailure(navigationResult);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to open project",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    }
  }

  const browseTo = async (name: string): Promise<void> => {
    const nextQuery = pinnedCloneDirectoryName
      ? getCloneDestinationBrowsePath({
          browseDirectoryPath: browsePath.directoryPath,
          selectedDirectoryName: name,
          cloneDirectoryName: pinnedCloneDirectoryName,
          caseSensitive: !isWindowsPlatform(browseEnvironmentPlatform),
        })
      : appendBrowsePathSegment(query, name);
    await browseNavigation.run(
      () => prefetchBrowsePath(getBrowseDirectoryPath(nextQuery)),
      () => {
        setHighlightedItemValue(null);
        setQuery(nextQuery);
        setBrowseGeneration((generation) => generation + 1);
      },
    );
  };

  const browseUp = async (): Promise<void> => {
    const parentPath = browsePath.parentPath;
    if (parentPath === null) {
      return;
    }

    const nextQuery = getCloneDestinationPath(parentPath, pinnedCloneDirectoryName);
    await browseNavigation.run(
      () => prefetchBrowsePath(parentPath),
      () => {
        setHighlightedItemValue(null);
        setQuery(nextQuery);
        setBrowseGeneration((generation) => generation + 1);
      },
    );
  };

  const resolvedAddProjectPath = hasTrailingPathSeparator(query)
    ? (browseResult?.parentPath ?? query.trim())
    : (exactBrowseEntry?.fullPath ?? query.trim());

  const canBrowseUp = !relativePathNeedsActiveProject && browsePath.canBrowseUp;

  const browseGroups = buildBrowseGroups({
    label: isForNewThreads ? "Folders" : "Directories",
    browseEntries: visibleBrowseEntries,
    browseQuery: query,
    canBrowseUp,
    upIcon: <CornerLeftUpIcon className={ITEM_ICON_CLASS} />,
    directoryIcon: <FolderIcon className={ITEM_ICON_CLASS} />,
    browseUp,
    browseTo,
  });
  const cloneDestinationBrowseGroups = browseGroups.map((group) =>
    group.value === "directories" ? { ...group, label: "Select where to clone" } : group,
  );

  const newProjectsRoot = newProjectFlow ? newProjectsRootFor(newProjectFlow.environmentId) : null;
  const newProjectPathPreview =
    newProjectsRoot === null || newProjectNameIsPath
      ? null
      : getNewProjectPathPreview(newProjectsRoot, newProjectName);
  const newProjectPublishToggleValue = "new-project:publish";
  const showExistingProjectSources = (environmentId: EnvironmentId) => {
    const sourcesEnvironmentId = newProjectFlow?.sourcesEnvironmentId ?? null;
    if (sourcesEnvironmentId === environmentId) {
      popView();
      return;
    }
    if (sourcesEnvironmentId !== null) {
      dispatchSearch({ type: "back" });
    }
    popView();
    startAddProjectSourceSelection(environmentId);
  };
  const switchNewProjectEnvironment = (environmentId: EnvironmentId) => {
    setNewProjectFlow((flow) => (flow === null ? flow : { ...flow, environmentId }));
    setAddProjectEnvironmentId(environmentId);
  };
  const selectedNewProjectEnvironment =
    newProjectFlow === null
      ? undefined
      : newProjectEnvironmentOptions.find(
          (option) => option.environmentId === newProjectFlow.environmentId,
        );
  const showNewProjectMachines =
    newProjectFlow !== null &&
    (newProjectEnvironmentOptions.length > 1 ||
      (selectedNewProjectEnvironment === undefined && newProjectEnvironmentOptions.length > 0));
  const newProjectEnvironmentLabel = showNewProjectMachines
    ? (selectedNewProjectEnvironment?.label ??
      environmentLabelById.get(newProjectFlow.environmentId) ??
      null)
    : null;
  const newProjectMachineGroup: CommandPaletteView["groups"][number] | null =
    !showNewProjectMachines || newProjectFlow === null
      ? null
      : {
          value: "new-project-machines",
          label: "Environments",
          items: newProjectEnvironmentOptions.map((option) => ({
            ...buildEnvironmentItem(
              option,
              `new-project:environment:${option.environmentId}`,
              switchNewProjectEnvironment,
            ),
            ...(isCreatingNewProject ? { disabled: true } : {}),
            ...(option.environmentId === newProjectFlow.environmentId
              ? {
                  titleTrailingContent: (
                    <CheckIcon className="ms-auto size-4 shrink-0 text-muted-foreground/70" />
                  ),
                }
              : {}),
          })),
        };
  const newProjectExistingGroup: CommandPaletteView["groups"][number] | null =
    newProjectFlow === null
      ? null
      : {
          value: "new-project-existing",
          label: "",
          items: [
            {
              kind: "action",
              value: "new-project:existing",
              searchTerms: [],
              title: "Add existing project",
              description: "Open a folder or clone a repository",
              icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
              titleTrailingContent: (
                <ChevronRightIcon className="-me-0.5 ms-auto size-4 shrink-0 text-muted-foreground/70" />
              ),
              keepOpen: true,
              run: async () => {
                showExistingProjectSources(newProjectFlow.environmentId);
              },
            },
          ],
        };
  const newProjectOptionGroups: CommandPaletteView["groups"] =
    newProjectPublishTarget === null || newProjectPathPreview === null
      ? []
      : [
          {
            value: "new-project-options",
            label: "Options",
            items: [
              {
                kind: "action",
                value: newProjectPublishToggleValue,
                searchTerms: [],
                title:
                  newProjectPublishTargets.length > 1
                    ? "Create private repository"
                    : `Create private repository on ${newProjectPublishTarget.definition.label}`,
                description:
                  newProjectName.length > 0
                    ? getNewProjectRepository(newProjectPublishTarget, newProjectPathPreview)
                    : (newProjectPublishTarget.owner ??
                      `Your ${newProjectPublishTarget.definition.label} account`),
                icon: sourceControlHostIcon(newProjectPublishTarget.definition, ITEM_ICON_CLASS),
                titleTrailingContent: (
                  <span className="ms-auto flex items-center gap-2">
                    {newProjectPublishTargets.length > 1 ? (
                      <NewProjectPublishHostPicker
                        disabled={isCreatingNewProject}
                        targets={newProjectPublishTargets}
                        value={newProjectPublishTarget.definition.kind}
                        onValueChange={setNewProjectPublishKind}
                      />
                    ) : null}
                    <span className="pointer-events-none flex">
                      <Checkbox checked={newProjectPublishes} tabIndex={-1} aria-hidden />
                    </span>
                  </span>
                ),
                ...(isCreatingNewProject ? { disabled: true } : {}),
                keepOpen: true,
                checked: newProjectPublishes,
                run: async () => {
                  setNewProjectPublishes((publishes) => !publishes);
                },
              },
            ],
          },
        ];

  let displayedGroups: CommandPaletteView["groups"] =
    retrySearchItem !== null && currentView === null && !isLinkedThreadSearch
      ? [
          ...filteredGroups,
          ...otherHitsGroups,
          { value: "thread-search-retry", label: "", items: [retrySearchItem] },
        ]
      : [...filteredGroups, ...otherHitsGroups];
  if (newProjectFlow !== null) {
    displayedGroups = [
      ...(newProjectMachineGroup ? [newProjectMachineGroup] : []),
      ...newProjectOptionGroups,
      ...(newProjectExistingGroup ? [newProjectExistingGroup] : []),
    ];
  } else if (addProjectCloneFlow?.step === "repository") {
    displayedGroups = [];
  } else if (addProjectCloneFlow?.step === "confirm") {
    displayedGroups = relativePathNeedsActiveProject ? [] : cloneDestinationBrowseGroups;
  } else if (isBrowsing) {
    displayedGroups = relativePathNeedsActiveProject ? [] : browseGroups;
  }
  const resultRows = buildCommandPaletteRows(displayedGroups);
  const autoHighlightsFirstRow =
    !isBrowsing && !isRemoteProjectCloneFlow && newProjectFlow === null;
  /** The row that Enter runs until another one is chosen, so it is marked from the start. */
  const firstItemValue = autoHighlightsFirstRow ? (resultRows.itemValues[0] ?? null) : null;

  const inputPlaceholder =
    newProjectFlow !== null
      ? "Project name"
      : (remoteProjectInputPlaceholder(addProjectCloneFlow) ??
        getCommandPaletteInputPlaceholder(paletteMode));
  const isSubmenu = paletteMode === "submenu" || paletteMode === "submenu-browse";
  const hasHighlightedBrowseItem = highlightedItemValue?.startsWith("browse:") ?? false;
  const canWriteSourceControl = useEnvironmentScope(
    addProjectCloneFlow?.environmentId ?? null,
    AuthSourceControlWriteScope,
  );
  const canCreateClonedProject = useEnvironmentScope(
    addProjectCloneFlow?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const canCloneProject = canWriteSourceControl && canCreateClonedProject;
  const isCloneDestinationStep = addProjectCloneFlow?.step === "confirm";
  const canSubmitBrowsePath =
    isBrowsing &&
    !relativePathNeedsActiveProject &&
    canCreateProject &&
    (!isCloneDestinationStep || canCloneProject) &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase);
  const willCreateProjectPath =
    canSubmitBrowsePath &&
    !isBrowsePending &&
    browseAccessError === null &&
    query.trim().length > 0 &&
    !hasHighlightedBrowseItem &&
    (hasTrailingPathSeparator(query) ? !browseResult : exactBrowseEntry === null);
  const useMetaForMod = isMacPlatform(navigator.platform);
  const submitModifierLabel = useMetaForMod ? "\u2318" : "Ctrl";
  const submitActionLabel = isCloneDestinationStep
    ? willCreateProjectPath
      ? "Create & Clone"
      : "Clone"
    : isForNewThreads
      ? willCreateProjectPath
        ? "Create this folder"
        : "Use this folder"
      : willCreateProjectPath
        ? "Create & Add"
        : "Add";
  const addShortcutLabel = hasHighlightedBrowseItem ? `${submitModifierLabel} Enter` : "Enter";
  const hasHighlightedNewProjectItem = newProjectFlow !== null && highlightedItemValue !== null;
  const createShortcutLabel = hasHighlightedNewProjectItem
    ? `${submitModifierLabel} Enter`
    : "Enter";
  const remoteProjectButtonLabel = addProjectCloneFlow
    ? addProjectCloneFlow.source === "url"
      ? "Continue"
      : "Lookup"
    : null;
  const isRemoteProjectPending = isRemoteProjectLookingUp || isRemoteProjectCloning;
  const canSubmitRemoteProjectFlow =
    addProjectCloneFlow?.step === "repository" &&
    query.trim().length > 0 &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase) &&
    !isRemoteProjectPending;
  const fileManagerName = getLocalFileManagerName(navigator.platform);
  const canOpenProjectFromFileManager =
    isBrowsing &&
    browseEnvironmentId !== null &&
    (browseEnvironmentId === primaryEnvironmentId ||
      (browseEnvironmentIsDesktopLocal && browseDesktopInstanceId !== null)) &&
    typeof window !== "undefined" &&
    window.desktopBridge !== undefined;
  const fileManagerInitialPath = (() => {
    if (!canOpenProjectFromFileManager) {
      return undefined;
    }

    const trimmedQuery = query.trim();
    if (trimmedQuery.length === 0) {
      return undefined;
    }

    const initialPath = hasTrailingPathSeparator(query)
      ? (browseResult?.parentPath ?? trimmedQuery)
      : browseDirectoryPath || trimmedQuery;

    const resolvedPath = resolveProjectPathForDispatch(initialPath, currentProjectCwdForBrowse);
    return resolvedPath.length > 0 ? resolvedPath : undefined;
  })();

  function isPrimaryModifierPressed(event: KeyboardEvent<HTMLInputElement>): boolean {
    return useMetaForMod ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      // Confirming an IME candidate must not submit a path or select a row.
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: { modelPickerOpen: false, editableFocus: true },
    });
    if (command === "thread.pin") {
      const highlightedItem = findHighlightedCommandPaletteItem(
        displayedGroups,
        highlightedItemValue ?? firstItemValue,
      );
      if (highlightedItem?.kind === "action" && highlightedItem.pin) {
        event.preventDefault();
        event.stopPropagation();
        highlightedItem.pin.toggle();
        return;
      }
    }
    // Global new-thread handlers ignore shortcuts while the palette is open.
    const isJump = threadJumpIndexFromCommand(command ?? "") !== null;
    const isNewThread =
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      (command === "chat.new" || command === "chat.newLocal");
    const matchingItem =
      isJump || isNewThread
        ? displayedGroups
            .flatMap((group) => group.items)
            .find((item) => item.shortcutCommand === command)
        : undefined;
    if (isJump || matchingItem) {
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      event.stopPropagation();
      if (matchingItem) {
        executeItem(matchingItem);
      }
      return;
    }
    if (command === "thread.copyReference") {
      event.preventDefault();
      event.stopPropagation();
      if (activeThreadReferenceCopyTarget === null) return;
      setOpen(false);
      void copyActiveThreadReference();
      return;
    }
    // ChatView ignores shortcuts while the palette is open, so intercept find here.
    if (command === "chat.find" && activeThreadKey !== null && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      if (supportsThreadFind) openThreadFind(activeThreadKey);
      else
        toastManager.add({
          id: "thread-find-unavailable",
          title: "Thread search is unavailable on this server.",
          description: "Update the server to enable it.",
        });
      return;
    }

    if (addProjectCloneFlow?.step === "repository" && event.key === "Enter") {
      event.preventDefault();
      void submitAddProjectCloneFlow();
      return;
    }

    if (
      newProjectFlow !== null &&
      event.key === "Enter" &&
      (!hasHighlightedNewProjectItem || isPrimaryModifierPressed(event)) &&
      // Enter that confirms an IME composition is part of typing the name.
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      // Base UI would otherwise also click the highlighted row.
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      void submitNewProject();
      return;
    }

    const shouldSubmitBrowsePath =
      canSubmitBrowsePath &&
      event.key === "Enter" &&
      (!hasHighlightedBrowseItem || isPrimaryModifierPressed(event));

    if (shouldSubmitBrowsePath) {
      event.preventDefault();
      if (isCloneDestinationStep) {
        void submitAddProjectCloneFlow(resolvedAddProjectPath);
      } else {
        void handleAddProject(resolvedAddProjectPath);
      }
      return;
    }

    if (event.key === "Backspace" && query === "" && isSubmenu) {
      event.preventDefault();
      popView();
      return;
    }

    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;

    if (event.key === "Tab" && isBrowsing && !relativePathNeedsActiveProject) {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      if (highlightedItemValue === "browse:up") {
        void browseUp();
        return;
      }
      const highlightedEntry = visibleBrowseEntries.find(
        (entry) => `browse:${entry.fullPath}` === highlightedItemValue,
      );
      const completion = highlightedEntry
        ? { name: highlightedEntry.name, isComplete: true }
        : getFilesystemBrowseTabCompletion(visibleBrowseEntries, browsePath.filterQuery);
      if (completion?.isComplete) {
        void browseTo(completion.name);
      } else if (completion && !pinnedCloneDirectoryName) {
        setHighlightedItemValue(null);
        setQuery(`${getBrowseDirectoryPath(query)}${completion.name}`);
      }
      return;
    }

    // An arrow counts from the rows for the text in the field, not from those of an earlier text.
    if (
      (event.key === "ArrowDown" || event.key === "ArrowUp") &&
      autoHighlightsFirstRow &&
      deferredQuery !== query
    )
      flushSync(() => setEnteredQuery(query));

    // Virtualization may unmount the highlighted row; handle Enter directly instead of Base UI's click.
    if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      if (autoHighlightsFirstRow && deferredQuery !== query) {
        // The list still shows what an earlier text found, so its rows are not what Enter means.
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        event.preventDefault();
        event.stopPropagation();
        flushSync(() => setEnteredQuery(query));
        runFirstMatch();
        return;
      }
      const highlightedItem =
        findHighlightedCommandPaletteItem(displayedGroups, highlightedItemValue) ??
        findHighlightedCommandPaletteItem(displayedGroups, firstItemValue);
      if (highlightedItem) {
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        event.preventDefault();
        event.stopPropagation();
        executeItem(highlightedItem);
      }
    }
  }

  function executeItem(item: CommandPaletteActionItem | CommandPaletteSubmenuItem): void {
    if (item.disabled) {
      return;
    }

    if (item.kind === "submenu") {
      pushPaletteView(item);
      return;
    }

    if (!item.keepOpen) {
      setOpen(false);
    }

    void item.run().catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to run command",
          description: error instanceof Error ? error.message : "An unexpected error occurred.",
        }),
      );
    });
  }

  const runFirstMatch = useStableCallback(() => {
    const match = findHighlightedCommandPaletteItem(
      displayedGroups,
      resultRows.itemValues[0] ?? null,
    );
    if (match) executeItem(match);
  });

  const handleOpenProjectFromFileManager = async () => {
    if (!canOpenProjectFromFileManager || isPickingProjectFolder) {
      return;
    }
    const api = readLocalApi();
    if (!api) {
      return;
    }

    setIsPickingProjectFolder(true);
    let pickedPath: string | null = null;
    let desktopWslState: DesktopWslState | null = null;
    try {
      desktopWslState =
        browseEnvironmentId === primaryEnvironmentId && browseEnvironmentPlatform === "Linux"
          ? ((await window.desktopBridge?.getWslState().catch(() => null)) ?? null)
          : null;
      // WSL-only primaries need their pool id from desktop settings; the native picker converts WSL UNC
      // paths.
      const pickerTargetEnvironmentId = resolveProjectPickerTarget({
        browseEnvironmentId,
        primaryEnvironmentId,
        desktopInstanceId: browseDesktopInstanceId,
        wslConfiguration: desktopWslState,
      });
      const pickerOptions = {
        ...(fileManagerInitialPath ? { initialPath: fileManagerInitialPath } : {}),
        ...(pickerTargetEnvironmentId ? { targetEnvironmentId: pickerTargetEnvironmentId } : {}),
      };
      pickedPath = await api.dialogs.pickFolder(
        Object.keys(pickerOptions).length > 0 ? pickerOptions : undefined,
      );
    } catch {
      setIsPickingProjectFolder(false);
      return;
    }
    setIsPickingProjectFolder(false);
    if (!pickedPath) {
      return;
    }
    if (parseWslUncPath(pickedPath)) {
      if (desktopWslState === null) {
        desktopWslState = (await window.desktopBridge?.getWslState().catch(() => null)) ?? null;
      }
      let primaryRunningDistro: string | null = null;
      try {
        primaryRunningDistro =
          window.desktopBridge
            ?.getLocalEnvironmentBootstraps()
            .find((bootstrap) => bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID)?.runningDistro ??
          null;
      } catch {}
      const selection = resolveWslProjectSelection(
        pickedPath,
        applyWslEnvironmentConfiguration(
          environments.flatMap((environment) => {
            const backendId = desktopLocalBackendId(environment.entry.target);
            if (!backendId) {
              return [];
            }

            const bootstrap = desktopLocalBootstraps.find(
              (candidate) => candidate.httpBaseUrl === environment.displayUrl,
            );
            const runningDistro = bootstrap?.runningDistro ?? null;
            return [{ environmentId: environment.environmentId, backendId, runningDistro }];
          }),
          primaryEnvironmentId,
          desktopWslState ?? null,
          primaryRunningDistro,
        ),
      );
      if (!selection) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not add WSL project",
            description: "Start the matching WSL backend, then choose the folder again.",
          }),
        );
        return;
      }
      if (addProjectCloneFlow?.step === "confirm") {
        if (selection.environmentId !== addProjectCloneFlow.environmentId) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Clone failed",
              description: "Choose a folder in the environment the repository is cloned into.",
            }),
          );
          return;
        }
        await submitAddProjectCloneFlow(
          getCloneDestinationForPickedFolder({
            pickedPath: selection.linuxPath,
            cloneDirectoryName: pinnedCloneDirectoryName,
            caseSensitive: true,
          }),
        );
        return;
      }
      await handleAddProjectForEnvironment({
        environmentId: selection.environmentId,
        rawCwd: selection.linuxPath,
        platform: "Linux",
        currentProjectCwd: null,
      });
      return;
    }
    if (addProjectCloneFlow?.step === "confirm") {
      await submitAddProjectCloneFlow(
        getCloneDestinationForPickedFolder({
          pickedPath,
          cloneDirectoryName: pinnedCloneDirectoryName,
          caseSensitive: !isWindowsPlatform(browseEnvironmentPlatform),
        }),
      );
      return;
    }
    await handleAddProject(pickedPath);
  };

  const submitButtonId = useId();
  const browseSubmitLabel =
    isCloneDestinationStep && !canCloneProject
      ? "This connection needs permission to write source control and add projects."
      : canCreateProject
        ? `${submitActionLabel} (${addShortcutLabel})`
        : "This connection cannot add projects.";
  const newProjectActionLabel = newProjectNameIsPath ? "Open folder" : "Create";
  const newProjectSubmitLabel =
    isCreatingNewProject && !newProjectNameIsPath ? "Creating" : newProjectActionLabel;
  const newProjectSubmitHint = `${newProjectActionLabel} (${createShortcutLabel})`;
  const inputAccessory =
    newProjectFlow !== null ? (
      <CommandPaletteSubmitButton
        id={submitButtonId}
        label={newProjectSubmitLabel}
        shortcutLabel={createShortcutLabel}
        ariaLabel={newProjectSubmitHint}
        tooltip={newProjectSubmitHint}
        disabled={!canSubmitNewProject}
        onSubmit={() => {
          void submitNewProject();
        }}
      />
    ) : addProjectCloneFlow?.step === "repository" ? (
      <CommandPaletteSubmitButton
        id={submitButtonId}
        label={isRemoteProjectPending ? "Working" : remoteProjectButtonLabel}
        shortcutLabel="Enter"
        ariaLabel={`${remoteProjectButtonLabel ?? "Continue"} (Enter)`}
        tooltip={`${remoteProjectButtonLabel ?? "Continue"} (Enter)`}
        disabled={!canSubmitRemoteProjectFlow}
        onSubmit={() => {
          void submitAddProjectCloneFlow();
        }}
      />
    ) : isBrowsing ? (
      <CommandPaletteSubmitButton
        id={submitButtonId}
        label={isCloneDestinationStep && isRemoteProjectPending ? "Cloning" : submitActionLabel}
        shortcutLabel={addShortcutLabel}
        ariaLabel={browseSubmitLabel}
        tooltip={browseSubmitLabel}
        disabled={
          !canCreateProject ||
          !canCreateProjectInEnvironment(browseEnvironment?.connection.phase) ||
          relativePathNeedsActiveProject ||
          (isCloneDestinationStep && (!canCloneProject || isRemoteProjectPending))
        }
        onSubmit={() => {
          if (relativePathNeedsActiveProject) {
            return;
          }
          if (isCloneDestinationStep) {
            void submitAddProjectCloneFlow(resolvedAddProjectPath);
          } else {
            void handleAddProject(resolvedAddProjectPath);
          }
        }}
      />
    ) : null;

  const footerActionLabel =
    newProjectFlow !== null
      ? highlightedItemValue === null
        ? newProjectActionLabel
        : highlightedItemValue === newProjectPublishToggleValue
          ? "Toggle"
          : "Select"
      : addProjectCloneFlow?.step === "repository"
        ? (remoteProjectButtonLabel ?? "Continue")
        : !canSubmitBrowsePath || hasHighlightedBrowseItem
          ? "Select"
          : undefined;

  const footerTrailing = canOpenProjectFromFileManager ? (
    <CommandFooterAction
      disabled={isPickingProjectFolder}
      onClick={() => {
        void handleOpenProjectFromFileManager();
      }}
    >
      {`Open in ${fileManagerName}`}
    </CommandFooterAction>
  ) : isThreadSearchPending && !isLinkedThreadSearch && !isBrowsing ? (
    // In the footer, so the list keeps its height while message results may
    // still arrive below it.
    <span className="text-muted-foreground text-xs">Searching messages…</span>
  ) : null;

  function addProjectFromPicker(step: "folder" | "clone", environmentId: EnvironmentId) {
    openCommandPalette({
      open: "add-project",
      addProjectStart:
        step === "folder"
          ? {
              step,
              environmentId,
              query: getAddProjectInitialQueryForEnvironment(environmentId),
            }
          : { step, environmentId },
      onProjectReady: async (projectRef) => {
        await handleNewThread(projectRef);
      },
    });
  }

  if (currentView?.groups[0]?.value === NEW_THREAD_IN_GROUP) {
    return (
      <DraftProjectPicker
        inline
        onBack={popView}
        activeProjectRef={
          currentProjectEnvironmentId && currentProjectId
            ? scopeProjectRef(currentProjectEnvironmentId, currentProjectId)
            : defaultProjectRef
        }
        environmentId={pickerEnvironmentId}
        currentEnvironmentId={currentProjectEnvironmentId}
        defaultFolderLabel={scratchWorkspaceLabelFor}
        onStartWithoutProject={(environmentId) => void startScratchThread(environmentId)}
        label="New thread"
        truncateStart={false}
        onEnvironmentChange={setPickerEnvironmentId}
        onClose={() => setOpen(false)}
        onSelect={(project) => {
          void handleNewThread(scopeProjectRef(project.environmentId, project.id)).catch(
            (error: unknown) => {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Failed to open project",
                  description: error instanceof Error ? error.message : "An error occurred.",
                }),
              );
            },
          );
        }}
        onAddProject={addProjectFromPicker}
      />
    );
  }

  return (
    <CommandPaletteContent
      key={`${viewStack.length}-${browseGeneration}-${isBrowsing}-${newProjectFlow ? "new-project" : (addProjectCloneFlow?.step ?? "none")}`}
      aria-label="Command palette"
      autoHighlight={autoHighlightsFirstRow ? "always" : false}
      footerActionLabel={footerActionLabel}
      footerTrailing={footerTrailing}
      inputAccessory={inputAccessory}
      inputProps={{
        className: hasHighlightedNewProjectItem
          ? "*:data-[slot=autocomplete-input]:pe-38!"
          : addProjectCloneFlow?.step === "repository" || newProjectFlow !== null
            ? "*:data-[slot=autocomplete-input]:pe-32!"
            : isBrowsing
              ? browseInputEndPaddingClass({
                  willCreateProjectPath,
                  hasHighlightedBrowseItem,
                  isForNewThreads,
                })
              : undefined,
        placeholder: inputPlaceholder,
        "aria-describedby": inputAccessory ? submitButtonId : undefined,
        ...(isSubmenu
          ? {
              startAddon: (
                <button
                  type="button"
                  className="flex cursor-pointer items-center"
                  aria-label="Back"
                  onClick={popView}
                >
                  <ArrowLeftIcon />
                </button>
              ),
            }
          : isBrowsing
            ? { startAddon: <FolderPlusIcon /> }
            : {}),
        onKeyDown: handleKeyDown,
      }}
      mode="none"
      items={resultRows.itemValues}
      virtualized
      onItemHighlighted={(value, eventDetails) => {
        if (eventDetails.reason === "none" && highlightClearedRef.current) return;
        highlightClearedRef.current = false;
        setHighlightedItemValue(typeof value === "string" ? value : null);
        const rowIndex = resultRows.rowIndexByItemIndex[eventDetails.index];
        if (eventDetails.reason === "keyboard" && rowIndex !== undefined) {
          scrollCommandPaletteRowIntoView(
            resultListRef.current,
            rowIndex,
            eventDetails.index === 0,
          );
        }
      }}
      onValueChange={(nextQuery, { event }) => handleQueryChange(nextQuery, event.target)}
      pendingSelectionRef={remountSelectionRef}
      showBackHint={isSubmenu}
      value={query}
    >
      {newProjectNameIsPath ? (
        <p role="status" className="px-4 pt-3 text-muted-foreground text-sm">
          This is a folder path, not a project name. Open the folder to use it as the project.
        </p>
      ) : null}
      {newProjectPathPreview !== null ? (
        <NewProjectSummary
          name={newProjectName}
          pathPreview={newProjectPathPreview}
          projectsRoot={newProjectsRoot}
          environmentLabel={newProjectEnvironmentLabel}
        />
      ) : null}
      {addProjectCloneFlow?.step === "confirm" ? (
        <RemoteRepositorySummary
          source={addProjectCloneFlow.source}
          title={
            addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.repositoryInput
          }
          description={addProjectCloneFlow.repository?.url ?? addProjectCloneFlow.remoteUrl}
        />
      ) : null}
      {browseAccessError ? (
        <div role="alert" className="px-4 py-3 text-sm text-muted-foreground">
          {browseAccessError}
        </div>
      ) : isBrowsePending && browseResult === null ? (
        <div role="status" className="px-4 py-3 text-sm text-muted-foreground">
          Loading folders...
        </div>
      ) : null}
      <CommandPaletteThreadQueryContext value={threadSearchQuery}>
        <CommandPaletteVirtualizedResults
          rows={resultRows.rows}
          listRef={resultListRef}
          highlightedItemValue={highlightedItemValue ?? firstItemValue}
          isActionsOnly={isActionsOnly}
          keybindings={keybindings}
          onExecuteItem={executeItem}
          {...(addProjectCloneFlow?.step === "repository"
            ? {
                emptyStateMessage:
                  addProjectCloneFlow.source === "url"
                    ? "Enter a Git clone URL and press Enter to continue."
                    : "Enter a repository path and press Enter to look it up.",
              }
            : addProjectCloneFlow?.step === "confirm"
              ? { emptyStateMessage: "Choose a destination path and press Enter to clone." }
              : relativePathNeedsActiveProject
                ? { emptyStateMessage: "Relative paths require an active project." }
                : willCreateProjectPath
                  ? {
                      emptyStateMessage: isForNewThreads
                        ? "Press Enter to create this folder and use it."
                        : "Press Enter to create this folder and add it as a project.",
                    }
                  : isThreadSearchPending
                    ? { emptyStateMessage: "Searching thread messages…" }
                    : {})}
        />
      </CommandPaletteThreadQueryContext>
    </CommandPaletteContent>
  );
}
