import { useState } from "react";

import { feedNameFromText } from "../channels/feedListener";
import { Input } from "../ui/input";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** The name that addresses the owner in this machine's feeds. */
export function FeedNameRow() {
  const { connectedEnvironments, targets } = useSettingsScope();
  const { feedName } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["feedName"]);
  const [invalid, setInvalid] = useState(false);
  if (
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities.feedListeners !== true,
    )
  )
    return null;
  const scopeKey = targets.map((target) => target.environmentId).join(",");
  return (
    <SettingsRow
      {...searchableSetting("feed-name")}
      description="A message in a feed with @ and this name is for you. A thread that listens to the feed can then take it. Small letters, digits and hyphens."
      serverScoped
      settingKeys={["feedName"]}
      resetAction={
        mixed || feedName !== "" ? (
          <SettingResetButton
            label="your name in feeds"
            onClick={() => updateSettings({ feedName: "" })}
          />
        ) : null
      }
      control={
        <Input
          key={`${scopeKey}:${mixed}:${feedName}`}
          aria-label="Your name in feeds"
          aria-invalid={invalid}
          autoCapitalize="none"
          spellCheck={false}
          maxLength={33}
          placeholder={mixed ? "Mixed" : "None"}
          defaultValue={mixed ? "" : feedName}
          onChange={() => setInvalid(false)}
          onBlur={(event) => {
            const text = event.target.value;
            if (mixed && text === "") return;
            const name = feedNameFromText(text);
            setInvalid(name === null);
            if (name !== null && (mixed || name !== feedName)) updateSettings({ feedName: name });
          }}
        />
      }
    />
  );
}
