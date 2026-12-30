import { ProfileRow } from "../../profiles/ProfileRow";
import { WorkspaceHistoryButton } from "../reviews/WorkspaceHistoryButton";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  Clock3Icon,
  QrCodeIcon,
  Ellipsis,
  SettingsIcon,
  SlashIcon,
} from "lucide-react";
import type { ReactNode, Ref } from "react";
import { memo, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { cn } from "../../lib/utils";
import { WeavewingMark } from "../WeavewingMark";
import { openCommandPalette } from "../../commandPaletteBus";
import { openConnectWizard, PAIR_ACTION_LABEL } from "../settings/environments/connectWizardStore";
import { SidebarStageBackdrop, useSidebarStageBackdropVariant } from "../SidebarStageBackdrop";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarUsageLimits } from "./SidebarUsageLimits";
import { SidebarMachineWarning } from "./SidebarMachineWarning";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { observeResize } from "~/lib/observeResize";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const backdropVariant = useSidebarStageBackdropVariant(useEnvironmentIdentificationMode());

  return (
    <div
      data-sidebar-titlebar
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      {/* Wide layouts draw the cluster fixed in the window; the mobile sheet covers it. */}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)+1px-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <TitlebarControls
          onBackdrop={backdropVariant !== null}
          collapser={
            <SidebarTrigger
              variant={backdropVariant ? "media-navigation" : "ghost"}
              className="relative top-auto translate-y-0"
              aria-label="Toggle main sidebar"
            />
          }
        />
      </div>
    </div>
  );
});

function TitlebarWordmark({ probe = false }: { probe?: boolean }) {
  return (
    <span
      data-titlebar-wordmark
      data-titlebar-wordmark-probe={probe || undefined}
      className={cn(
        "drag-region min-w-max shrink-0 px-1.5 text-base leading-7 font-medium tracking-tight",
        !probe && "max-[501px]:hidden",
      )}
    >
      <span className="text-sidebar-muted-foreground">weave</span>
      <span className="text-(--weavewing-yellow)">wing</span>
    </span>
  );
}

/** Reports the wordmark's rendered width so content headers can clear the fixed title-bar cluster. */
export function TitlebarWidthProbe({
  onWordmarkWidthChange,
}: {
  onWordmarkWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) =>
    observeResize(probe, ([entry]) => {
      if (entry) onWordmarkWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max"
      ref={observeWidth}
    >
      <TitlebarWordmark probe />
    </div>
  );
}

/**
 * The window controls keep their arrangement independently of the sidebar.
 */
export function TitlebarControls({
  collapser,
  onBackdrop,
  compact = false,
  terminalControl,
  terminalOverflowControl,
}: {
  collapser: ReactNode;
  onBackdrop: boolean;
  compact?: boolean;
  terminalControl?: ReactNode;
  terminalOverflowControl?: ReactNode;
}) {
  const canBack = useCanNavigateHistory("back");
  const canForward = useCanNavigateHistory("forward");
  const overflowTrigger = useRef<HTMLButtonElement>(null);
  const [historyAnchor, setHistoryAnchor] = useState<HTMLElement | null>(null);
  const openPairing = useOpenPairing();
  return (
    <div className="pointer-events-none flex items-center">
      <div className="pointer-events-auto flex shrink-0 items-center [-webkit-app-region:no-drag]">
        {collapser}
        {terminalControl && (
          <div
            data-window-action="terminal"
            className="pointer-events-auto flex shrink-0 [-webkit-app-region:no-drag]"
          >
            {terminalControl}
          </div>
        )}
        <TitlebarWordmark />
      </div>
      <div
        className={cn(
          "pointer-events-auto flex items-center [-webkit-app-region:no-drag]",
          !compact && "max-[980px]:hidden",
        )}
      >
        <div data-window-action="back" className="flex">
          <HistoryNavigationButton direction="back" onBackdrop={onBackdrop} />
        </div>
        <div data-window-action="forward" className="flex">
          <HistoryNavigationButton direction="forward" onBackdrop={onBackdrop} />
        </div>
        <div data-window-action="recent" className="flex">
          <WorkspaceHistoryButton
            overflowAnchor={historyAnchor}
            onCloseOverflow={() => setHistoryAnchor(null)}
          />
        </div>
      </div>
      <div
        data-window-action="palette"
        className="pointer-events-auto flex shrink-0 [-webkit-app-region:no-drag]"
      >
        <CommandPaletteMarkButton onBackdrop={onBackdrop} />
      </div>
      <div
        data-window-action="pair"
        className="pointer-events-auto flex shrink-0 [-webkit-app-region:no-drag]"
      >
        <PairDeviceButton onBackdrop={onBackdrop} />
      </div>
      {compact && (
        <div className="workspace-window-overflow pointer-events-auto shrink-0 [-webkit-app-region:no-drag]">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  ref={overflowTrigger}
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Window controls"
                  data-window-navigation-menu
                />
              }
            >
              <Ellipsis />
            </MenuTrigger>
            <MenuPopup align="start" data-window-navigation-menu>
              <div data-window-overflow-action="back">
                <MenuItem disabled={!canBack} onClick={() => navigateHistory("back")}>
                  <ArrowLeftIcon /> Go back
                </MenuItem>
              </div>
              <div data-window-overflow-action="forward">
                <MenuItem disabled={!canForward} onClick={() => navigateHistory("forward")}>
                  <ArrowRightIcon /> Go forward
                </MenuItem>
              </div>
              <div data-window-overflow-action="recent">
                <MenuItem
                  onClick={() =>
                    requestAnimationFrame(() => setHistoryAnchor(overflowTrigger.current))
                  }
                >
                  <Clock3Icon /> Recent Threads
                </MenuItem>
              </div>
              <div data-window-overflow-action="palette">
                <MenuItem onClick={() => requestAnimationFrame(() => openCommandPalette())}>
                  <WeavewingMark /> Command palette
                </MenuItem>
              </div>
              <div data-window-overflow-action="pair">
                <MenuItem onClick={openPairing}>
                  <QrCodeIcon /> {PAIR_ACTION_LABEL}
                </MenuItem>
              </div>
              {terminalOverflowControl && (
                <div data-window-overflow-action="terminal">{terminalOverflowControl}</div>
              )}
            </MenuPopup>
          </Menu>
        </div>
      )}
    </div>
  );
}

/** Opens Settings → Environments with the pairing wizard on its first step. */
function useOpenPairing() {
  const navigate = useNavigate();
  return () => {
    openConnectWizard();
    void navigate({ to: "/settings/connections" });
  };
}

function PairDeviceButton({ onBackdrop }: { onBackdrop: boolean }) {
  const openPairing = useOpenPairing();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={PAIR_ACTION_LABEL}
            className={onBackdrop ? "relative top-auto translate-y-0" : undefined}
            onClick={openPairing}
            size="icon-sm"
            variant={onBackdrop ? "media-navigation" : "ghost"}
          />
        }
      >
        <QrCodeIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{PAIR_ACTION_LABEL}</TooltipPopup>
    </Tooltip>
  );
}

function CommandPaletteMarkButton({ onBackdrop }: { onBackdrop: boolean }) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "commandPalette.toggle", {
    preferDirect: true,
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label="Command palette"
            className={onBackdrop ? "relative top-auto translate-y-0" : undefined}
            onClick={() => openCommandPalette()}
            size="icon-sm"
            variant={onBackdrop ? "media-navigation" : "ghost"}
          />
        }
      >
        <WeavewingMark
          aria-hidden
          // The mark's thin green and yellow strokes vanish on the light backdrop without a tile.
          className={cn("size-5", onBackdrop && "rounded-md bg-background/85 p-0.5")}
        />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        Command palette{shortcutLabel ? ` (${shortcutLabel})` : ""}
      </TooltipPopup>
    </Tooltip>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const label = direction === "back" ? "Go back" : "Go forward";
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className={onBackdrop ? "relative top-auto translate-y-0" : undefined}
            disabled={!enabled}
            onClick={() => navigateHistory(direction)}
            size="icon-sm"
            variant={onBackdrop ? "media-navigation" : "ghost"}
          />
        }
      >
        <Icon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {label}
        {shortcutLabel ? ` (${shortcutLabel})` : ""}
      </TooltipPopup>
    </Tooltip>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  onClick,
  children,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  children?: ReactNode;
}) {
  return (
    <SidebarMenuItem className={children ? "flex min-w-0 flex-1 items-center" : "shrink-0"}>
      <div className="shrink-0">
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
                {icon}
              </SidebarMenuButton>
            }
          />
          <TooltipPopup side="top">{label}</TooltipPopup>
        </Tooltip>
      </div>
      {children}
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu({
  workspaceControlsRef,
}: {
  workspaceControlsRef: Ref<HTMLDivElement>;
}) {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebar();
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname),
  });
  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const handleSettingsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings" });
  };

  const handleBackClick = () => {
    closeMobileSidebar();
    void navigateToMainApp();
  };

  return (
    <SidebarMenu className="flex-row items-center">
      {isOnUtilityPage ? (
        <SidebarMenuItem className="min-w-0 flex-1">
          <SidebarMenuButton onClick={handleBackClick}>
            <ArrowLeftIcon />
            <span>Back</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : (
        <>
          <SidebarUtilityItem
            icon={<SettingsIcon />}
            label="Settings"
            onClick={handleSettingsClick}
          />
          <SidebarMenuItem className="w-auto shrink-0">
            <div ref={workspaceControlsRef} className="flex" />
          </SidebarMenuItem>
          <SidebarUtilityItem
            icon={<SlashIcon aria-hidden />}
            label="Shortcut reference"
            onClick={() => {
              closeMobileSidebar();
              useToolSidebarStore
                .getState()
                .dispatch({ type: "pressStripView", view: "shortcut-reference" });
            }}
          />
          <SidebarUsageLimits onOpen={closeMobileSidebar} />
        </>
      )}
      <SidebarThreadUndoNotice />
      <SidebarUpdatePill />
    </SidebarMenu>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  workspaceControlsRef,
}: {
  workspaceControlsRef: Ref<HTMLDivElement>;
}) {
  return (
    <SidebarFooter>
      <SidebarProviderUpdatePill />
      <SidebarUpdateArchitectureWarning />
      <SidebarMachineWarning />
      <ProfileRow />
      <SidebarUtilityMenu workspaceControlsRef={workspaceControlsRef} />
    </SidebarFooter>
  );
});
