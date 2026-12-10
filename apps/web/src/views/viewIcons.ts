import {
  BellIcon,
  NotebookPenIcon,
  CalendarIcon,
  ChartNoAxesColumnIcon,
  SettingsIcon,
  SlashIcon,
  FilesIcon,
  EyeIcon,
  GaugeIcon,
  IdCardIcon,
  LinkIcon,
  MapIcon,
  ListChecksIcon,
  HourglassIcon,
  WorkflowIcon,
  ScaleIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";

import type { ViewId } from "../components/ToolSidebar.logic";

/** Each view's icon, for places that label a view without loading its code, such as a tab. */
export const VIEW_ICONS: { readonly [Id in ViewId]: LucideIcon } = {
  checklist: ListChecksIcon,
  questions: HourglassIcon,
  "thread-record": NotebookPenIcon,
  decisions: ScaleIcon,
  artifacts: FilesIcon,
  links: LinkIcon,
  details: IdCardIcon,
  inbox: BellIcon,
  automations: ZapIcon,
  calendar: CalendarIcon,
  throughput: GaugeIcon,
  "work-map": WorkflowIcon,
  "thread-map": MapIcon,
  usage: ChartNoAxesColumnIcon,
  settings: SettingsIcon,
  "shortcut-reference": SlashIcon,
  "tool-settings": EyeIcon,
};
