import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { View } from "react-native";

import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../state/preferences";
import {
  isThreadRowItemShown,
  setThreadRowItemShown,
  THREAD_ROW_ITEMS,
  threadRowDetailsLineEnabled,
} from "../threads/thread-row-layout";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** The details line, title wrapping, and what each thread row shows, on this device. */
export function ThreadRowSettingsSection() {
  const result = useAtomValue(mobilePreferencesAtom);
  const save = useAtomSet(updateMobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(result) ? result.value : null;
  const ready = preferences !== null && !result.waiting;

  return (
    <>
      <SettingsSection title="Thread rows">
        <SettingsSwitchRow
          label="Details line"
          subtitle="Show a second line under each title with the symbols chosen below."
          value={threadRowDetailsLineEnabled(preferences)}
          disabled={!ready}
          onValueChange={(value) => save({ threadRowDetailsLine: value })}
        />
        <View className="border-t border-border-subtle">
          <SettingsSwitchRow
            label="Wrap thread titles"
            subtitle="Show long titles in full instead of cutting them off."
            value={preferences?.threadTitleWrap === true}
            disabled={!ready}
            onValueChange={(value) => save({ threadTitleWrap: value })}
          />
        </View>
      </SettingsSection>
      <SettingsSection
        title="Thread row items"
        footer="Each symbol keeps its place, so rows line up. Thread details show every item."
      >
        {THREAD_ROW_ITEMS.map((item) => (
          <SettingsSwitchRow
            key={item.id}
            label={item.label}
            value={isThreadRowItemShown(preferences, item)}
            disabled={!ready}
            onValueChange={(shown) =>
              save({
                transform: (current) => ({
                  threadRowItems: setThreadRowItemShown(current.threadRowItems, item, shown),
                }),
              })
            }
          />
        ))}
      </SettingsSection>
    </>
  );
}
