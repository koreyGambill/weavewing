import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  THREAD_ROW_ITEMS,
  THREAD_ROW_ITEM_KEYS,
  threadRowItemVisible,
} from "@t3tools/client-runtime/state/thread-row-items";

import {
  sidebarThreadRowItemsAtom,
  updateMobilePreferencesAtom,
} from "../../../../state/preferences";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

export function ThreadRowsAppearanceSection() {
  const items = useAtomValue(sidebarThreadRowItemsAtom);
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);

  return (
    <SettingsSection title="Sidebar thread rows">
      {THREAD_ROW_ITEM_KEYS.map((key) => (
        <SettingsSwitchRow
          key={key}
          label={THREAD_ROW_ITEMS[key].label}
          value={threadRowItemVisible(items, key)}
          onValueChange={(value) =>
            savePreferences({
              transform: (current) => ({
                sidebarThreadRowItems: { ...current.sidebarThreadRowItems, [key]: value },
              }),
            })
          }
        />
      ))}
    </SettingsSection>
  );
}
