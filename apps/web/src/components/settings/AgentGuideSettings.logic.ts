import type { ServerSettings } from "@weave/contracts";

import { planScopedSettingsPatch } from "./scopedSettings";
import type { ResolvedSettingsScope } from "./settingsScope";

type Environments = Parameters<typeof planScopedSettingsPatch>[1];

const switched = (disabled: readonly string[], topic: string, on: boolean) =>
  on ? disabled.filter((name) => name !== topic) : [...new Set([...disabled, topic])];

/**
 * Turns one topic on or off in each environment's own list, so environments that differ on other
 * topics keep them. The writer replans every queued save against that environment's latest
 * settings, so quick switches build on each other.
 */
export function planGuideTopicSwitch(
  scope: ResolvedSettingsScope,
  environments: Environments,
  topic: string,
  on: boolean,
) {
  const serverWrites = environments.flatMap(
    (environment) =>
      planScopedSettingsPatch(scope, [environment], {
        disabledGuideTopics: switched(
          environment.serverConfig?.settings.disabledGuideTopics ?? [],
          topic,
          on,
        ),
      }).serverWrites,
  );
  return {
    clientPatch: {},
    hasClientWrite: false,
    serverWrites,
    unavailableReason:
      serverWrites.length > 0
        ? null
        : planScopedSettingsPatch(scope, environments, { disabledGuideTopics: [] })
            .unavailableReason,
  };
}

/** One topic's switch across the selected environments: mixed when some have it off. */
export function guideTopicState(
  targets: readonly { readonly settings: Pick<ServerSettings, "disabledGuideTopics"> }[],
  topic: string,
) {
  const off = targets.filter(({ settings }) => settings.disabledGuideTopics.includes(topic)).length;
  return { on: off === 0, mixed: off > 0 && off < targets.length };
}
