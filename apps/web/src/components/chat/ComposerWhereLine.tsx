import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@weave/contracts";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import { projectPickerPathLabel } from "@weave/client-runtime/project-picker";
import { findProjectByPath } from "@weave/client-runtime/state/projects";
import { useAtomValue } from "@effect/atom-react";
import { type Ref, useEffect, useImperativeHandle, useState } from "react";
import {
  ArrowRightIcon,
  Boxes,
  FolderGit2Icon,
  FolderIcon,
  MapPinIcon,
  PlusIcon,
} from "lucide-react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import type { DraftId } from "~/composerDraftStore";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "~/keybindings";
import { registerCommands } from "~/shortcuts/dispatcher";
import { askForStartFolder } from "~/lib/startFolder";
import { useProject, useQuietThreadShell, waitForProject } from "~/state/entities";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { changeThreadFolder } from "~/state/xwingEnvironments";
import { cn } from "~/lib/utils";
import { InlineButton } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { ComputerMark, computerLocalityClass } from "../ComputerMark";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { xwingEnvironmentLabel } from "../xwing/xwingEnvironments.logic";
import { ComposerControl } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  type ComposerLocation,
  type ComposerLocationHandle,
  useComposerLocationActions,
  useContinueOnAnotherMachine,
} from "./composerLocationActions";
import { handoffDestination } from "./handoffWorktree.logic";
import { DraftProjectPicker } from "./DraftProjectPicker";
import { openChangeThreadFolder } from "./changeThreadFolderDialogState";
import { useDraftPlaceSelection } from "./useDraftPlaceSelection";
import { draftLacksFolder } from "./useSendAfterFolder";
import { useProjectPickerHomes } from "./useProjectPickerBrowse";

/**
 * The project and folder a thread runs in, under the composer. Before the first message it
 * opens the project picker; afterwards it opens the location menu. Muted at the default place.
 */
export function ComposerWhereLine({
  ref,
  environmentId,
  threadId,
  projectId,
  worktreePath,
  isScratch,
  draftId,
  onEnvironmentChange,
  onComposerFocusRequest,
}: {
  /** The started thread's location picker, for menus that offer its actions too. */
  readonly ref?: Ref<ComposerLocationHandle> | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly isScratch: boolean;
  /** Set while the thread is an unsent draft. */
  readonly draftId: DraftId | null;
  readonly onEnvironmentChange: (environmentId: EnvironmentId) => void;
  readonly onComposerFocusRequest?: (() => void) | undefined;
}) {
  const projectRef = scopeProjectRef(environmentId, projectId);
  const project = useProject(projectRef);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const routeTarget = useThreadRouteTarget();
  const selection = useDraftPlaceSelection({ draftId, activeProjectRef: projectRef });
  const homes = useProjectPickerHomes([{ environmentId }], project !== null);
  const folder = worktreePath ?? project?.workspaceRoot ?? null;
  // Where New thread would start right now, from the one default-place resolver.
  const resolved = selection.defaultPlace;
  const atResolvedPlace =
    worktreePath === null &&
    (resolved.kind === "project"
      ? resolved.projectRef.environmentId === environmentId &&
        resolved.projectRef.projectId === projectId
      : resolved.kind === "scratch" &&
        resolved.environmentId === environmentId &&
        // A project can be in the default folder too, and new threads then start in it.
        (isScratch ||
          (project !== null &&
            serverConfig?.scratchWorkspaceRoot !== undefined &&
            findProjectByPath([project], serverConfig.scratchWorkspaceRoot) !== undefined)));
  // A fallback place is not the default: it is lit, and says why the default could not be used.
  const unavailable = atResolvedPlace && resolved.kind !== "none" ? resolved.unavailable : null;
  const atDefaultPlace = atResolvedPlace && unavailable === null;
  const shortcut = shortcutLabelForCommand(keybindings, "projectPicker.open");
  const threadRef = scopeThreadRef(environmentId, threadId);
  const started = draftId === null;
  const boundEnvironment = useQuietThreadShell(started ? threadRef : null)?.developmentEnvironment;
  const environmentLabel = boundEnvironment
    ? xwingEnvironmentLabel({
        number: boundEnvironment.number ?? undefined,
        name: boundEnvironment.name,
      })
    : null;
  const canChangeFolder = useAtomValue(changeThreadFolder.permissionAtom(environmentId));
  const ownsRoute =
    routeTarget?.kind === "server" &&
    routeTarget.threadRef.environmentId === environmentId &&
    routeTarget.threadRef.threadId === threadId;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers the picker key for a started thread, whose place changes through Change folder
  useEffect(() => {
    if (!started || !ownsRoute) return;
    return registerCommands(
      {
        "projectPicker.open": (event) => {
          event.preventDefault();
          if (canChangeFolder) openChangeThreadFolder(scopeThreadRef(environmentId, threadId));
        },
      },
      { when: () => !isCommandPaletteOpen() },
    );
  }, [started, ownsRoute, canChangeFolder, environmentId, threadId]);

  if (project === null || folder === null) return null;
  const folderLabel = projectPickerPathLabel(folder, homes.get(environmentId));
  // A project folder usually ends in the project's name, so the label names it once.
  const showProjectTitle =
    !isScratch && folderLabel.split(/[\\/]/).findLast(Boolean) !== project.title;
  const content = (
    <>
      <MapPinIcon className="shrink-0" />
      <ComposerContextLabel>
        <span
          className={cn(
            "flex min-w-0",
            atDefaultPlace ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {showProjectTitle ? (
            // Phone widths drop the project name and keep the folder's tail.
            <span className="min-w-0 max-w-[40%] shrink-0 truncate whitespace-pre font-medium @max-md/composer-surface:hidden">
              {project.title}{" "}
            </span>
          ) : null}
          <span className="flex min-w-0 font-mono">
            <MiddleTruncate value={folderLabel} showTitle={false} />
          </span>
        </span>
      </ComposerContextLabel>
    </>
  );
  const ariaLabel = isScratch ? `Folder ${folderLabel}` : `${project.title}, ${folderLabel}`;

  if (started) {
    return (
      <ComposerLocationMenu
        // Each thread gets its own picker, so an open menu never follows the view to another.
        key={scopedThreadKey(threadRef)}
        ref={ref}
        threadRef={threadRef}
        projectTitle={isScratch ? null : project.title}
        folder={folder}
        folderLabel={folderLabel}
        worktreePath={worktreePath}
        environmentLabel={environmentLabel}
        shortcut={shortcut}
      />
    );
  }

  if (draftLacksFolder({ draftId, isScratch, serverConfig: serverConfig ?? null }))
    return (
      <ComposerControl
        size="xs"
        onClick={() =>
          askForStartFolder({
            environmentId,
            onChosen: async (chosen) => {
              selection.selectProject(await waitForProject(chosen));
              onComposerFocusRequest?.();
            },
          })
        }
      >
        <MapPinIcon className="shrink-0" />
        No folder chosen yet
      </ComposerControl>
    );

  return (
    <>
      <DraftProjectPicker
        draftId={draftId}
        activeProjectRef={projectRef}
        environmentId={environmentId}
        label={isScratch ? folderLabel : project.title}
        truncateStart={isScratch}
        defaultPlace={{
          current: atDefaultPlace,
          makeDefault: () => selection.makeDefault({ projectRef, isScratch }),
        }}
        trigger={{
          content,
          ariaLabel: `Change project or folder: ${ariaLabel}`,
          className: "min-w-0 max-w-full flex-initial justify-start",
        }}
        onSelect={selection.selectProject}
        onEnvironmentChange={onEnvironmentChange}
        onAddProject={selection.openAddProject}
        {...(onComposerFocusRequest ? { onClose: onComposerFocusRequest } : {})}
      />
      {unavailable === null ? null : (
        <Popover>
          <PopoverTrigger
            openOnHover
            render={
              <ComposerControl size="xs" aria-label={`Default is unavailable: ${unavailable}`} />
            }
          >
            Default unavailable
          </PopoverTrigger>
          <PopoverPopup side="top" padding="compact" width="sm">
            Default is unavailable: {unavailable}
          </PopoverPopup>
        </Popover>
      )}
      {atResolvedPlace || resolved.kind === "none" ? null : (
        <span className="shrink-0 text-xs">
          <InlineButton
            tone="muted"
            onClick={() => {
              void selection.moveToDefaultPlace().then(() => onComposerFocusRequest?.());
            }}
          >
            Use default place
          </InlineButton>
        </span>
      )}
    </>
  );
}

const finalFolderName = (path: string) => path.split(/[\\/]/).findLast(Boolean) ?? path;

/**
 * A started thread's one location picker: the machine, the project or folder, and any Xwing
 * environment or worktree it works in, opening the ways to move it, including to another machine.
 */
function ComposerLocationMenu({
  ref,
  ...props
}: {
  readonly ref?: Ref<ComposerLocationHandle> | undefined;
  readonly threadRef: ScopedThreadRef;
  /** Null for a scratch folder, which the folder's own name stands for. */
  readonly projectTitle: string | null;
  readonly folder: string;
  readonly folderLabel: string;
  readonly worktreePath: string | null;
  readonly environmentLabel: string | null;
  readonly shortcut: string | null;
}) {
  const actions = useComposerLocationActions();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  // Set when an item hands focus to another popup, so the menu does not take it back.
  const [focusHandedOff, setFocusHandedOff] = useState(false);
  const location: ComposerLocation = {
    threadRef: props.threadRef,
    folder: props.folder,
    environmentLabel: props.environmentLabel,
    shortcut: props.shortcut,
    actions,
  };
  useImperativeHandle(ref, () => ({ location: () => location }));
  const { machine } = actions;

  const locality = machine
    ? `${machine.label} · ${machine.onThisComputer ? "this computer" : "another machine"}`
    : null;
  const mainLabel = props.projectTitle ?? finalFolderName(props.folder);
  const place =
    props.environmentLabel !== null
      ? { Icon: Boxes, label: props.environmentLabel }
      : props.worktreePath !== null
        ? {
            Icon: FolderGit2Icon,
            // A worktree folder named like its project keeps only its icon beside the name.
            label:
              finalFolderName(props.worktreePath) === mainLabel
                ? null
                : finalFolderName(props.worktreePath),
          }
        : null;
  const ariaLabel = [
    "Location:",
    [locality, props.environmentLabel, props.projectTitle, props.folderLabel]
      .filter((part): part is string => part !== null)
      .join(", "),
  ].join(" ");
  const tooltip = [locality, props.environmentLabel, props.folder]
    .filter((part): part is string => part !== null)
    .join(" · ");
  return (
    <Menu
      onOpenChange={(next) => {
        if (next) setFocusHandedOff(false);
      }}
    >
      <Tooltip>
        <TooltipTrigger render={<span className="flex min-w-0 max-w-full" />}>
          <MenuTrigger
            ref={setTrigger}
            render={
              <ComposerControl
                size="xs"
                className="min-w-0 max-w-full flex-initial justify-start"
                aria-label={ariaLabel}
                data-composer-context-control
                data-composer-location-trigger
              />
            }
          >
            {machine ? (
              <ComputerMark machine={machine.machine} onThisComputer={machine.onThisComputer} />
            ) : props.projectTitle === null ? null : (
              <MapPinIcon className="shrink-0" />
            )}
            {props.projectTitle === null ? <FolderIcon className="shrink-0" /> : null}
            <ComposerContextLabel>
              <span className="flex min-w-0 items-center text-foreground">
                <span className="min-w-0 truncate whitespace-pre font-medium">{mainLabel}</span>
                {place ? (
                  // Phone widths keep the environment or worktree, which the project name implies less.
                  <span
                    className="flex min-w-0 max-w-[60%] shrink-0 items-center gap-1 ps-1.5 text-muted-foreground @max-md/composer-surface:max-w-full"
                    data-composer-location-place
                  >
                    <place.Icon aria-hidden className="size-3 shrink-0" />
                    {place.label === null ? null : (
                      <span className="min-w-0 truncate">{place.label}</span>
                    )}
                  </span>
                ) : null}
              </span>
            </ComposerContextLabel>
          </MenuTrigger>
        </TooltipTrigger>
        <TooltipPopup>{tooltip}</TooltipPopup>
      </Tooltip>
      <MenuPopup
        side="top"
        align="start"
        className="max-w-[min(28rem,calc(100vw-2rem))]"
        finalFocus={!focusHandedOff}
        {...composerFloatingLayerProps}
      >
        <ComposerLocationMenuContent
          location={location}
          anchor={() => trigger}
          onHandOff={() => setFocusHandedOff(true)}
          withContinue
        />
      </MenuPopup>
    </Menu>
  );
}

/**
 * The location's full path and the ways to move the thread, shared by the location picker and
 * the send menu's Location submenu.
 */
export function ComposerLocationMenuContent(props: {
  readonly location: ComposerLocation;
  /** The control a chooser opens from and focus returns to. */
  readonly anchor: () => HTMLElement | null;
  /** Called when an item hands focus to another popup, so the menu does not take it back. */
  readonly onHandOff: () => void;
  /** Whether to offer Continue on another machine, which the send menu lists on its own. */
  readonly withContinue: boolean;
}) {
  const { threadRef, actions } = props.location;
  const { machine, addToMachine, chooseXwingEnvironment, newEnvironment, handoffWorktree } =
    actions;
  const canChangeFolder = useAtomValue(changeThreadFolder.permissionAtom(threadRef.environmentId));
  const continueElsewhere = useContinueOnAnotherMachine(props.withContinue ? threadRef : null);
  const handoffTo = useEnvironmentSettings(threadRef.environmentId, (settings) =>
    handoffDestination(settings.worktreeProvider),
  );
  return (
    <>
      <MenuGroup aria-label="Current location">
        <div className="flex flex-col gap-0.5 px-2 py-1.5 text-muted-foreground text-xs">
          {machine ? (
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
              <EnvironmentMachineIcon
                kind={machine.machine}
                aria-hidden
                className={cn("size-3.5 shrink-0", computerLocalityClass(machine.onThisComputer))}
              />
              <span className="min-w-0 truncate">{machine.label}</span>
              <span className="shrink-0 font-normal text-muted-foreground">
                {machine.onThisComputer ? "This computer" : "Another machine"}
              </span>
            </span>
          ) : null}
          {props.location.environmentLabel ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <Boxes aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{props.location.environmentLabel}</span>
            </span>
          ) : null}
          <span className="select-text break-all font-mono" data-composer-location-path>
            {props.location.folder}
          </span>
        </div>
      </MenuGroup>
      <MenuSeparator />
      <MenuItem disabled={!canChangeFolder} onClick={() => openChangeThreadFolder(threadRef)}>
        <FolderIcon />
        <MenuItemLabel>Change folder…</MenuItemLabel>
        {canChangeFolder ? null : (
          <MenuItemDetail truncate title={CHANGE_FOLDER_DENIED}>
            {CHANGE_FOLDER_DENIED}
          </MenuItemDetail>
        )}
        {canChangeFolder && props.location.shortcut ? (
          <MenuShortcut>{props.location.shortcut}</MenuShortcut>
        ) : null}
      </MenuItem>
      {chooseXwingEnvironment ? (
        <MenuItem
          onClick={() => {
            const anchor = props.anchor();
            if (anchor === null) return;
            props.onHandOff();
            chooseXwingEnvironment(anchor);
          }}
        >
          <Boxes />
          Xwing environment…
        </MenuItem>
      ) : null}
      {newEnvironment ? (
        <MenuItem onClick={newEnvironment}>
          <PlusIcon />
          New environment…
        </MenuItem>
      ) : null}
      {handoffWorktree ? (
        <MenuItem onClick={() => handoffWorktree(props.anchor())}>
          <FolderGit2Icon />
          Hand off to {handoffTo}…
        </MenuItem>
      ) : null}
      {addToMachine ? (
        <MenuItem onClick={addToMachine}>
          <PlusIcon />
          Add to another machine…
        </MenuItem>
      ) : null}
      {continueElsewhere ? (
        <ContinueOnAnotherMachineItem
          disabledReason={continueElsewhere.disabledReason}
          onOpen={() => {
            props.onHandOff();
            continueElsewhere.open();
          }}
        />
      ) : null}
    </>
  );
}

const CHANGE_FOLDER_DENIED = "You don’t have permission to change the folder.";

/** Continue on another machine, shared by the location picker and the send menu. */
export function ContinueOnAnotherMachineItem(props: {
  readonly disabledReason: string | null;
  readonly onOpen: () => void;
}) {
  return (
    <MenuItem disabled={props.disabledReason !== null} onClick={props.onOpen}>
      <ArrowRightIcon />
      <MenuItemLabel>Continue on another machine…</MenuItemLabel>
      {props.disabledReason ? (
        <MenuItemDetail truncate title={props.disabledReason}>
          {props.disabledReason}
        </MenuItemDetail>
      ) : null}
    </MenuItem>
  );
}
