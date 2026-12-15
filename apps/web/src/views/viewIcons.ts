import {
  BellIcon,
  FlagIcon,
  CalendarIcon,
  ChartNoAxesColumnIcon,
  SettingsIcon,
  SlashIcon,
  EyeIcon,
  GaugeIcon,
  IdCardIcon,
  LibraryBigIcon,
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
  links: LibraryBigIcon,
  details: IdCardIcon,
  inbox: BellIcon,
  automations: ZapIcon,
  calendar: CalendarIcon,
  throughput: GaugeIcon,
  "work-map": WorkflowIcon,
  bitwing: TicketIcon,
  usage: ChartNoAxesColumnIcon,
  settings: SettingsIcon,
  "shortcut-reference": SlashIcon,
  "tool-settings": EyeIcon,
};
