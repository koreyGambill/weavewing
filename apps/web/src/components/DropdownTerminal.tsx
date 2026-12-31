import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { selectRunningSubprocessTerminalIds } from "@weave/client-runtime/state/terminal";
import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  type EnvironmentMachineKind,
  resolveEnvironmentMachineKind,
  type KeybindingCommand,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
} from "@weave/contracts";

import { resolveTerminalSessionLabel } from "@weave/shared/terminalLabels";
import * as Schema from "effect/Schema";
import {
  ChevronDown,
  Pencil,
  Maximize2,
  Minimize2,
  Palette,
  Pin,
  PinOff,
  Plus,
  SquareTerminal,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { closeWithDropdownTile } from "../dropdownCloses";
import {
  clampDropdownTerminalHeight,
  DROPDOWN_TERMINAL_DEFAULT_HEIGHT,
  dropdownTerminalRef,
  dropdownTerminalNewSessionEnvironment,
  dropdownTerminalTabAt,
  dropdownTerminalTarget,
  type DropdownTerminalEnvironmentChoice,
  orderDropdownTerminalEnvironments,
} from "../dropdownTerminal.logic";
import {
  activeDropdownTerminalTab,
  activeDropdownWorkspace,
  dropdownWorkspaces,
  type DropdownTerminalTab,
  type DropdownTerminalTarget,
  useDropdownTerminalStore,
} from "../dropdownTerminalStore";
import { isElectron } from "../env";
import { useDefaultFolderEnvironmentId } from "../hooks/useScratchProject";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { useTheme } from "../hooks/useTheme";
import { useMachineThemes } from "../hooks/useMachineThemes";
import {
  clearTerminalThemeMatch,
  terminalThemeMatchKey,
  useTerminalThemeMatches,
  useTerminalThemeRules,
} from "../terminalThemeRules";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { confirmTerminalClose, isTerminalCloseConfirmPending } from "../lib/terminalCloseConfirm";
import { cancelTerminalFocus, focusTerminal, isTerminalFocused } from "../lib/terminalFocus";
import {
  restoreDropdownFocus,
  returnToDropdownTile,
  startDropdownFocus,
} from "../lib/dropdownFocus";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { usePanelExpansionMotion } from "../panelAnimations";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
  type RightPanelSurface,
} from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { knownTerminalSessionsAtom, useKnownTerminalSessions } from "../state/terminalSessions";
import {
  BUILT_IN_THEMES,
  environmentThemeDefinitionsAtom,
  getCustomThemes,
  getThemeColorsForMode,
  getStandardPaintedThemeColors,
  getThemeDefinition,
  resolveThemeHalf,
  themeColorToHex,
  subscribeToCustomThemes,
  type ThemeDefinition,
} from "../themePalette";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { CONVERSATION_TAB_ID, getTileGroups, isNewTab } from "../threadTileLayout";
import { ChosenViewEnvironment } from "../views/globalViewEnvironment";
import { DropdownAreasButton, useDropdownAreas } from "./dropdownAreas";
import { viewDefinition } from "../views/viewRegistry";
import { DropdownAreaFrame } from "./DropdownAreaFrame";
import { DropdownFilesTile } from "./DropdownFilesTile";
import { useThreadPreviewState } from "../previewStateStore";
import { ViewTile } from "./chat/ViewTile";
import { focusActiveTile } from "./chat/viewTileActions";
import { makeRoomBesideSideArea, useToolSidebarStore } from "../toolSidebarStore";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { CONNECT_WIZARD_HASH } from "./settings/environments/connectWizardStore";
import { SidebarComputerLocalityIcon } from "./sidebar/SidebarComputerLocalityIcon";
import { ThreadTileWorkspace } from "./chat/ThreadTileWorkspace";
import { SIDE_AREA_WIDE_MEDIA_QUERY } from "./ToolSidebar.logic";
import { bindSideAreaCover } from "./sideAreaCover";
import type { TileSurfaceActions } from "./SurfaceTabContent";
import { useMoveToThreadMenu } from "./terminal/useTerminalMoveMenus";
import { useThreadTerminalActions } from "./terminal/useThreadTerminalActions";
import ThreadTerminalTile from "./ThreadTerminalTile";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { ResizeEdge } from "./ui/resize-edge";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSearchInput,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const PreviewPanel = lazy(() =>
  import("./preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);

const DevicePanel = lazy(() =>
  import("./device/DevicePanel").then((module) => ({ default: module.DevicePanel })),
);

const HEIGHT_STORAGE_KEY = "weave:dropdown-terminal-height";
const PIN_STORAGE_KEY = "weave:dropdown-terminal-pinned";
const NO_PENDING_SURFACES: ReadonlySet<string> = new Set();
const TAB_JUMP_COMMAND = /^terminal\.dropdownTab\.[1-9]$/;
const noop = () => {};

/** Owns the toggle key and mounts the panel only while it is open. */
export function DropdownTerminalHost() {
  const open = useDropdownTerminalStore((state) => state.open);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers the app-wide toggle key once
  useEffect(
    () =>
      registerCommands(
        {
          "terminal.dropdown": (event) => {
            event.preventDefault();
            useDropdownTerminalStore.getState().toggle();
          },
          "terminal.dropdownExpand": (event) => {
            event.preventDefault();
            const store = useDropdownTerminalStore.getState();
            if (store.open) {
              store.toggleExpanded();
              return;
            }
            if (!store.expanded) store.toggleExpanded();
            store.toggle();
          },
          // The thread's terminal sits under the panel, so the panel gives way to it.
          "terminal.toggle": () => {
            useDropdownTerminalStore.getState().close();
            return false;
          },
        },
        { capture: true },
      ),
    [],
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a focused web page hands the toggle key back as a menu action
  useEffect(
    () =>
      registerMenuAction("terminal.dropdown", () => useDropdownTerminalStore.getState().toggle()),
    [],
  );
  // Appended after any open dialog, such as Settings, so it opens above it; its own menus
  // and tooltips open later still and stay above it.
  return open ? createPortal(<DropdownTerminalPanel />, document.body) : null;
}

export function DropdownTerminalButton() {
  const open = useDropdownTerminalStore((state) => state.open);
  const shortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "terminal.dropdown",
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost-toggle"
            size="icon-sm"
            aria-label="Drop-down terminal"
            aria-pressed={open}
            data-dropdown-terminal-toggle
            onClick={() => useDropdownTerminalStore.getState().toggle()}
          />
        }
      >
        <SquareTerminal className="size-4" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        Drop-down terminal{shortcut ? ` (${shortcut})` : ""}
      </TooltipPopup>
    </Tooltip>
  );
}

export function DropdownTerminalOverflowItem() {
  const shortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "terminal.dropdown",
  );
  return (
    <MenuItem
      onClick={() => requestAnimationFrame(() => useDropdownTerminalStore.getState().toggle())}
    >
      <SquareTerminal />
      Drop-down terminal
      {shortcut && <MenuShortcut>{shortcut}</MenuShortcut>}
    </MenuItem>
  );
}

function HeaderControl(props: {
  label: string;
  keys: string | null;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={props.pressed === undefined ? "ghost" : "ghost-toggle"}
            size="icon-sm"
            aria-label={props.label}
            aria-pressed={props.pressed}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {props.label}
        {props.keys ? ` (${props.keys})` : ""}
      </TooltipPopup>
    </Tooltip>
  );
}

function DropdownTerminalThemePicker({
  resolvedTheme,
  themeId,
  themes,
  onChange,
  sessionAccent,
  terminalTab = false,
  workspaceTab = false,
}: {
  resolvedTheme: "dark" | "light";
  themeId: string | undefined;
  themes: ReadonlyArray<ThemeDefinition>;
  onChange: (id: string | undefined) => void;
  sessionAccent?: {
    value: string | undefined;
    fallback: string;
    onChange: (color: string | undefined) => void;
  };
  terminalTab?: boolean;
  workspaceTab?: boolean;
}) {
  const label = workspaceTab ? "Style workspace tab" : terminalTab ? "Style tab" : "Style session";
  const popupLabel = terminalTab || workspaceTab ? "Tab color scheme" : "Session theme";
  const options = (
    <>
      {sessionAccent && (
        <>
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <label className="flex min-w-0 items-center gap-2 text-sm">
              Session color
              <span className="w-10 shrink-0">
                <Input
                  nativeInput
                  type="color"
                  size="compact"
                  value={
                    themeColorToHex(sessionAccent.value ?? sessionAccent.fallback)?.slice(0, 7) ??
                    "#727272"
                  }
                  onChange={(event) => sessionAccent.onChange(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") event.stopPropagation();
                  }}
                />
              </span>
            </label>
            {sessionAccent.value && (
              <Button size="xs" variant="ghost" onClick={() => sessionAccent.onChange(undefined)}>
                Reset color
              </Button>
            )}
          </div>
          <MenuSeparator />
        </>
      )}
      <MenuRadioGroup value={themeId ?? ""} onValueChange={(id) => onChange(id || undefined)}>
        <MenuRadioItem value="">
          <span className="flex items-center justify-between gap-3">
            {workspaceTab
              ? "Use session theme"
              : terminalTab
                ? "Use workspace theme"
                : "Use computer default"}
            <MenuRadioItemIndicator />
          </span>
        </MenuRadioItem>
        {themes.map((entry) => {
          const colors = getThemeColorsForMode(entry, resolvedTheme) ?? entry.colors;
          return (
            <MenuRadioItem key={entry.id} value={entry.id}>
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                <span aria-hidden className="flex shrink-0">
                  {(["terminalBackground", "terminalForeground", "focus"] as const).map((role) => (
                    <span
                      key={role}
                      className="size-3 border border-current first:rounded-s-sm last:rounded-e-sm"
                      style={{ backgroundColor: colors[role] }}
                    />
                  ))}
                </span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          );
        })}
      </MenuRadioGroup>
    </>
  );
  return (
    <MenuSub>
      <MenuSubTrigger
        aria-label={label}
        title={label}
        className={
          terminalTab || workspaceTab ? undefined : "[&>svg:last-child:not(:first-child)]:hidden"
        }
      >
        <Palette />
        {(terminalTab || workspaceTab) && label}
      </MenuSubTrigger>
      <MenuSubPopup aria-label={popupLabel} data-dropdown-theme-menu>
        {options}
      </MenuSubPopup>
    </MenuSub>
  );
}

interface DropdownTerminalMachine extends DropdownTerminalEnvironmentChoice {
  readonly kind: EnvironmentMachineKind;
}

/** A disabled item ignores the pointer, so its reason hangs on a wrapper that still gets hover. */
function UnavailableReason({ reason, children }: { reason: string | null; children: ReactNode }) {
  if (reason === null) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={<div className="flex flex-col" />}>{children}</TooltipTrigger>
      <TooltipPopup side="right">{reason}</TooltipPopup>
    </Tooltip>
  );
}

function DropdownTerminalSessionPicker(props: {
  tabs: readonly DropdownTerminalTab[];
  activeTab: DropdownTerminalTab | null;
  themes: ReadonlyArray<ThemeDefinition>;
  resolvedTheme: "dark" | "light";
  appAccent: string;
  machineThemes: Readonly<Record<string, string>>;
  targetFor: (tab: DropdownTerminalTab) => DropdownTerminalTarget | null;
  machineKind: (target: DropdownTerminalTarget) => EnvironmentMachineKind;
  keybindings: ResolvedKeybindingsConfig;
  machines: readonly DropdownTerminalMachine[];
  newSessionMachine: DropdownTerminalMachine | null;
  onAddConnection: () => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const skipTriggerFocus = useRef(false);
  const closedOutside = useRef(false);
  const target = props.activeTab ? props.targetFor(props.activeTab) : null;
  const machineLabel = target?.label ?? "Choose machine";
  const label = props.activeTab?.name ?? "Unnamed session";
  const rename = (tab: DropdownTerminalTab) => {
    skipTriggerFocus.current = true;
    useDropdownTerminalStore.getState().selectTab(tab.id);
    setRenamingId(tab.id);
  };
  const search = query.trim().toLocaleLowerCase();
  const sessions = props.tabs
    .map((tab, index) => {
      const target = props.targetFor(tab);
      const machine = target?.label ?? "Choose machine";
      const label = tab.name ?? "Unnamed session";
      const shortcut = index < 8 ? index + 1 : index === props.tabs.length - 1 ? 9 : null;
      return { tab, target, machine, label, shortcut };
    })
    .filter(({ label, machine }) => `${machine} | ${label}`.toLocaleLowerCase().includes(search));
  const selectSession = (id: string) => {
    skipTriggerFocus.current = id !== props.activeTab?.id;
    useDropdownTerminalStore.getState().selectTab(id);
  };
  const addSession = (machine: DropdownTerminalTarget) => {
    skipTriggerFocus.current = true;
    useDropdownTerminalStore.getState().addTab(machine, undefined, query);
    setOpen(false);
  };
  if (!props.activeTab) return null;
  const activeTab = props.activeTab;
  const typedName = query.trim();
  // Enter picks the first matching session when there is one, so it only creates when none match.
  const newSessionKeys = typedName
    ? sessions.length === 0
      ? "Enter"
      : null
    : shortcutLabelForCommand(props.keybindings, "terminal.dropdownNewSession");
  const newSessionItem = (machine: DropdownTerminalMachine, label: ReactNode) => (
    <UnavailableReason key={machine.target.environmentId} reason={machine.unavailable}>
      <MenuItem
        disabled={machine.unavailable !== null}
        aria-description={machine.unavailable ?? undefined}
        onClick={() => addSession(machine.target)}
      >
        <EnvironmentMachineIcon kind={machine.kind} aria-hidden />
        <span className="min-w-0 wrap-anywhere">{label}</span>
        {machine === props.newSessionMachine && newSessionKeys && (
          <MenuShortcut aria-hidden>{newSessionKeys}</MenuShortcut>
        )}
      </MenuItem>
    </UnavailableReason>
  );
  if (renamingId === activeTab.id)
    return (
      <input
        aria-label="Session name"
        data-dropdown-session-rename
        autoFocus
        defaultValue={activeTab.name ?? ""}
        placeholder="Session name"
        className="h-7 w-36 min-w-0 rounded-md border bg-background px-2 text-sm"
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => {
          useDropdownTerminalStore.getState().renameTab(renamingId, event.currentTarget.value);
          setRenamingId(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.value = activeTab.name ?? "";
            event.currentTarget.blur();
          }
        }}
      />
    );

  return (
    <Menu
      modal={false}
      open={open}
      onOpenChange={(open, details) => {
        closedOutside.current = !open && details.reason === "outside-press";
        setOpen(open);
        if (open) {
          if (target)
            cancelTerminalFocus(
              dropdownTerminalRef(target.environmentId, activeDropdownWorkspace(activeTab).id),
            );
          setQuery("");
          skipTriggerFocus.current = false;
        }
      }}
      onOpenChangeComplete={(open) => {
        if (
          open ||
          closedOutside.current ||
          !skipTriggerFocus.current ||
          renamingId !== null ||
          !target
        )
          return;
        focusActiveTile(
          dropdownTerminalRef(target.environmentId, activeDropdownWorkspace(activeTab).id),
        );
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              aria-label={`Terminal session: ${machineLabel} | ${label}`}
              render={
                <Button
                  variant="secondary"
                  size="compact"
                  className="max-w-44 min-w-0"
                  onKeyDown={(event) => {
                    if (event.key === "F2") {
                      event.preventDefault();
                      rename(activeTab);
                    }
                  }}
                />
              }
            />
          }
        >
          {target ? (
            <EnvironmentMachineIcon kind={props.machineKind(target)} aria-hidden />
          ) : (
            <SquareTerminal aria-hidden />
          )}
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDown />
        </TooltipTrigger>
        <TooltipPopup side="bottom">
          {machineLabel} | {label}
        </TooltipPopup>
      </Tooltip>
      <MenuPopup
        aria-label="Terminal sessions"
        data-dropdown-session-menu
        align="start"
        className="w-64"
        // Whoever closes the list goes on in the tile, not on the button that opened it.
        finalFocus={() => {
          if (!closedOutside.current && !skipTriggerFocus.current) returnToDropdownTile();
          return false;
        }}
      >
        <MenuSearchInput
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Filter sessions"
          aria-label="Filter sessions"
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (sessions.length) {
              const next = search
                ? sessions[0]
                : sessions.find(({ tab }) => tab.id === activeTab.id);
              if (next) selectSession(next.tab.id);
            } else if (search && props.newSessionMachine)
              addSession(props.newSessionMachine.target);
            setOpen(false);
          }}
        />
        <MenuRadioGroup value={activeTab.id} onValueChange={selectSession}>
          {sessions.map(({ tab, target, machine, label, shortcut }) => {
            const themeId =
              tab.themeId ?? (target ? props.machineThemes[target.environmentId] : undefined);
            const theme = props.themes.find((entry) => entry.id === themeId);
            const baseAccent = theme
              ? (getThemeColorsForMode(theme, props.resolvedTheme) ?? theme.colors).accent
              : props.appAccent;
            const accent = tab.accent ?? baseAccent;
            const keys = shortcut
              ? shortcutLabelForCommand(
                  props.keybindings,
                  `terminal.dropdownTab.${shortcut}` as KeybindingCommand,
                )
              : null;
            return (
              <div key={tab.id} className="group/session relative flex min-w-0 items-center">
                <MenuRadioItem
                  className="min-w-0 flex-1"
                  value={tab.id}
                  closeOnClick
                  aria-label={`${machine} | ${label}`}
                >
                  <span className="flex min-w-0 items-center gap-2 pe-3 group-hover/session:pe-14 group-focus-within/session:pe-14 pointer-coarse:pe-14">
                    {target ? (
                      <EnvironmentMachineIcon kind={props.machineKind(target)} aria-hidden />
                    ) : (
                      <SquareTerminal aria-hidden />
                    )}
                    <span
                      aria-hidden
                      data-session-theme-dot
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: accent }}
                    />
                    <Tooltip>
                      <TooltipTrigger render={<span className="min-w-0 flex-1 truncate" />}>
                        {label}
                      </TooltipTrigger>
                      <TooltipPopup side="right">
                        {machine} | {label}
                      </TooltipPopup>
                    </Tooltip>
                    {keys && (
                      <MenuShortcut className="group-hover/session:hidden group-focus-within/session:hidden pointer-coarse:hidden">
                        {keys}
                      </MenuShortcut>
                    )}
                  </span>
                </MenuRadioItem>
                <div className="pointer-events-none absolute inset-y-0 start-0 flex items-center rounded-sm bg-popover opacity-0 group-hover/session:pointer-events-auto group-hover/session:opacity-100 group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
                  <CloseDropdownSessionItem tab={tab} machine={target} />
                </div>
                <div className="pointer-events-none absolute inset-y-0 end-0 flex items-center rounded-sm bg-popover opacity-0 group-hover/session:pointer-events-auto group-hover/session:opacity-100 group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
                  <MenuItem
                    aria-label="Rename session"
                    title="Rename session"
                    onClick={() => rename(tab)}
                  >
                    <Pencil />
                  </MenuItem>
                  <DropdownTerminalThemePicker
                    resolvedTheme={props.resolvedTheme}
                    themeId={tab.themeId}
                    themes={props.themes}
                    sessionAccent={{
                      value: tab.accent,
                      fallback: baseAccent,
                      onChange: (color) => {
                        selectSession(tab.id);
                        useDropdownTerminalStore.getState().setSessionAccent(tab.id, color);
                      },
                    }}
                    onChange={(id) => {
                      selectSession(tab.id);
                      useDropdownTerminalStore.getState().setTabTheme(tab.id, id);
                    }}
                  />
                </div>
              </div>
            );
          })}
          {sessions.length === 0 && <MenuItem disabled>No matching sessions</MenuItem>}
        </MenuRadioGroup>
        <MenuSeparator />
        {props.machines.length === 1 ? (
          newSessionItem(props.machines[0]!, typedName ? `Create “${typedName}”` : "New session")
        ) : props.machines.length > 1 ? (
          <MenuGroup>
            <MenuGroupLabel>
              {typedName ? `Create “${typedName}” on` : "New session on"}
            </MenuGroupLabel>
            {props.machines.map((machine) => newSessionItem(machine, machine.target.label))}
          </MenuGroup>
        ) : null}
        {props.machines.length > 0 && <MenuSeparator />}
        <MenuItem onClick={props.onAddConnection}>
          <Plus />
          Add connection
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function useCloseDropdownWorkspaces(environmentId: EnvironmentId | null) {
  const terminalActions = useThreadTerminalActions(null);
  return async (workspaceIds: readonly string[], askBeforeClosing = true) => {
    if (!environmentId) return true;
    const store = useRightPanelStore.getState();
    const workspaces = workspaceIds.map((id) => {
      const ref = dropdownTerminalRef(environmentId, id);
      const known = appAtomRegistry.get(knownTerminalSessionsAtom(ref.environmentId, ref.threadId));
      const terminals = selectThreadRightPanelState(store.byThreadKey, ref).surfaces.flatMap(
        (surface) => {
          if (surface.kind !== "terminal") return [];
          const summary = known?.find((session) => session.target.terminalId === surface.resourceId)
            ?.state.summary;
          return [
            {
              surfaceId: surface.id,
              terminalId: surface.resourceId,
              label: resolveTerminalSessionLabel(surface.resourceId, summary),
              sessionId: summary?.sessionId,
            },
          ];
        },
      );
      const areas = selectThreadRightPanelState(store.byThreadKey, ref).surfaces.filter(
        (surface) => surface.kind !== "terminal",
      );
      return { ref, terminals, areas };
    });
    if (askBeforeClosing) {
      for (const { ref, terminals } of workspaces) {
        if (terminals.length > 0 && !(await confirmTerminalClose(ref, terminals))) return false;
      }
    }
    for (const { ref, terminals, areas } of workspaces) {
      for (const area of areas) {
        store.closeSurface(ref, area.id);
        closeWithDropdownTile(ref, area);
      }
      for (const { surfaceId, terminalId, sessionId } of terminals) {
        store.closeTerminal(ref, surfaceId, terminalId);
        useTerminalUiStateStore.getState().closeTerminal(ref, terminalId);
        terminalActions.closeTerminalSession(terminalId, ref, sessionId);
      }
    }
    return true;
  };
}

function CloseDropdownSessionItem({
  tab,
  machine,
}: {
  tab: DropdownTerminalTab;
  machine: DropdownTerminalTarget | null;
}) {
  const [open, setOpen] = useState(false);
  const closeWorkspaces = useCloseDropdownWorkspaces(machine?.environmentId ?? null);
  const closeSession = async () => {
    if (
      await closeWorkspaces(
        dropdownWorkspaces(tab).map(({ id }) => id),
        false,
      )
    ) {
      useDropdownTerminalStore.getState().removeTab(tab.id);
    }
  };
  return (
    <MenuSub open={open} onOpenChange={setOpen}>
      <MenuSubTrigger
        openOnHover={false}
        aria-label="Close session"
        title="Close session"
        className="[&>svg:last-child:not(:first-child)]:hidden"
      >
        <X className="text-destructive-foreground" />
      </MenuSubTrigger>
      <MenuPopup
        side="left"
        sideOffset={6}
        align="start"
        className="w-52"
        aria-label="Confirm close session"
      >
        <div className="px-2 py-1.5 text-sm">
          <p className="font-medium">Are you sure?</p>
          <p className="text-xs text-muted-foreground">
            This closes the session and stops its terminals.
          </p>
        </div>
        <MenuItem closeOnClick={false} onClick={() => setOpen(false)}>
          Cancel
        </MenuItem>
        <MenuItem variant="destructive" onClick={() => void closeSession()}>
          Close session
        </MenuItem>
      </MenuPopup>
    </MenuSub>
  );
}

function revealWorkspaceTab(node: HTMLDivElement | null) {
  node?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function DropdownWorkspaceTabs({
  session,
  environmentId,
  themes,
  resolvedTheme,
  canAdd,
}: {
  session: DropdownTerminalTab;
  environmentId: EnvironmentId | null;
  themes: ReadonlyArray<ThemeDefinition>;
  resolvedTheme: "dark" | "light";
  canAdd: boolean;
}) {
  const closeWorkspaces = useCloseDropdownWorkspaces(environmentId);
  const active = activeDropdownWorkspace(session);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [tabMenu, setTabMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const tabs = dropdownWorkspaces(session).map((tab, index) => {
    const label = tab.label === "Workspace" || tab.label === `Tab ${index + 1}` ? "Tab" : tab.label;
    return { ...tab, label, shortLabel: Array.from(label).slice(0, 3).join("") };
  });
  const menuTab = tabs.find((tab) => tab.id === tabMenu?.id);
  const tabGroup = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const fullWidth = useRef<HTMLDivElement>(null);
  const shortWidth = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<"full" | "short" | "number">("full");

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the available width and both label layouts
  useLayoutEffect(() => {
    const row = tabGroup.current;
    const add = addButton.current;
    const full = fullWidth.current;
    const short = shortWidth.current;
    if (!row || !add || !full || !short) return;
    const update = () => {
      const width =
        row.clientWidth - add.offsetWidth - Number.parseFloat(getComputedStyle(row).columnGap);
      setFit(full.offsetWidth <= width ? "full" : short.offsetWidth <= width ? "short" : "number");
    };
    update();
    return observeResize([row, full, short], update);
  }, []);
  const store = useDropdownTerminalStore.getState;
  return (
    <div
      ref={tabGroup}
      role="group"
      aria-label="Session tabs"
      className="relative flex min-w-0 flex-1 items-center gap-1"
    >
      <div
        aria-hidden
        inert
        className="invisible pointer-events-none absolute inset-0 overflow-hidden"
      >
        {[false, true].map((short) => (
          <div
            key={String(short)}
            ref={short ? shortWidth : fullWidth}
            className="flex w-max gap-1 text-xs font-medium"
          >
            {tabs.map((tab) => (
              <span
                key={tab.id}
                className={cn("max-w-32 whitespace-nowrap px-4", tab.themeId && "pe-7")}
              >
                {short ? tab.shortLabel : tab.label}
              </span>
            ))}
          </div>
        ))}
      </div>
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden [&::-webkit-scrollbar]:h-0.5 [.electron-macos_&]:[--terminal-session-tab-height:18px]">
        {tabs.map((tab, index) => {
          const theme = themes.find((entry) => entry.id === tab.themeId);
          const colors = theme
            ? (getThemeColorsForMode(theme, resolvedTheme) ?? theme.colors)
            : null;
          const selected = tab.id === active.id;
          const { label, shortLabel } = tab;
          const accessibleLabel = label === "Tab" ? `Tab ${index + 1}` : label;
          return (
            <div
              key={tab.id}
              ref={selected ? revealWorkspaceTab : undefined}
              data-active-dropdown-workspace-tab={selected || undefined}
              className="group/workspace-tab relative flex shrink-0 items-center rounded-sm"
            >
              {(fit !== "number" || selected) && (
                <Popover>
                  <div
                    className={cn(
                      "grid size-4 shrink-0 place-items-center",
                      fit === "number"
                        ? "pointer-events-none absolute inset-0 z-10 m-auto"
                        : "relative -me-1",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "pointer-events-none absolute text-xs text-muted-foreground group-hover/workspace-tab:opacity-0 group-focus-within/workspace-tab:opacity-0 [:where([class~='group/workspace-tab']):has([data-popup-open])_&]:opacity-0 pointer-coarse:opacity-0",
                        fit === "number" && "hidden",
                      )}
                    >
                      {index + 1}
                    </span>
                    <div className="pointer-events-none absolute inset-0 grid place-items-center opacity-0 group-hover/workspace-tab:pointer-events-auto group-hover/workspace-tab:opacity-100 group-focus-within/workspace-tab:pointer-events-auto group-focus-within/workspace-tab:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
                      <PopoverTrigger
                        render={
                          <Button
                            size="icon-tiny"
                            variant="ghost"
                            aria-label={`Close tab ${accessibleLabel}`}
                          />
                        }
                      >
                        <X className="size-2.5" />
                      </PopoverTrigger>
                    </div>
                  </div>
                  <PopoverPopup
                    side="bottom"
                    align="start"
                    width="sm"
                    padding="compact"
                    aria-label={`Confirm close tab ${accessibleLabel}`}
                  >
                    <p className="px-1 text-sm font-medium">Are you sure?</p>
                    <p className="px-1 text-xs text-muted-foreground">
                      This stops the terminals in this tab.
                    </p>
                    <div className="flex justify-end gap-1 pt-2">
                      <PopoverClose render={<Button size="xs" variant="ghost" />}>
                        Cancel
                      </PopoverClose>
                      <PopoverClose
                        render={<Button size="xs" variant="destructive" />}
                        onClick={async () => {
                          if (await closeWorkspaces([tab.id], false)) {
                            store().removeWorkspace(session.id, tab.id);
                          }
                        }}
                      >
                        Close tab
                      </PopoverClose>
                    </div>
                  </PopoverPopup>
                </Popover>
              )}
              {renamingId === tab.id ? (
                <div className="w-28">
                  <Input
                    aria-label="Tab name"
                    autoFocus
                    defaultValue={label}
                    nativeInput
                    size="compact"
                    onFocus={(event) => event.currentTarget.select()}
                    onBlur={(event) => {
                      store().renameWorkspace(session.id, tab.id, event.currentTarget.value);
                      setRenamingId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        setRenamingId(null);
                      }
                    }}
                  />
                </div>
              ) : (
                <Button
                  size="compact"
                  variant="ghost"
                  className="max-h-(--terminal-session-tab-height)"
                  aria-label={accessibleLabel}
                  aria-pressed={selected}
                  onClick={() => store().selectWorkspace(session.id, tab.id)}
                  onDoubleClick={() => setRenamingId(tab.id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setTabMenu({ id: tab.id, anchor: event.currentTarget });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                      event.preventDefault();
                      setTabMenu({ id: tab.id, anchor: event.currentTarget });
                    }
                    if (event.key === "F2") {
                      event.preventDefault();
                      setRenamingId(tab.id);
                    }
                  }}
                >
                  {colors && fit !== "number" && (
                    <span
                      aria-hidden
                      className="size-2 rounded-full"
                      style={{ background: colors.focus }}
                    />
                  )}
                  <span
                    className={cn(
                      "max-w-24 truncate",
                      fit === "number" &&
                        selected &&
                        "group-hover/workspace-tab:opacity-0 group-focus-within/workspace-tab:opacity-0 [:where([class~='group/workspace-tab']):has([data-popup-open])_&]:opacity-0 pointer-coarse:opacity-0",
                    )}
                  >
                    {fit === "number" ? index + 1 : fit === "short" ? shortLabel : label}
                  </span>
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        ref={addButton}
        aria-label="New session tab"
        disabled={!canAdd}
        onClick={() => useDropdownTerminalStore.getState().addWorkspace(session.id)}
      >
        <Plus />
      </Button>
      <Menu
        open={menuTab !== undefined}
        onOpenChange={(open) => {
          if (!open) setTabMenu(null);
        }}
      >
        <MenuPopup
          anchor={tabMenu?.anchor}
          align="start"
          aria-label="Workspace tab actions"
          data-dropdown-tab-menu
          finalFocus={false}
        >
          {menuTab && (
            <>
              <MenuItem onClick={() => setRenamingId(menuTab.id)}>
                <Pencil />
                Rename tab
              </MenuItem>
              <DropdownTerminalThemePicker
                workspaceTab
                resolvedTheme={resolvedTheme}
                themeId={menuTab.themeId}
                themes={themes}
                onChange={(id) => {
                  store().selectWorkspace(session.id, menuTab.id);
                  store().setWorkspaceTheme(session.id, menuTab.id, id);
                }}
              />
            </>
          )}
        </MenuPopup>
      </Menu>
    </div>
  );
}

function DropdownTerminalPanel() {
  const navigate = useNavigate();
  const addConnection = () => {
    useDropdownTerminalStore.getState().close();
    void navigate({ to: "/settings/connections", hash: CONNECT_WIZARD_HASH });
  };
  const expanded = useDropdownTerminalStore((state) => state.expanded);
  const sideAreaOpen = useToolSidebarStore((state) => state.open);
  const sideAreaBeside = useMediaQuery(SIDE_AREA_WIDE_MEDIA_QUERY);
  const sideSheetOpen = sideAreaOpen && !sideAreaBeside;
  const [minimizedTilesBar, setMinimizedTilesBar] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Opening the drop-down asks the side area, a separate store, to make room for it.
  useEffect(() => makeRoomBesideSideArea(), []);
  const [pinned, setPinned] = useLocalStorage(PIN_STORAGE_KEY, false, Schema.Boolean);
  const togglePinFromShortcut = useEffectEvent(() => setPinned((value) => !value));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the pin command is available while the panel is open
  useEffect(
    () =>
      registerCommands(
        {
          "terminal.dropdownPin": (event) => {
            if (!event.repeat) togglePinFromShortcut();
          },
        },
        { capture: true },
      ),
    [],
  );
  const [height, setHeight] = useLocalStorage(
    HEIGHT_STORAGE_KEY,
    DROPDOWN_TERMINAL_DEFAULT_HEIGHT,
    Schema.Finite,
  );
  const tabs = useDropdownTerminalStore((state) => state.tabs);
  const activeTab = useDropdownTerminalStore(activeDropdownTerminalTab);
  const customThemes = useSyncExternalStore(
    subscribeToCustomThemes,
    getCustomThemes,
    getCustomThemes,
  );
  const environmentThemes = useAtomValue(environmentThemeDefinitionsAtom);
  const { theme, themeHalves, resolvedTheme } = useTheme();
  const appTheme = getThemeDefinition(resolveThemeHalf(theme, themeHalves, resolvedTheme));
  const appAccent =
    (appTheme && getThemeColorsForMode(appTheme, resolvedTheme)?.accent) ??
    getStandardPaintedThemeColors(resolvedTheme).accent;
  const themes = [...BUILT_IN_THEMES, ...customThemes, ...environmentThemes];
  const workspace = activeTab ? activeDropdownWorkspace(activeTab) : null;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const defaultEnvironmentId = useDefaultFolderEnvironmentId(environments);
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const allowed = useEnvironmentsWithScope(connected, AuthTerminalOperateScope);
  const targetFor = (environmentId: EnvironmentId | null) => {
    const entry = environments.find((candidate) => candidate.environmentId === environmentId);
    return entry ? dropdownTerminalTarget(entry, primaryEnvironmentId, isElectron) : null;
  };
  const tabTarget = (tab: DropdownTerminalTab) =>
    targetFor(tab.target?.environmentId ?? defaultEnvironmentId) ?? tab.target;
  const target = activeTab ? tabTarget(activeTab) : null;
  const targetEnvironmentId = target?.environmentId ?? null;
  const [machineThemes] = useMachineThemes();
  const sessionThemeId =
    activeTab?.themeId ?? (targetEnvironmentId ? machineThemes[targetEnvironmentId] : undefined);
  const sessionTheme = themes.find((entry) => entry.id === sessionThemeId);
  const colors = sessionTheme
    ? (getThemeColorsForMode(sessionTheme, resolvedTheme) ?? sessionTheme.colors)
    : undefined;
  const sessionAppearance =
    sessionTheme && colors === sessionTheme.colors ? sessionTheme.appearance : resolvedTheme;
  const sessionStyle = colors
    ? ({
        color: colors.terminalForeground,
        colorScheme: sessionAppearance,
        "--workspace-overlay-surface": colors.terminalBackground,
        "--terminal-foreground": colors.terminalForeground,
        "--terminal-cursor": colors.terminalCursor,
        "--terminal-selection-background": colors.terminalSelection,
        "--foreground": colors.terminalForeground,
        "--secondary": colors.toolbarControl,
        "--secondary-foreground": colors.toolbarControlForeground,
        "--ring": colors.focus,
        "--muted-foreground": `color-mix(in srgb, ${colors.terminalForeground} 72%, ${colors.terminalBackground})`,
      } as CSSProperties)
    : undefined;
  const sessionAccent = activeTab?.accent;
  const accentStyle = sessionAccent
    ? ({
        "--workspace-overlay-surface": `color-mix(in srgb, ${sessionAccent} 20%, ${colors?.terminalBackground ?? "var(--workspace-canvas-base)"})`,
        "--secondary": `color-mix(in srgb, ${sessionAccent} 24%, ${colors?.toolbarControl ?? "var(--toolbar-control)"})`,
        "--ring": sessionAccent,
        "--terminal-cursor": sessionAccent,
      } as CSSProperties)
    : undefined;
  const environment = environments.find((entry) => entry.environmentId === targetEnvironmentId);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the tab remembers its machine as last seen, so it keeps it across disconnects and restarts
  useEffect(() => {
    if (!activeTab) return;
    const saved = activeTab.target;
    if (
      target !== null &&
      (saved === null || saved.label !== target.label || saved.external !== target.external)
    ) {
      useDropdownTerminalStore.getState().setTabTarget(activeTab.id, target);
    }
  }, [activeTab, target]);
  const disconnected =
    targetEnvironmentId !== null && environment?.connection.phase !== "connected";
  const terminalHome = (entry: (typeof environments)[number] | undefined) =>
    entry?.connection.phase === "connected"
      ? (entry.serverConfig?.homeDirectory ?? entry.serverConfig?.scratchWorkspaceRoot ?? null)
      : null;
  const root = terminalHome(environment);
  const machineKind = (target: DropdownTerminalTarget): EnvironmentMachineKind => {
    const config = environments.find(
      (entry) => entry.environmentId === target.environmentId,
    )?.serverConfig;
    return config ? resolveEnvironmentMachineKind(config) : target.external ? "server" : "desktop";
  };
  const machineChoices: DropdownTerminalMachine[] = orderDropdownTerminalEnvironments(
    connected.map((entry) => ({
      kind: resolveEnvironmentMachineKind(entry.serverConfig),
      target: dropdownTerminalTarget(entry, primaryEnvironmentId, isElectron),
      unavailable: !terminalHome(entry)
        ? "No starting directory"
        : !allowed.has(entry.environmentId)
          ? "Terminal permission required"
          : null,
    })),
  );
  const newSessionMachine = dropdownTerminalNewSessionEnvironment(
    machineChoices,
    targetEnvironmentId,
  );
  const panelRef = useRef<HTMLElement>(null);
  const { animation: expansion } = usePanelExpansionMotion(panelRef, expanded, "top left");
  const onSessionShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.target instanceof Node) || !panelRef.current?.contains(event.target)) return false;
    const command = resolveShortcutCommand(
      event,
      keybindings.filter(
        ({ command }) =>
          command === "terminal.dropdownNewSession" ||
          TAB_JUMP_COMMAND.test(command) ||
          (!activeTab &&
            (command === "workspace.tile.closeTab" || command === "workspace.tile.closeAllTabs")),
      ),
      { context: { terminalFocus: isTerminalFocused(), dropdownTerminalFocus: true } },
    );
    if (
      !activeTab &&
      (command === "workspace.tile.closeTab" || command === "workspace.tile.closeAllTabs")
    ) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    if (command === "terminal.dropdownNewSession") {
      event.preventDefault();
      event.stopPropagation();
      if (newSessionMachine && !event.repeat)
        useDropdownTerminalStore.getState().addTab(newSessionMachine.target);
      return true;
    }
    const tab = command === null ? null : dropdownTerminalTabAt(tabs, Number(command.at(-1)));
    if (tab === null) return false;
    // The focused shell would otherwise also read the key.
    event.preventDefault();
    event.stopPropagation();
    useDropdownTerminalStore.getState().selectTab(tab.id);
    return true;
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- session shortcuts apply while focus is in the open panel
  useEffect(() => registerCommands({}, { capture: true, onKeyDown: onSessionShortcut }), []);
  const focusTile = useEffectEvent(() => {
    if (workspace && target)
      focusActiveTile(dropdownTerminalRef(target.environmentId, workspace.id));
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- follows the keyboard while the panel is mounted, from before it takes it
  useLayoutEffect(
    () => (panelRef.current ? startDropdownFocus(panelRef.current, () => focusTile()) : undefined),
    [],
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the portaled header reserves the space occupied by the fixed window controls, and the panel stops at the docked side panel
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const navigation = document.querySelector<HTMLElement>("[data-sidebar-control]");
    const global = document.querySelector<HTMLElement>("[data-workspace-global-controls]");
    const toggle = global
      ? null
      : document.querySelector<HTMLElement>("[data-dropdown-terminal-toggle]");
    const update = () => {
      const bounds = panel.getBoundingClientRect();
      const leading = navigation ?? toggle;
      const left = leading?.clientWidth ? leading.getBoundingClientRect().right - bounds.left : 0;
      const right = global?.clientWidth ? bounds.right - global.getBoundingClientRect().left : 0;
      panel.style.setProperty("--dropdown-terminal-left", `${Math.max(0, left)}px`);
      panel.style.setProperty("--dropdown-terminal-right", `${Math.max(0, right)}px`);
    };
    const unbindCover = bindSideAreaCover(panel);
    update();
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    const stopObserving = observeResize(
      [panel, ...[navigation, global, toggle].filter((node) => node !== null)],
      update,
    );
    return () => {
      stopObserving();
      unbindCover();
    };
  }, []);
  const hasActiveTab = activeTab !== null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Closing the last terminal unmounts the focused element (or a closing confirm dialog/menu drops focus to body); keep focus on the drop-down panel so further Ctrl/Cmd+W keys stay here.
  useEffect(() => {
    if (hasActiveTab) return;
    const focusIfLost = () => {
      const panel = panelRef.current;
      if (!panel || panel.contains(document.activeElement)) return;
      const active = document.activeElement;
      if (!active || active === document.body) panel.focus({ preventScroll: true });
    };
    focusIfLost();
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget !== null) return;
      queueMicrotask(focusIfLost);
    };
    const observer = new MutationObserver(focusIfLost);
    document.addEventListener("focusout", onFocusOut, true);
    observer.observe(document.body, { childList: true });
    return () => {
      document.removeEventListener("focusout", onFocusOut, true);
      observer.disconnect();
    };
  }, [hasActiveTab]);
  const pointerStartedOutside = useRef(false);
  const insideClicks = useRef(new WeakSet<Event>());

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- dismisses on document clicks, including controls that stop propagation
  useEffect(() => {
    if (pinned) return;
    const pending: { timer?: number } = {};
    const isOutside = (event: MouseEvent) =>
      !event.composedPath().some(
        (node) =>
          node === panelRef.current ||
          (node instanceof Element &&
            // The side area sits beside the drop-down, or over it as a narrow sheet.
            (node.matches(
              "[data-incident-size], [data-incident-label], [data-dropdown-terminal-toggle], [data-window-navigation-menu], [data-context-menu], [data-side-area], [data-side-area-toggle]",
            ) ||
              (isTerminalCloseConfirmPending() &&
                node.matches(
                  '[data-slot="alert-dialog-viewport"], [data-slot="alert-dialog-backdrop"]',
                )))),
      );
    const onPointerDown = (event: PointerEvent) => {
      pointerStartedOutside.current = event.isPrimary && event.button === 0 && isOutside(event);
    };
    const onClick = (event: MouseEvent) => {
      const startedOutside = pointerStartedOutside.current;
      pointerStartedOutside.current = false;
      if (!startedOutside || event.detail === 0 || !isOutside(event)) return;
      window.clearTimeout(pending.timer);
      // Let React mark portaled clicks and let the clicked control handle its event and focus.
      pending.timer = window.setTimeout(() => {
        if (!insideClicks.current.has(event)) useDropdownTerminalStore.getState().close();
      }, 0);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(pending.timer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [pinned]);
  const drag = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null);

  // Moves the edge directly so a drag re-renders nothing until it ends.
  const dragTo = (event: ReactPointerEvent) => {
    const active = drag.current;
    const panel = panelRef.current;
    if (!active || !panel || active.pointerId !== event.pointerId) return null;
    const next = clampDropdownTerminalHeight(
      active.startHeight + event.clientY - active.startY,
      window.innerHeight,
    );
    panel.style.height = `${next}px`;
    return next;
  };

  return (
    <section
      ref={panelRef}
      aria-label="Drop-down terminal"
      tabIndex={-1}
      data-dropdown-terminal
      data-dropdown-session-theme={sessionTheme?.id}
      data-dropdown-session-palette={
        colors
          ? [
              sessionAppearance,
              colors.terminalBackground,
              colors.terminalForeground,
              colors.terminalCursor,
              colors.terminalSelection,
              sessionAccent,
            ].join("|")
          : sessionAccent
      }
      onPointerDownCapture={() => {
        pointerStartedOutside.current = false;
        makeRoomBesideSideArea();
      }}
      onFocusCapture={makeRoomBesideSideArea}
      onClickCapture={(event) => insideClicks.current.add(event.nativeEvent)}
      // The side area's full-width sheet hides the drop-down until the sheet closes.
      inert={sideSheetOpen || undefined}
      className={cn(
        "fixed left-0 right-[var(--side-area-cover-right,0px)] z-50 flex max-h-[calc(100dvh-2rem)] flex-col border-b isolate outline-none transition-transform duration-150 ease-out starting:-translate-y-full motion-reduce:transition-none [-webkit-app-region:no-drag]",
        expanded ? "inset-y-0 max-h-none" : "top-0.5",
        sideSheetOpen && "invisible",
      )}
      style={{
        ...sessionStyle,
        ...accentStyle,
        ...(expanded ? {} : { height: clampDropdownTerminalHeight(height, window.innerHeight) }),
      }}
    >
      <header className="dropdown-terminal-titlebar flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1">
        <h2 className="sr-only">Terminal</h2>
        <DropdownTerminalSessionPicker
          tabs={tabs}
          activeTab={activeTab}
          themes={themes}
          resolvedTheme={resolvedTheme}
          appAccent={appAccent}
          machineThemes={machineThemes}
          targetFor={tabTarget}
          machineKind={machineKind}
          keybindings={keybindings}
          machines={machineChoices}
          newSessionMachine={newSessionMachine}
          onAddConnection={addConnection}
        />
        {target ? (
          <SidebarComputerLocalityIcon
            onThisComputer={!target.external}
            label={
              target.external
                ? "External. Commands run on another machine."
                : "Internal. Commands run on this machine."
            }
            side="bottom"
          />
        ) : null}
        {activeTab && (
          <DropdownWorkspaceTabs
            key={activeTab.id}
            session={activeTab}
            environmentId={targetEnvironmentId}
            themes={themes}
            resolvedTheme={resolvedTheme}
            canAdd={
              root !== null && targetEnvironmentId !== null && allowed.has(targetEnvironmentId)
            }
          />
        )}
        {isElectron && (
          <div
            aria-hidden="true"
            className={cn("drag-region h-full min-w-3", !activeTab && "flex-1")}
          />
        )}
        <div className="ml-auto flex shrink-0 items-center">
          <div ref={setMinimizedTilesBar} className="contents" />
          {workspace && target && root !== null ? (
            <DropdownAreasButton
              key={workspace.id}
              owner={dropdownTerminalRef(target.environmentId, workspace.id)}
              keys={shortcutLabelForCommand(keybindings, "workspace.tile.chooseArea", {
                context: { dropdownTerminalFocus: true },
              })}
            />
          ) : null}
          <HeaderControl
            label={expanded ? "Restore drop-down height" : "Fill the window"}
            keys={shortcutLabelForCommand(keybindings, "terminal.dropdownExpand")}
            pressed={expanded}
            onClick={() => useDropdownTerminalStore.getState().toggleExpanded()}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </HeaderControl>
          <HeaderControl
            label="Pin drop-down terminal"
            keys={shortcutLabelForCommand(keybindings, "terminal.dropdownPin")}
            pressed={pinned}
            onClick={() => setPinned((value) => !value)}
          >
            {pinned ? <PinOff /> : <Pin />}
          </HeaderControl>
          {sideAreaOpen && sideAreaBeside && (
            <HeaderControl
              label="Close drop-down terminal"
              keys={shortcutLabelForCommand(keybindings, "terminal.dropdown")}
              onClick={() => {
                useDropdownTerminalStore.getState().close();
                document.querySelector<HTMLElement>("[data-side-area-toggle]")?.focus();
              }}
            >
              <X />
            </HeaderControl>
          )}
        </div>
      </header>
      {disconnected && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-destructive/45 bg-destructive/20 px-3 py-2 text-destructive-foreground"
        >
          <TriangleAlert aria-hidden className="size-5 shrink-0" />
          <strong className="text-sm font-bold">Disconnected</strong>
          <span className="text-xs text-foreground">Reconnect or choose another machine.</span>
        </div>
      )}
      {activeTab && workspace && target && root !== null ? (
        <ChosenViewEnvironment value={target.environmentId}>
          <DropdownTerminalWorkspace
            key={`${workspace.id}:${target.environmentId}`}
            sessionId={activeTab.id}
            tabId={workspace.id}
            themeId={workspace.themeId}
            target={target}
            root={root}
            themes={themes}
            sessionTheme={sessionTheme}
            covered={sideSheetOpen}
            minimizedTilesBar={minimizedTilesBar}
          />
        </ChosenViewEnvironment>
      ) : activeTab === null ? (
        <div className="m-auto flex max-h-full flex-col gap-2 overflow-y-auto p-4">
          <h3 className="text-sm font-medium">Choose computer</h3>
          {machineChoices.map(({ target, unavailable, kind }) => (
            <UnavailableReason key={target.environmentId} reason={unavailable}>
              <Button
                variant="secondary"
                size="sm"
                disabled={unavailable !== null}
                aria-description={unavailable ?? undefined}
                onClick={() => useDropdownTerminalStore.getState().addTab(target)}
              >
                <EnvironmentMachineIcon kind={kind} aria-hidden />
                {target.label}
              </Button>
            </UnavailableReason>
          ))}
          {machineChoices.length === 0 && (
            <p className="text-sm text-muted-foreground">No connected machines</p>
          )}
          <Button variant="outline" size="sm" onClick={addConnection}>
            <Plus />
            Add connection
          </Button>
        </div>
      ) : disconnected ? (
        target && workspace ? (
          <DisconnectedNotes
            owner={dropdownTerminalRef(target.environmentId, workspace.id)}
            theme={sessionTheme}
          />
        ) : null
      ) : (
        <p role="status" className="m-auto p-6 text-sm text-muted-foreground">
          {target
            ? "This machine has no starting directory for terminals."
            : "No connected machine offers a starting directory for terminals."}
        </p>
      )}
      {expanded ? null : (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize drop-down terminal"
          className="absolute inset-x-0 -bottom-1 z-10 h-2 cursor-row-resize touch-none"
          onPointerDown={(event) => {
            if (event.button !== 0 || !panelRef.current) return;
            expansion.current?.cancel();
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              pointerId: event.pointerId,
              startY: event.clientY,
              startHeight: panelRef.current.getBoundingClientRect().height,
            };
          }}
          onPointerMove={(event) => void dragTo(event)}
          onPointerUp={(event) => {
            const next = dragTo(event);
            drag.current = null;
            if (next !== null) setHeight(next);
          }}
          onPointerCancel={() => {
            drag.current = null;
            if (panelRef.current) panelRef.current.style.height = `${height}px`;
          }}
          onDoubleClick={() => setHeight(DROPDOWN_TERMINAL_DEFAULT_HEIGHT)}
        >
          <ResizeEdge orientation="horizontal" />
        </div>
      )}
      {isElectron && (
        <div
          aria-hidden="true"
          data-window-drag-strip
          className="drag-region absolute inset-x-0 top-0 z-10 h-1.5"
        />
      )}
    </section>
  );
}

/** Notes that were open stay readable while their computer is away; the other tiles need it. */
function DisconnectedNotes({
  owner,
  theme,
}: {
  readonly owner: ScopedThreadRef;
  readonly theme: ThemeDefinition | undefined;
}) {
  const open = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, owner).surfaces.some(
      (surface) => surface.kind === "view" && surface.viewId === "notes",
    ),
  );
  if (!open) return null;
  return (
    <ChosenViewEnvironment value={owner.environmentId}>
      <DropdownAreaFrame area="notes" theme={theme}>
        {viewDefinition("notes").render({
          target: { threadRef: null, draft: null },
          layout: "full",
          host: "tile",
          width: 0,
          slots: { actions: null },
        })}
      </DropdownAreaFrame>
    </ChosenViewEnvironment>
  );
}

function DropdownTerminalWorkspace({
  sessionId,
  tabId,
  themeId,
  target,
  root,
  themes,
  sessionTheme,
  covered,
  minimizedTilesBar,
}: {
  sessionId: string;
  tabId: string;
  themeId: string | undefined;
  target: DropdownTerminalTarget;
  root: string;
  themes: ReadonlyArray<ThemeDefinition>;
  sessionTheme: ThemeDefinition | undefined;
  /** The side panel's sheet hides the drop-down, but a page is drawn over the window. */
  covered: boolean;
  minimizedTilesBar: HTMLElement | null;
}) {
  const { resolvedTheme } = useTheme();
  const [themeRules] = useTerminalThemeRules();
  const terminalThemeMatches = useTerminalThemeMatches();
  const terminalThemes = useDropdownTerminalStore(
    (state) => state.tabs.find((tab) => tab.id === sessionId)?.terminalThemes,
  );
  const terminalThemeKey = (terminalId: string) =>
    tabId === sessionId ? terminalId : `${tabId}/${terminalId}`;
  const workspaceTheme = themes.find((entry) => entry.id === themeId);
  const workspaceColors = workspaceTheme
    ? (getThemeColorsForMode(workspaceTheme, resolvedTheme) ?? workspaceTheme.colors)
    : null;
  const workspaceStyle =
    workspaceTheme && workspaceColors
      ? ({
          colorScheme:
            workspaceColors === workspaceTheme.colors ? workspaceTheme.appearance : resolvedTheme,
          "--workspace-tile-surface": workspaceColors.terminalBackground,
          "--terminal-background": workspaceColors.terminalBackground,
          "--terminal-foreground": workspaceColors.terminalForeground,
          "--terminal-cursor": workspaceColors.terminalCursor,
          "--terminal-selection-background": workspaceColors.terminalSelection,
        } as CSSProperties)
      : undefined;
  const ref = dropdownTerminalRef(target.environmentId, tabId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const canOperate = useEnvironmentScope(target.environmentId, AuthTerminalOperateScope);
  const previewState = useThreadPreviewState(ref);
  const panelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, ref),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a closed tile takes the keyboard with it, and a web page does so without any event
  useEffect(() => {
    restoreDropdownFocus();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each opened or closed tile runs it again.
  }, [panelState.surfaces.length]);
  const knownSessions = useKnownTerminalSessions({
    environmentId: ref.environmentId,
    threadId: ref.threadId,
  });
  const summaryFor = (terminalId: string) =>
    knownSessions?.find((session) => session.target.terminalId === terminalId)?.state.summary ??
    null;
  const terminals = panelState.surfaces.filter(
    (surface): surface is Extract<RightPanelSurface, { kind: "terminal" }> =>
      surface.kind === "terminal",
  );
  const terminalLabelsById = new Map(
    terminals.map((surface) => [
      surface.resourceId,
      resolveTerminalSessionLabel(surface.resourceId, summaryFor(surface.resourceId)),
    ]),
  );
  const terminalActions = useThreadTerminalActions(ref);
  const moveMenu = useMoveToThreadMenu({ dropdownRef: ref, machine: target.label });
  const close = useRightPanelSurfaceClose({ threadRef: ref, terminalLabelsById });

  const addTerminal = (sourceTabId?: string) => {
    if (!canOperate) return;
    const source = terminals.find((surface) => surface.id === sourceTabId);
    const cwd =
      (source && (summaryFor(source.resourceId)?.cwd ?? source.launchContext?.cwd)) ?? root;
    const terminalId = terminalActions.allocateTerminalId();
    clearTerminalThemeMatch(terminalThemeMatchKey(ref.environmentId, ref.threadId, terminalId));
    if (terminalThemes?.[terminalThemeKey(terminalId)]) {
      useDropdownTerminalStore
        .getState()
        .setTerminalTheme(sessionId, terminalThemeKey(terminalId), undefined);
    }
    const store = useRightPanelStore.getState();
    store.openTerminal(ref, terminalId, {
      cwd,
      worktreePath: null,
      ...(source ? { inheritCwdFromTerminalId: source.resourceId } : {}),
    });
    store.applyTileAction(ref, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
    focusTerminal(ref, terminalId);
  };

  const { areas, question } = useDropdownAreas(ref);
  const focusOnOpen = useEffectEvent((canOperate: boolean) => {
    const { byThreadKey } = useRightPanelStore.getState();
    if (selectThreadRightPanelState(byThreadKey, ref).surfaces.length === 0) {
      if (canOperate) addTerminal();
      return;
    }
    if (
      !document.activeElement?.closest(
        "[data-dropdown-session-menu][data-open], [data-dropdown-theme-menu][data-open], [data-dropdown-tab-menu][data-open], [data-dropdown-session-rename]",
      )
    )
      focusActiveTile(ref);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- opening or restoring the operate grant focuses the tile that had it or starts the machine's shell
  useEffect(() => focusOnOpen(canOperate), [canOperate]);

  // Closing a session’s last tile removes the session so a new one can choose its machine.
  const workspaceMoving = useDropdownTerminalStore(
    (state) => (state.movingWorkspaceCounts[tabId] ?? 0) > 0,
  );
  const removeWorkspace = () =>
    useDropdownTerminalStore.getState().removeWorkspace(sessionId, tabId);
  const empty = panelState.surfaces.length === 0;
  // What was open while anything was: closing the last area leaves an open chooser alone.
  const [had, setHad] = useState({ surfaces: false, chooser: false });
  const chooser = useRightPanelStore((state) =>
    getTileGroups(selectThreadTileLayout(state.byThreadKey, ref)).some((group) =>
      group.tabs.some(isNewTab),
    ),
  );
  if (!empty && (!had.surfaces || had.chooser !== chooser)) setHad({ surfaces: true, chooser });
  const done = had.surfaces && !had.chooser && empty && !workspaceMoving;
  const closeDone = useEffectEvent(removeWorkspace);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- removes the session through its store once its last tile is gone
  useEffect(() => {
    if (done) closeDone();
  }, [done]);

  // A shell that exited has nothing left to confirm.
  const closeExited = (terminalId: string, _target?: unknown, sessionId?: string | null) => {
    const surface = terminals.find((entry) => entry.resourceId === terminalId);
    if (!surface) return;
    terminalActions.closeTerminalSession(terminalId, ref, sessionId);
    useRightPanelStore.getState().closeTerminal(ref, surface.id, terminalId);
  };

  const panels: TileSurfaceActions = {
    keybindings,
    getShortcutContext: () => ({
      terminalFocus: isTerminalFocused(),
      dropdownTerminalFocus: true,
      terminalOpen: true,
      previewFocus: false,
      previewOpen: false,
      editableFocus: isEditableFocused(document.activeElement),
      isWeb: !isElectron,
      isDesktop: isElectron,
    }),
    surfaces: panelState.surfaces,
    environmentId: target.environmentId,
    activeSurfaceId: panelState.activeSurfaceId,
    pendingSurfaceIds: NO_PENDING_SURFACES,
    previewSessions: previewState.sessions,
    desktopByTabId: previewState.desktopByTabId,
    terminalLabelsById,
    onActivate: (surface) => {
      useRightPanelStore.getState().activateSurface(ref, surface.id);
      if (surface.kind === "terminal") focusTerminal(ref, surface.resourceId);
    },
    onCloseSurface: close.closeSurface,
    onCloseOtherSurfaces: close.closeOtherSurfaces,
    onCloseSurfacesToRight: close.closeSurfacesToRight,
    onCloseAllSurfaces: close.closeAllSurfaces,
    onMoveSurface: (surfaceId, toIndex) =>
      useRightPanelStore.getState().moveSurface(ref, surfaceId, toIndex),
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: addTerminal,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: false,
    terminalAvailable: canOperate,
    diffAvailable: false,
    filesAvailable: false,
    pullRequestAvailable: false,
    pullRequestsAvailable: false,
    deviceAvailable: false,
    terminalMoveMenu: moveMenu,
  };

  if (!canOperate && empty) {
    return (
      <p role="status" className="m-auto p-6 text-sm text-muted-foreground">
        You can’t operate terminals on this machine.
      </p>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-dropdown-workspace-palette={workspaceTheme?.id ?? ""}
      style={workspaceStyle}
    >
      <ThreadTileWorkspace
        threadRef={ref}
        projectId={null}
        newThread={false}
        header={null}
        conversation={null}
        panels={panels}
        runningTerminalIds={selectRunningSubprocessTerminalIds(knownSessions ?? [])}
        onCloseTileSurfaces={close.closeSurfacesWithoutTerminalPrompt}
        areas={areas}
        renderChooserQuestion={question}
        onCloseLastTile={removeWorkspace}
        overlay
        minimizedTilesBar={minimizedTilesBar}
        onMaximizeOnlyTile={() => useDropdownTerminalStore.getState().toggleExpanded()}
        renderTerminalTabActions={(terminalId) => {
          const matchKey = terminalThemeMatchKey(ref.environmentId, ref.threadId, terminalId);
          const matchedRule = themeRules.find((rule) => rule.id === terminalThemeMatches[matchKey]);
          const ruleTheme = matchedRule?.themeId
            ? themes.find((entry) => entry.id === matchedRule.themeId)
            : undefined;
          return (
            <DropdownTerminalThemePicker
              terminalTab
              resolvedTheme={resolvedTheme}
              themeId={ruleTheme?.id ?? terminalThemes?.[terminalThemeKey(terminalId)]}
              themes={themes}
              onChange={(id) => {
                clearTerminalThemeMatch(matchKey);
                useDropdownTerminalStore
                  .getState()
                  .setTerminalTheme(sessionId, terminalThemeKey(terminalId), id);
              }}
            />
          );
        }}
        renderSurface={(surface, visible, layoutVersion) => {
          if (surface.kind === "view")
            return (
              <DropdownAreaFrame area={surface.viewId} theme={workspaceTheme ?? sessionTheme}>
                <ViewTile surface={surface} owner={ref} visible={visible} threadless />
              </DropdownAreaFrame>
            );
          if (surface.kind === "preview")
            return (
              <Suspense fallback={null}>
                <PreviewPanel
                  mode="embedded"
                  threadRef={ref}
                  tabId={surface.resourceId}
                  visible={visible && !covered}
                  shortcutsEnabled={visible && panelState.activeSurfaceId === surface.id}
                  layoutVersion={layoutVersion}
                />
              </Suspense>
            );
          if (surface.kind === "device")
            return (
              <DropdownAreaFrame area="device" theme={workspaceTheme ?? sessionTheme}>
                <Suspense fallback={null}>
                  <DevicePanel
                    mode="embedded"
                    threadRef={ref}
                    surface={surface}
                    visible={visible}
                    onDismissSetup={() => close.closeSurface(surface)}
                    onClose={() => close.closeSurface(surface)}
                  />
                </Suspense>
              </DropdownAreaFrame>
            );
          if (surface.kind === "files" || surface.kind === "file")
            return (
              <DropdownAreaFrame area="files" theme={workspaceTheme ?? sessionTheme}>
                <DropdownFilesTile
                  owner={ref}
                  surface={surface}
                  home={root}
                  active={visible && panelState.activeSurfaceId === surface.id}
                  keybindings={keybindings}
                />
              </DropdownAreaFrame>
            );
          if (surface.kind !== "terminal") return null;
          const matchKey = terminalThemeMatchKey(
            ref.environmentId,
            ref.threadId,
            surface.resourceId,
          );
          const matchedRule = themeRules.find((rule) => rule.id === terminalThemeMatches[matchKey]);
          const ruleOverridesTheme = Boolean(
            matchedRule?.themeId && themes.some((entry) => entry.id === matchedRule.themeId),
          );
          const theme = ruleOverridesTheme
            ? undefined
            : themes.find(
                (entry) => entry.id === terminalThemes?.[terminalThemeKey(surface.resourceId)],
              );
          const colors = theme
            ? (getThemeColorsForMode(theme, resolvedTheme) ?? theme.colors)
            : null;
          const style =
            theme && colors
              ? ({
                  colorScheme: colors === theme.colors ? theme.appearance : resolvedTheme,
                  "--terminal-background": colors.terminalBackground,
                  "--terminal-foreground": colors.terminalForeground,
                  "--terminal-cursor": colors.terminalCursor,
                  "--terminal-selection-background": colors.terminalSelection,
                } as CSSProperties)
              : undefined;
          return (
            <div
              className="h-full min-h-0"
              data-dropdown-tab-palette={theme?.id ?? ""}
              style={style}
            >
              <ThreadTerminalTile
                visible={visible}
                threadRef={ref}
                threadId={ref.threadId}
                terminalId={surface.resourceId}
                cwd={surface.launchContext?.cwd ?? summaryFor(surface.resourceId)?.cwd ?? root}
                worktreePath={null}
                {...(surface.launchContext?.inheritCwdFromTerminalId
                  ? { inheritCwdFromTerminalId: surface.launchContext.inheritCwdFromTerminalId }
                  : {})}
                terminalLabel={resolveTerminalSessionLabel(
                  surface.resourceId,
                  summaryFor(surface.resourceId),
                )}
                keybindings={keybindings}
                onCloseTerminal={closeExited}
                moveMenu={moveMenu(surface.resourceId)}
              />
            </div>
          );
        }}
      />
    </div>
  );
}
