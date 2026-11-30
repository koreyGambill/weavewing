import type { ClientSettings } from "@t3tools/contracts";
import {
  isDefaultThreadRowItems,
  resolveThreadRowLayout,
  type ThreadRowItemSettings,
  type ThreadRowLayout,
} from "@t3tools/client-runtime/state/sidebar-row-items";

type SidebarRowSettings = Pick<
  ClientSettings,
  "sidebarRowItems" | "sidebarRowItemOrder" | "sidebarRowDetailsLine" | "boringSidebarMultilineRows"
>;

function sidebarRowItemSettings(settings: SidebarRowSettings): ThreadRowItemSettings {
  return { placements: settings.sidebarRowItems, order: settings.sidebarRowItemOrder };
}

export function sidebarRowDetailsLineEnabled(settings: SidebarRowSettings): boolean {
  return settings.sidebarRowDetailsLine ?? settings.boringSidebarMultilineRows;
}

export function resolveSidebarRowLayout(settings: SidebarRowSettings): ThreadRowLayout {
  return resolveThreadRowLayout(
    sidebarRowItemSettings(settings),
    sidebarRowDetailsLineEnabled(settings),
  );
}

export function isDefaultSidebarRowLayout(settings: SidebarRowSettings): boolean {
  return (
    settings.sidebarRowDetailsLine === null &&
    isDefaultThreadRowItems(sidebarRowItemSettings(settings))
  );
}

export const RESET_SIDEBAR_ROW_LAYOUT = {
  sidebarRowDetailsLine: null,
  sidebarRowItems: {},
  sidebarRowItemOrder: [],
} satisfies Partial<ClientSettings>;
