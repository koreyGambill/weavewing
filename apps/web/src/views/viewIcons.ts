import {
  ActivityIcon,
  BellIcon,
  TriangleAlertIcon,
  CalendarClockIcon,
  CalendarIcon,
  ChartGanttIcon,
  ChartNoAxesColumnIcon,
  SettingsIcon,
  ClipboardCheckIcon,
  CircleHelpIcon,
  KeyboardIcon,
  FilesIcon,
  GaugeIcon,
  IdCardIcon,
  LinkIcon,
  ListChecksIcon,
  MessageCircleQuestionIcon,
  UserRoundIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";

import type { ViewId } from "../components/ToolSidebar.logic";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";

/** Each view's icon, for places that label a view without loading its code, such as a tab. */
export const VIEW_ICONS: { readonly [Id in ViewId]: LucideIcon } = {
  checklist: ListChecksIcon,
  questions: MessageCircleQuestionIcon,
  evidence: ClipboardCheckIcon,
  artifacts: FilesIcon,
  links: LinkIcon,
  activity: ChartGanttIcon,
  details: IdCardIcon,
  automations: CalendarClockIcon,
  alerts: TriangleAlertIcon,
  waiting: UserRoundIcon,
  inbox: BellIcon,
  "pull-requests": PullRequestGlyph.pullRequest,
  calendar: CalendarIcon,
  status: ActivityIcon,
  throughput: GaugeIcon,
  "work-map": WorkflowIcon,
  usage: ChartNoAxesColumnIcon,
  settings: SettingsIcon,
  "quick-help": CircleHelpIcon,
  "shortcut-reference": KeyboardIcon,
};
