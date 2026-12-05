import { useAtomValue } from "@effect/atom-react";
import { selectRunningSubprocessTerminalIds } from "@t3tools/client-runtime/state/terminal";
import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  type KeybindingCommand,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";

import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabels";
import * as Schema from "effect/Schema";
import {
  Check,
  ChevronDown,
  Layers,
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

import {
  clampDropdownTerminalHeight,
  DROPDOWN_TERMINAL_DEFAULT_HEIGHT,
  dropdownTerminalRef,
  dropdownTerminalTabAt,
  dropdownTerminalTarget,
  dropdownTerminalToFocus,
} from "../dropdownTerminal.logic";
import {
  activeDropdownTerminalTab,
  type DropdownTerminalTab,
  type DropdownTerminalTarget,
  useDropdownTerminalStore,
} from "../dropdownTerminalStore";
import { isElectron } from "../env";
import { useDefaultFolderEnvironmentId } from "../hooks/useScratchProject";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { useTheme } from "../hooks/useTheme";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { confirmTerminalClose, isTerminalCloseConfirmPending } from "../lib/terminalCloseConfirm";
import { cancelTerminalFocus, focusTerminal, isTerminalFocused } from "../lib/terminalFocus";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { usePanelExpansionMotion } from "../panelAnimations";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
  type RightPanelSurface,
} from "../rightPanelStore";
import { registerCommands } from "../shortcuts/dispatcher";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { useKnownTerminalSessions } from "../state/terminalSessions";
import {
  BUILT_IN_THEMES,
  environmentThemeDefinitionsAtom,
  getCustomThemes,
  getThemeColorsForMode,
  subscribeToCustomThemes,
  type ThemeDefinition,
} from "../themePalette";
import { CONVERSATION_TAB_ID } from "../threadTileLayout";
import { makeRoomForDropdownTerminal, useToolSidebarStore } from "../toolSidebarStore";
import { ThreadTileWorkspace } from "./chat/ThreadTileWorkspace";
import { SIDE_AREA_WIDE_MEDIA_QUERY } from "./ToolSidebar.logic";
import type { TileSurfaceActions } from "./SurfaceTabContent";
import { useMoveToThreadMenu } from "./terminal/useTerminalMoveMenus";
import { useThreadTerminalActions } from "./terminal/useThreadTerminalActions";
import ThreadTerminalTile from "./ThreadTerminalTile";
import { Button } from "./ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const HEIGHT_STORAGE_KEY = "t3code:dropdown-terminal-height";
const PIN_STORAGE_KEY = "t3code:dropdown-terminal-pinned";
const NO_PENDING_SURFACES: ReadonlySet<string> = new Set();
const TAB_JUMP_COMMAND = /^terminal\.dropdownTab\.[1-9]$/;
const noop = () => {};

/** Owns the toggle key and mounts the panel only while it is open. */
export function DropdownTerminalHost() {
  const open = useDropdownTerminalStore((state) => state.open);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the app-wide toggle key once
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
  activeTab,
  theme,
  themes,
}: {
  activeTab: DropdownTerminalTab;
  theme: ThemeDefinition | undefined;
  themes: ReadonlyArray<ThemeDefinition>;
}) {
  const selectedLabel = theme?.label ?? "Use app theme";
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Session theme"
                  aria-description={selectedLabel}
                />
              }
            />
          }
        >
          <Palette />
        </TooltipTrigger>
        <TooltipPopup>Session theme ({selectedLabel})</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" aria-label="Session theme">
        <MenuRadioGroup
          value={theme?.id ?? ""}
          onValueChange={(id) =>
            useDropdownTerminalStore.getState().setTabTheme(activeTab.id, id || undefined)
          }
        >
          <MenuRadioItem value="" closeOnClick>
            <span className="flex items-center justify-between gap-3">
              Use app theme
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
          {themes.map((entry) => (
            <MenuRadioItem key={entry.id} value={entry.id} closeOnClick>
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden
                  className="size-3 shrink-0 rounded-full border border-current"
                  style={{ backgroundColor: entry.colors.terminalBackground }}
                />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function DropdownTerminalSessionPicker(props: {
  tabs: readonly DropdownTerminalTab[];
  activeTab: DropdownTerminalTab;
  targetFor: (tab: DropdownTerminalTab) => DropdownTerminalTarget | null;
  keybindings: ResolvedKeybindingsConfig;
  machines: readonly { target: DropdownTerminalTarget; unavailable: string | null }[];
  threadMachine: DropdownTerminalTarget | undefined;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const skipTriggerFocus = useRef(false);
  const target = props.targetFor(props.activeTab);
  const machineLabel = target?.label ?? "Choose machine";
  const label = props.activeTab.name ?? "Unnamed session";
  const rename = () => {
    skipTriggerFocus.current = true;
    setRenamingId(props.activeTab.id);
  };
  const search = query.trim().toLocaleLowerCase();
  const sessions = props.tabs
    .map((tab, index) => {
      const machine = props.targetFor(tab)?.label ?? "Choose machine";
      const label = tab.name ?? "Unnamed session";
      const shortcut = index < 8 ? index + 1 : index === props.tabs.length - 1 ? 9 : null;
      return { tab, machine, label, shortcut };
    })
    .filter(({ label, machine }) => `${machine} | ${label}`.toLocaleLowerCase().includes(search));
  const selectSession = (id: string) => {
    skipTriggerFocus.current = id !== props.activeTab.id;
    useDropdownTerminalStore.getState().selectTab(id);
  };
  const addSession = () => {
    skipTriggerFocus.current = true;
    useDropdownTerminalStore.getState().addTab(target, undefined, query);
  };
  const selectMachine = (choice: DropdownTerminalTarget) => {
    skipTriggerFocus.current = choice.environmentId !== target?.environmentId;
    useDropdownTerminalStore.getState().setTabTarget(props.activeTab.id, choice);
  };
  if (renamingId === props.activeTab.id)
    return (
      <input
        aria-label="Session name"
        autoFocus
        defaultValue={props.activeTab.name ?? ""}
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
            event.currentTarget.value = props.activeTab.name ?? "";
            event.currentTarget.blur();
          }
        }}
      />
    );

  return (
    <Menu
      open={open}
      onOpenChange={(open) => {
        setOpen(open);
        if (open) {
          if (target)
            cancelTerminalFocus(dropdownTerminalRef(target.environmentId, props.activeTab.id));
          setQuery("");
          skipTriggerFocus.current = false;
        }
      }}
      onOpenChangeComplete={(open) => {
        if (open || !skipTriggerFocus.current || renamingId !== null || !target) return;
        const ref = dropdownTerminalRef(target.environmentId, props.activeTab.id);
        const { byThreadKey } = useRightPanelStore.getState();
        const terminalId = dropdownTerminalToFocus(
          selectThreadTileLayout(byThreadKey, ref),
          selectThreadRightPanelState(byThreadKey, ref).surfaces,
        );
        if (terminalId !== null) focusTerminal(ref, terminalId);
      }}
    >
      <MenuTrigger
        aria-label={`Terminal session: ${machineLabel} | ${label}`}
        render={
          <Button
            variant={target?.external ? "warning-outline" : "secondary"}
            size="compact"
            className="max-w-72 min-w-0"
            onKeyDown={(event) => {
              if (event.key === "F2") {
                event.preventDefault();
                rename();
              }
            }}
          />
        }
      >
        <Layers />
        <span className="min-w-0 truncate">
          {machineLabel} <span className="text-muted-foreground">|</span> {label}
        </span>
        <ChevronDown />
      </MenuTrigger>
      <MenuPopup
        aria-label="Terminal sessions"
        data-dropdown-session-menu
        align="start"
        className="w-64"
        finalFocus={() => !skipTriggerFocus.current}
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
                : sessions.find(({ tab }) => tab.id === props.activeTab.id);
              if (next) selectSession(next.tab.id);
            } else if (search) addSession();
            setOpen(false);
          }}
        />
        <MenuRadioGroup value={props.activeTab.id} onValueChange={selectSession}>
          {sessions.map(({ tab, machine, label, shortcut }) => {
            const keys = shortcut
              ? shortcutLabelForCommand(
                  props.keybindings,
                  `terminal.dropdownTab.${shortcut}` as KeybindingCommand,
                )
              : null;
            return (
              <MenuRadioItem
                key={tab.id}
                value={tab.id}
                closeOnClick
                aria-label={`${machine} | ${label}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {tab.id === props.activeTab.id ? <Check /> : <Layers />}
                  <span className="min-w-0 flex-1 truncate">
                    {machine} <span className="text-muted-foreground">|</span> {label}
                  </span>
                  {keys && <MenuShortcut>{keys}</MenuShortcut>}
                </span>
              </MenuRadioItem>
            );
          })}
          {sessions.length === 0 && <MenuItem disabled>No matching sessions</MenuItem>}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem onClick={addSession}>
          <Plus />
          {query.trim() ? `Create “${query.trim()}”` : "New session"}
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger>
            <SquareTerminal />
            Run on machine
          </MenuSubTrigger>
          <MenuSubPopup finalFocus={() => !skipTriggerFocus.current}>
            {props.threadMachine && (
              <>
                <MenuItem onClick={() => selectMachine(props.threadMachine!)}>
                  Use current thread’s machine
                </MenuItem>
                <MenuSeparator />
              </>
            )}
            {props.machines.map(({ target: machine, unavailable }) => (
              <MenuItem
                key={machine.environmentId}
                disabled={unavailable !== null}
                onClick={() => selectMachine(machine)}
              >
                <span className="min-w-0 wrap-anywhere">{machine.label}</span>
                {unavailable && <MenuItemDetail>{unavailable}</MenuItemDetail>}
                {machine.environmentId === target?.environmentId && <Check aria-label="Selected" />}
              </MenuItem>
            ))}
            {props.machines.length === 0 && <MenuItem disabled>No connected machines</MenuItem>}
          </MenuSubPopup>
        </MenuSub>
        <MenuItem onClick={rename}>
          <Pencil />
          Rename session
        </MenuItem>
        {target && (
          <CloseDropdownSessionItem tab={props.activeTab} environmentId={target.environmentId} />
        )}
      </MenuPopup>
    </Menu>
  );
}

/** Closes every terminal in the tab, asking first when one is running a command. */
function CloseDropdownSessionItem(props: {
  tab: DropdownTerminalTab;
  environmentId: EnvironmentId;
}) {
  const ref = dropdownTerminalRef(props.environmentId, props.tab.id);
  const knownSessions = useKnownTerminalSessions({
    environmentId: ref.environmentId,
    threadId: ref.threadId,
  });
  const surfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, ref).surfaces,
  );
  const terminalLabelsById = new Map(
    surfaces.flatMap((surface) =>
      surface.kind === "terminal"
        ? [
            [
              surface.resourceId,
              resolveTerminalSessionLabel(
                surface.resourceId,
                knownSessions?.find((session) => session.target.terminalId === surface.resourceId)
                  ?.state.summary ?? null,
              ),
            ] as const,
          ]
        : [],
    ),
  );
  const close = useRightPanelSurfaceClose({ threadRef: ref, terminalLabelsById });
  const closeTab = async () => {
    const terminals = [...terminalLabelsById].map(([terminalId, label]) => ({ terminalId, label }));
    if (terminals.length > 0 && !(await confirmTerminalClose(ref, terminals))) return;
    close.closeSurfacesWithoutTerminalPrompt(surfaces);
    useDropdownTerminalStore.getState().removeTab(props.tab.id);
  };
  return (
    <MenuItem variant="destructive" onClick={() => void closeTab()}>
      <X />
      Close session
    </MenuItem>
  );
}

function DropdownTerminalPanel() {
  const expanded = useDropdownTerminalStore((state) => state.expanded);
  const sideAreaOpen = useToolSidebarStore((state) => state.open);
  const sideAreaBeside = useMediaQuery(SIDE_AREA_WIDE_MEDIA_QUERY);
  const sideSheetOpen = sideAreaOpen && !sideAreaBeside;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening the drop-down asks the side area, a separate store, to make room for it.
  useEffect(() => makeRoomForDropdownTerminal(), []);
  const [pinned, setPinned] = useLocalStorage(PIN_STORAGE_KEY, false, Schema.Boolean);
  const togglePinFromShortcut = useEffectEvent(() => setPinned((value) => !value));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pin command is available while the panel is open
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
  const { resolvedTheme } = useTheme();
  const themes = [...BUILT_IN_THEMES, ...customThemes, ...environmentThemes];
  const sessionTheme = themes.find((entry) => entry.id === activeTab.themeId);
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
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const defaultEnvironmentId = useDefaultFolderEnvironmentId(environments);
  const threadRef = useThreadRouteRef();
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
  const target = tabTarget(activeTab);
  const targetEnvironmentId = target?.environmentId ?? null;
  const environment = environments.find((entry) => entry.environmentId === targetEnvironmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tab remembers its machine as last seen, so it keeps it across disconnects and restarts
  useEffect(() => {
    const saved = activeTab.target;
    if (
      target !== null &&
      (saved === null || saved.label !== target.label || saved.external !== target.external)
    ) {
      useDropdownTerminalStore.getState().setTabTarget(activeTab.id, target);
    }
  }, [activeTab.id, activeTab.target, target]);
  const disconnected =
    targetEnvironmentId !== null && environment?.connection.phase !== "connected";
  const terminalHome = (entry: (typeof environments)[number] | undefined) =>
    entry?.connection.phase === "connected"
      ? (entry.serverConfig?.homeDirectory ?? entry.serverConfig?.scratchWorkspaceRoot ?? null)
      : null;
  const root = terminalHome(environment);
  const machineChoices = connected.map((entry) => ({
    target: dropdownTerminalTarget(entry, primaryEnvironmentId, isElectron),
    unavailable: !terminalHome(entry)
      ? "No starting directory"
      : !allowed.has(entry.environmentId)
        ? "Terminal permission required"
        : null,
  }));
  const threadChoice = machineChoices.find(
    (choice) =>
      choice.target.environmentId === threadRef?.environmentId && choice.unavailable === null,
  );
  const panelRef = useRef<HTMLElement>(null);
  const { animation: expansion } = usePanelExpansionMotion(panelRef, expanded, "top left");
  const jumpToTab = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.target instanceof Node) || !panelRef.current?.contains(event.target)) return false;
    const command = resolveShortcutCommand(
      event,
      keybindings.filter((binding) => TAB_JUMP_COMMAND.test(binding.command)),
      { context: { terminalFocus: isTerminalFocused(), dropdownTerminalFocus: true } },
    );
    const tab = command === null ? null : dropdownTerminalTabAt(tabs, Number(command.at(-1)));
    if (tab === null) return false;
    // The focused shell would otherwise also read the key.
    event.preventDefault();
    event.stopPropagation();
    useDropdownTerminalStore.getState().selectTab(tab.id);
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tab jump keys apply while focus is in the open panel
  useEffect(() => registerCommands({}, { capture: true, onKeyDown: jumpToTab }), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the portaled header reserves the space occupied by the fixed window controls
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
    update();
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    return observeResize(
      [panel, ...[navigation, global, toggle].filter((node) => node !== null)],
      update,
    );
  }, []);
  const pointerStartedOutside = useRef(false);
  const insideClicks = useRef(new WeakSet<Event>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses on document clicks, including controls that stop propagation
  useEffect(() => {
    if (pinned) return;
    let pending: number | undefined;
    const isOutside = (event: MouseEvent) =>
      !event.composedPath().some(
        (node) =>
          node === panelRef.current ||
          (node instanceof Element &&
            // The side area sits beside the drop-down, or over it as a narrow sheet.
            (node.matches(
              "[data-dropdown-terminal-toggle], [data-window-navigation-menu], [data-context-menu], [data-side-area], [data-side-area-toggle]",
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
      window.clearTimeout(pending);
      // Let React mark portaled clicks and let the clicked control handle its event and focus.
      pending = window.setTimeout(() => {
        if (!insideClicks.current.has(event)) useDropdownTerminalStore.getState().close();
      }, 0);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(pending);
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
            ].join("|")
          : undefined
      }
      onPointerDownCapture={() => {
        pointerStartedOutside.current = false;
        makeRoomForDropdownTerminal();
      }}
      onFocusCapture={makeRoomForDropdownTerminal}
      onClickCapture={(event) => insideClicks.current.add(event.nativeEvent)}
      // The side area's full-width sheet hides the drop-down until the sheet closes.
      inert={sideSheetOpen || undefined}
      className={cn(
        "fixed left-0 right-[var(--side-area-cover-right,0px)] top-0 z-50 flex max-h-[calc(100dvh-2rem)] flex-col border-b isolate outline-none transition-transform duration-150 ease-out starting:-translate-y-full motion-reduce:transition-none [-webkit-app-region:no-drag]",
        expanded && "bottom-0 max-h-none",
        sideSheetOpen && "invisible",
      )}
      style={{
        ...sessionStyle,
        ...(expanded ? {} : { height: clampDropdownTerminalHeight(height, window.innerHeight) }),
      }}
    >
      <header className="dropdown-terminal-titlebar flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1">
        <h2 className="sr-only">Terminal</h2>
        <DropdownTerminalSessionPicker
          tabs={tabs}
          activeTab={activeTab}
          targetFor={tabTarget}
          keybindings={keybindings}
          machines={machineChoices}
          threadMachine={threadChoice?.target}
        />
        <DropdownTerminalThemePicker activeTab={activeTab} theme={sessionTheme} themes={themes} />
        {isElectron && <div aria-hidden="true" className="drag-region h-full min-w-3 flex-1" />}
        <div className="ml-auto flex shrink-0 items-center">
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
      {(disconnected || target?.external) && (
        <div
          role={disconnected ? "status" : undefined}
          className={cn(
            "flex shrink-0 items-center gap-2 border-b px-3 py-2",
            disconnected
              ? "border-destructive/45 bg-destructive/20 text-destructive-foreground"
              : "border-warning/45 bg-warning/25 text-warning-foreground",
          )}
        >
          <TriangleAlert aria-hidden className="size-5 shrink-0" />
          <strong className="text-sm font-bold">
            {disconnected ? "Disconnected" : "External"}
          </strong>
          <span className="text-xs text-foreground">
            {disconnected
              ? "Reconnect or choose another machine."
              : "Commands run on another machine."}
          </span>
        </div>
      )}
      {target && root !== null ? (
        <DropdownTerminalWorkspace
          key={`${activeTab.id}:${target.environmentId}`}
          tabId={activeTab.id}
          target={target}
          root={root}
        />
      ) : disconnected ? null : (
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
          className="absolute inset-x-0 -bottom-1 z-10 h-2 cursor-row-resize touch-none hover:bg-border"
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
        />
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

function DropdownTerminalWorkspace({
  tabId,
  target,
  root,
}: {
  tabId: string;
  target: DropdownTerminalTarget;
  root: string;
}) {
  const ref = dropdownTerminalRef(target.environmentId, tabId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const canOperate = useEnvironmentScope(target.environmentId, AuthTerminalOperateScope);
  const panelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, ref),
  );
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
    const store = useRightPanelStore.getState();
    store.openTerminal(ref, terminalId, {
      cwd,
      worktreePath: null,
      ...(source ? { inheritCwdFromTerminalId: source.resourceId } : {}),
    });
    store.applyTileAction(ref, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
    focusTerminal(ref, terminalId);
  };

  const focusOnOpen = useEffectEvent(() => {
    const store = useRightPanelStore.getState();
    const terminalId = dropdownTerminalToFocus(
      selectThreadTileLayout(store.byThreadKey, ref),
      selectThreadRightPanelState(store.byThreadKey, ref).surfaces,
    );
    if (terminalId === null) addTerminal();
    else if (!document.activeElement?.closest("[data-dropdown-session-menu][data-open]")) {
      focusTerminal(ref, terminalId);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening or restoring the operate grant focuses or starts the machine's shell
  useEffect(() => {
    if (canOperate) focusOnOpen();
  }, [canOperate]);

  // Closing a tab's last terminal closes the tab; the only tab hides the drop-down instead.
  const [hadTerminals, setHadTerminals] = useState(false);
  if (terminals.length > 0 && !hadTerminals) setHadTerminals(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the panel through its store once its last terminal is gone
  useEffect(() => {
    if (hadTerminals && terminals.length === 0)
      useDropdownTerminalStore.getState().removeTab(tabId);
  }, [hadTerminals, tabId, terminals.length]);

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
    previewSessions: {},
    desktopByTabId: {},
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

  if (!canOperate && terminals.length === 0) {
    return (
      <p role="status" className="m-auto p-6 text-sm text-muted-foreground">
        You can’t operate terminals on this machine.
      </p>
    );
  }

  return (
    <ThreadTileWorkspace
      threadRef={ref}
      projectId={null}
      newThread={false}
      header={null}
      conversation={null}
      panels={panels}
      runningTerminalIds={selectRunningSubprocessTerminalIds(knownSessions ?? [])}
      onCloseTileSurfaces={close.closeSurfacesWithoutTerminalPrompt}
      terminalsOnly
      overlay
      onMaximizeOnlyTile={() => useDropdownTerminalStore.getState().toggleExpanded()}
      renderSurface={(surface, visible) =>
        surface.kind === "terminal" ? (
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
        ) : null
      }
    />
  );
}
