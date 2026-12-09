import { SidebarGroupBy } from "@weave/client-runtime/state/sidebar-grouping";
import { useLocalStorage } from "./useLocalStorage";
import { useClientSettings } from "./useSettings";

export const PROJECT_FOLDER_ROW_HINT = "Project folders use standard rows.";

export function useSidebarGrouping() {
  const legacyProjectFolders = useClientSettings((settings) => settings.boringSidebarEnabled);
  return useLocalStorage(
    "weave:sidebar:group-by",
    legacyProjectFolders ? "project" : "named",
    SidebarGroupBy,
  );
}
