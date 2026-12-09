import {
  BellIcon,
  NotebookPenIcon,
  CalendarIcon,
  ChartGanttIcon,
  ChartNoAxesColumnIcon,
  SettingsIcon,
  SlashIcon,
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
  "thread-record": NotebookPenIcon,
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
  "shortcut-reference": SlashIcon,
  "tool-settings": EyeIcon,
};
