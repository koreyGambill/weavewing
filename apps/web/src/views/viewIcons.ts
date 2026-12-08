import {
  BellIcon,
  CalendarIcon,
  ChartGanttIcon,
  ChartNoAxesColumnIcon,
  SettingsIcon,
  CircleHelpIcon,
  KeyboardIcon,
  FilesIcon,
  EyeIcon,
  GaugeIcon,
  IdCardIcon,
  LinkIcon,
  ListChecksIcon,
  MessageCircleQuestionIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";

import type { ViewId } from "../components/ToolSidebar.logic";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";

/** Each view's icon, for places that label a view without loading its code, such as a tab. */
export const VIEW_ICONS: { readonly [Id in ViewId]: LucideIcon } = {
  checklist: ListChecksIcon,
  questions: MessageCircleQuestionIcon,
  artifacts: FilesIcon,
  links: LinkIcon,
  activity: ChartGanttIcon,
  details: IdCardIcon,
  inbox: BellIcon,
  "pull-requests": PullRequestGlyph.pullRequest,
  calendar: CalendarIcon,
  throughput: GaugeIcon,
  "work-map": WorkflowIcon,
  usage: ChartNoAxesColumnIcon,
  settings: SettingsIcon,
  "quick-help": CircleHelpIcon,
  "shortcut-reference": KeyboardIcon,
  "tool-settings": EyeIcon,
};
