import { GUIDE_TOPICS } from "@weave/shared/guideTopics";

import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Guide topics agents read on request; each can be turned off for every agent on this server. */
export function AgentGuideSettings() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const disabled = settings.disabledGuideTopics;
  return (
    <SettingsSection {...searchableSetting("agent-guide")}>
      {GUIDE_TOPICS.map((topic) => (
        <SettingsRow
          key={topic.name}
          serverScoped
          title={topic.title}
          description={topic.summary}
          settingKeys={["disabledGuideTopics"]}
          control={
            <ScopedSwitch
              settingKeys={["disabledGuideTopics"]}
              checked={!disabled.includes(topic.name)}
              onCheckedChange={(checked) =>
                updateSettings({
                  disabledGuideTopics: checked
                    ? disabled.filter((name) => name !== topic.name)
                    : [...disabled, topic.name],
                })
              }
              aria-label={`Agent guide: ${topic.title}`}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}
