import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@weave/contracts";
import { scopeProjectRef, scopeThreadRef } from "@weave/client-runtime/environment";
import { projectPickerPathLabel } from "@weave/client-runtime/project-picker";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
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
import { useProject, useQuietThreadShell } from "~/state/entities";
import { primaryServerKeybindingsAtom } from "~/state/server";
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
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { xwingEnvironmentLabel } from "../xwing/xwingEnvironments.logic";
import { ComposerControl } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  registerComposerLocationPicker,
  useComposerLocationActions,
  useComposerLocationMenuOpen,
  useContinueOnAnotherMachine,
} from "./composerLocationActions";
import { handoffDestination } from "./handoffWorktree.logic";
import { DraftProjectPicker } from "./DraftProjectPicker";
import { openChangeThreadFolder } from "./changeThreadFolderDialogState";
import { useDraftPlaceSelection } from "./useDraftPlaceSelection";
import { useProjectPickerHomes } from "./useProjectPickerBrowse";

/**
 * The project and folder a thread runs in, under the composer. Before the first message it
 * opens the project picker; afterwards it opens the location menu. Muted at the default place.
 */
export function ComposerWhereLine({
  environmentId,
  threadId,
  projectId,
  worktreePath,
  isScratch,
  draftId,
  onEnvironmentChange,
  onComposerFocusRequest,
}: {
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
      : resolved.kind === "scratch" && isScratch && resolved.environmentId === environmentId);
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
          openChangeThreadFolder(scopeThreadRef(environmentId, threadId));
        },
      },
      { when: () => !isCommandPaletteOpen() },
    );
  }, [started, ownsRoute, environmentId, threadId]);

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
function ComposerLocationMenu(props: {
  readonly threadRef: ScopedThreadRef;
  /** Null for a scratch folder, which the folder's own name stands for. */
  readonly projectTitle: string | null;
  readonly folder: string;
  readonly folderLabel: string;
  readonly worktreePath: string | null;
  readonly environmentLabel: string | null;
  readonly shortcut: string | null;
}) {
  const { threadRef } = props;
  const actions = useComposerLocationActions();
  const continueElsewhere = useContinueOnAnotherMachine(threadRef);
  const [open, setOpen] = useComposerLocationMenuOpen(threadRef);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  // Set when an item hands focus to another popup, so the menu does not take it back.
  const [focusHandedOff, setFocusHandedOff] = useState(false);
  const { machine, chooseXwingEnvironment, newEnvironment, handoffWorktree } = actions;
  const handoffTo = useEnvironmentSettings(threadRef.environmentId, (settings) =>
    handoffDestination(settings.worktreeProvider),
  );
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tells the send menu a picker exists to open for this thread
  useEffect(
    () => registerComposerLocationPicker(scopeThreadRef(environmentId, threadId)),
    [environmentId, threadId],
  );

  const locality = machine
    ? `${machine.label} · ${machine.onThisComputer ? "this computer" : "another machine"}`
    : null;
  const place =
    props.environmentLabel !== null
      ? { Icon: Boxes, label: props.environmentLabel }
      : props.worktreePath !== null
        ? { Icon: FolderGit2Icon, label: finalFolderName(props.worktreePath) }
        : null;
  const mainLabel = props.projectTitle ?? finalFolderName(props.folder);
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
      open={open}
      onOpenChange={(next) => {
        if (next) setFocusHandedOff(false);
        setOpen(next);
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
              <EnvironmentMachineIcon
                kind={machine.machine}
                data-locality={machine.onThisComputer ? "this-computer" : "another-machine"}
                className={cn(
                  "shrink-0",
                  machine.onThisComputer ? "text-success-foreground" : "text-warning-foreground",
                )}
              />
            ) : props.projectTitle === null ? null : (
              <MapPinIcon className="shrink-0" />
            )}
            {props.projectTitle === null ? <FolderIcon className="shrink-0" /> : null}
            <ComposerContextLabel>
              <span className="flex min-w-0 items-center text-foreground">
                <span className="min-w-0 truncate whitespace-pre font-medium">{mainLabel}</span>
                {place ? (
                  // Phone widths keep the environment or worktree, which the project name implies less.
                  <span className="flex min-w-0 max-w-[60%] shrink-0 items-center gap-1 ps-1.5 text-muted-foreground @max-md/composer-surface:max-w-full">
                    <place.Icon aria-hidden className="size-3 shrink-0" />
                    <span className="min-w-0 truncate">{place.label}</span>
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
        <MenuGroup aria-label="Current location">
          <div className="flex flex-col gap-0.5 px-2 py-1.5 text-muted-foreground text-xs">
            {machine ? (
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                <EnvironmentMachineIcon
                  kind={machine.machine}
                  aria-hidden
                  className={cn(
                    "size-3.5 shrink-0",
                    machine.onThisComputer ? "text-success-foreground" : "text-warning-foreground",
                  )}
                />
                <span className="min-w-0 truncate">{machine.label}</span>
                <span className="shrink-0 font-normal text-muted-foreground">
                  {machine.onThisComputer ? "This computer" : "Another machine"}
                </span>
              </span>
            ) : null}
            {props.environmentLabel ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <Boxes aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{props.environmentLabel}</span>
              </span>
            ) : null}
            <span className="select-text break-all font-mono" data-composer-location-path>
              {props.folder}
            </span>
          </div>
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={() => openChangeThreadFolder(threadRef)}>
          <FolderIcon />
          Change folder…
          {props.shortcut ? <MenuShortcut>{props.shortcut}</MenuShortcut> : null}
        </MenuItem>
        {chooseXwingEnvironment && trigger ? (
          <MenuItem
            onClick={() => {
              setFocusHandedOff(true);
              chooseXwingEnvironment(trigger);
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
          <MenuItem onClick={() => handoffWorktree(trigger)}>
            <FolderGit2Icon />
            Hand off to {handoffTo}…
          </MenuItem>
        ) : null}
        {continueElsewhere ? (
          <ContinueOnAnotherMachineItem
            disabledReason={continueElsewhere.disabledReason}
            onOpen={() => {
              setFocusHandedOff(true);
              continueElsewhere.open();
            }}
          />
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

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
