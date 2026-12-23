import { SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

/** Points at the options beside the thread list, where each change shows on the real threads. */
export function SidebarRowSettings() {
  return (
    <SettingsRow
      {...searchableSetting("sidebar-view")}
      description="Choose the grouping, folders, density, order and fields with the eye button above the thread list."
    />
  );
}
