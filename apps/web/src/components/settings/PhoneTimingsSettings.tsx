import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** One server at a time: each decides for itself whether the phone may store anything on it. */
export function PhoneTimingsSettings() {
  const { environment, scope } = useSettingsScope();
  const records = useScopedSettings((settings) => settings.recordPhoneTimings);
  const updateSettings = useUpdateScopedSettings();
  if (
    scope.kind !== "environment" ||
    environment?.serverConfig?.environment.capabilities.phoneTimings !== true
  ) {
    return null;
  }
  return (
    <SettingsSection title="Phone app" id="phone-timings">
      <SettingsRow
        serverScoped
        settingKeys={["recordPhoneTimings"]}
        title="Record how fast the phone responds"
        description="Saves how long threads take to open, slow taps and busy moments in the phone app in a small file on this environment, without text or titles, and never forwards them. Turning it off keeps the file."
        control={
          <ScopedSwitch
            settingKeys={["recordPhoneTimings"]}
            checked={records}
            onCheckedChange={(checked) => updateSettings({ recordPhoneTimings: Boolean(checked) })}
            aria-label="Record how fast the phone responds"
          />
        }
      />
    </SettingsSection>
  );
}
