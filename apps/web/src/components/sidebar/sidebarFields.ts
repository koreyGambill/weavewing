import type { SidebarList } from "@weave/contracts/settings";

/** Every field a row or heading can show, with the density that shows it from the start. */
export const SIDEBAR_FIELDS = [
  { id: "need", label: "What it needs", part: "Row", compact: false, detailed: false },
  { id: "reply", label: "Unread reply", part: "Row", compact: false, detailed: false },
  { id: "time", label: "Time", part: "Row", compact: true, detailed: true },
  { id: "wrap", label: "Wrap titles", part: "Row", compact: false, detailed: false },
  // Both off is the normal size. Two switches, as saved lists already hold the first of them.
  { id: "small", label: "Small", part: "Title size", compact: false, detailed: false },
  { id: "extraSmall", label: "Extra small", part: "Title size", compact: false, detailed: false },
  { id: "numbers", label: "Numbers", part: "Row", compact: false, detailed: false },
  { id: "project", label: "Project", part: "Details", compact: false, detailed: false },
  { id: "branch", label: "Branch", part: "Details", compact: false, detailed: true },
  { id: "pullRequests", label: "Pull requests", part: "Details", compact: false, detailed: true },
  { id: "arc", label: "Arcs", part: "Details", compact: false, detailed: true },
  { id: "changes", label: "Changes", part: "Details", compact: false, detailed: false },
  { id: "agents", label: "Agents", part: "Details", compact: false, detailed: false },
  { id: "provider", label: "Provider", part: "Details", compact: false, detailed: false },
  { id: "machine", label: "Machine", part: "Details", compact: false, detailed: false },
  { id: "locality", label: "Computer arrow", part: "Details", compact: true, detailed: true },
  { id: "terminal", label: "Terminals", part: "Details", compact: false, detailed: false },
  { id: "automation", label: "Automation", part: "Details", compact: false, detailed: false },
  { id: "labels", label: "Labels", part: "Details", compact: false, detailed: false },
  {
    id: "summary",
    label: "How a folder is going",
    part: "When closed",
    compact: true,
    detailed: true,
  },
  { id: "symbols", label: "Thread symbols", part: "When closed", compact: true, detailed: true },
  {
    id: "closedNeed",
    label: "A folder's question",
    part: "When closed",
    compact: false,
    detailed: false,
  },
] as const;
export type SidebarFieldId = (typeof SIDEBAR_FIELDS)[number]["id"];
export type SidebarFields = Readonly<Record<SidebarFieldId, boolean>>;

export const DEFAULT_SIDEBAR_LIST: SidebarList = {
  group: "arcs",
  folders: true,
  density: "compact",
  order: "recency",
  newThreads: "bottom",
  changes: { compact: {}, detailed: {} },
};
