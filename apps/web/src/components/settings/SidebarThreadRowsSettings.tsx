import {
  THREAD_ROW_ITEMS,
  THREAD_ROW_ITEM_KEYS,
  threadRowItemVisible,
} from "@t3tools/client-runtime/state/thread-row-items";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

export function SidebarThreadRowsSettings() {
  const items = useClientSettings((settings) => settings.sidebarThreadRowItems);
  const multiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const { id, title } = searchableSetting("sidebar-thread-rows");

  return (
    <SettingsSection id={id} title={title}>
      {THREAD_ROW_ITEM_KEYS.map((key) => (
        <SettingsRow
          key={key}
          title={THREAD_ROW_ITEMS[key].label}
          control={
            <Switch
              checked={threadRowItemVisible(items, key)}
              onCheckedChange={(checked) =>
                updateClientSettings({ sidebarThreadRowItems: { ...items, [key]: checked } })
              }
              aria-label={THREAD_ROW_ITEMS[key].label}
            />
          }
        />
      ))}
      <SettingsRow
        {...searchableSetting("boring-sidebar-multiline")}
        description="Show branch and work details below the title when grouped by project."
        control={
          <Switch
            checked={multiline}
            onCheckedChange={(checked) =>
              updateClientSettings({ boringSidebarMultilineRows: checked })
            }
            aria-label="Two-line folder rows"
          />
        }
      />
    </SettingsSection>
  );
}
