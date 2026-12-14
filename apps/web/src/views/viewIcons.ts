import {
  BellIcon,
  FlagIcon,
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
  TicketIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";

import type { ViewId } from "../components/ToolSidebar.logic";

/** Each view's icon, for places that label a view without loading its code, such as a tab. */
export const VIEW_ICONS: { readonly [Id in ViewId]: LucideIcon } = {
  initiative: FlagIcon,
  checklist: ListChecksIcon,
  questions: HourglassIcon,
  artifacts: FilesIcon,
  links: LinkIcon,
  details: IdCardIcon,
  inbox: BellIcon,
  automations: ZapIcon,
  calendar: CalendarIcon,
  throughput: GaugeIcon,
  "work-map": WorkflowIcon,
  "thread-map": MapIcon,
  bitwing: TicketIcon,
  usage: ChartNoAxesColumnIcon,
  settings: SettingsIcon,
  "shortcut-reference": SlashIcon,
  "tool-settings": EyeIcon,
};
