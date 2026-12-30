import {
  RssIcon,
  CalendarIcon,
  ChartNoAxesColumnIcon,
  SettingsIcon,
  ScrollTextIcon,
  SlashIcon,
  EyeIcon,
  GaugeIcon,
  IdCardIcon,
  LibraryBigIcon,
  ListChecksIcon,
  NotebookPenIcon,
  HourglassIcon,
  WorkflowIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";

import type { ViewId } from "../components/ToolSidebar.logic";

/** Each view's icon, for places that label a view without loading its code, such as a tab. */
export const VIEW_ICONS: { readonly [Id in ViewId]: LucideIcon } = {
  checklist: ListChecksIcon,
  questions: HourglassIcon,
  links: LibraryBigIcon,
  details: IdCardIcon,
  inbox: RssIcon,
  automations: ZapIcon,
  scripts: ScrollTextIcon,
  calendar: CalendarIcon,
  throughput: GaugeIcon,
  "work-map": WorkflowIcon,
  usage: ChartNoAxesColumnIcon,
  notes: NotebookPenIcon,
  settings: SettingsIcon,
  "shortcut-reference": SlashIcon,
  "tool-settings": EyeIcon,
};
