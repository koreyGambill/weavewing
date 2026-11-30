import type { SidebarThreadRowItems } from "@t3tools/contracts/settings";

export const THREAD_ROW_ITEMS = {
  glyph: { label: "Thread glyph", visible: true },
  project: { label: "Project", visible: true },
  provider: { label: "Provider", visible: true },
  environment: { label: "Environment", visible: true },
  branchName: { label: "Branch name on cards", visible: false },
  terminals: { label: "Running terminals", visible: true },
  pullRequests: { label: "Pull requests", visible: true },
  activityTime: { label: "Activity time", visible: true },
} as const;

export type ThreadRowItem = keyof typeof THREAD_ROW_ITEMS;

export const THREAD_ROW_ITEM_KEYS = Object.keys(THREAD_ROW_ITEMS) as ThreadRowItem[];

/** Resolve a display preference against the layout's shipped default. */
export function threadRowItemVisible(items: SidebarThreadRowItems, key: ThreadRowItem): boolean {
  return items[key] ?? THREAD_ROW_ITEMS[key].visible;
}
