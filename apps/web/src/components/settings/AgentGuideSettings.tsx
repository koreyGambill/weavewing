import { GUIDE_TOPICS } from "@weave/shared/guideTopics";

import { Switch } from "../ui/switch";
import { guideTopicState, planGuideTopicSwitch } from "./AgentGuideSettings.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useRunScopedPlan } from "./useScopedSettings";

/** Guide topics agents read on request; each can be turned off for every agent on this server. */
export function AgentGuideSettings() {
  const { scope, environments, targets } = useSettingsScope();
  const runPlan = useRunScopedPlan();
  return (
    <SettingsSection {...searchableSetting("agent-guide")}>
      {GUIDE_TOPICS.map((topic) => {
        const { on, mixed } = guideTopicState(targets, topic.name);
        return (
          <SettingsRow
            key={topic.name}
            serverScoped
            title={topic.title}
            description={topic.summary}
            settingKeys={["disabledGuideTopics"]}
            mixed={mixed}
            control={
              <Switch
                mixed={mixed}
                checked={mixed ? false : on}
                onCheckedChange={(checked) =>
                  runPlan(environments, (current) =>
                    planGuideTopicSwitch(scope, current, topic.name, Boolean(checked)),
                  )
                }
                aria-label={`Agent guide: ${topic.title}`}
              />
            }
          />
        );
      })}
    </SettingsSection>
  );
}
