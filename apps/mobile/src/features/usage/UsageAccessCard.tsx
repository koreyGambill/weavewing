import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { usageAccessReadsLabel } from "@t3tools/client-runtime/state/usage-access";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type ProviderUsageAccess,
  type UsageAccessRequest,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { I18nProvider, useGT } from "../../i18n/I18nProvider";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

export interface UsageAccessPrompt extends UsageAccessRequest {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}

const promptKey = (prompt: UsageAccessPrompt) => `${prompt.environmentId}\0${prompt.instanceId}`;

/** Asks before T3 reads an agent's usage files or sign-in. It stays until every agent is answered. */
export function UsageAccessCard(props: { readonly prompts: readonly UsageAccessPrompt[] }) {
  return (
    <I18nProvider>
      <UsageAccessPromptContent prompts={props.prompts} />
    </I18nProvider>
  );
}

function UsageAccessPromptContent({ prompts }: { readonly prompts: readonly UsageAccessPrompt[] }) {
  const gt = useGT();
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [declined, setDeclined] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showEnvironment = new Set(prompts.map((prompt) => prompt.environmentId)).size > 1;

  const answer = async (allowSelected: boolean) => {
    if (
      prompts.some(
        ({ environmentId }) =>
          appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)) === null,
      )
    ) {
      setError(gt("Could not save usage access"));
      return;
    }
    setSaving(true);
    setError(null);
    const results = await Promise.all(
      prompts.map((prompt) => {
        const access: ProviderUsageAccess =
          allowSelected && !declined.has(promptKey(prompt)) ? "allowed" : "denied";
        return mutateProviderInstance({
          environmentId: prompt.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "setUsageAccess",
              instanceId: prompt.instanceId,
              driver: prompt.driver,
              usageAccess: access,
            },
          },
        });
      }),
    );
    setSaving(false);
    const failure = results.find(
      (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
    );
    if (failure !== undefined && failure._tag === "Failure") {
      const cause = squashAtomCommandFailure(failure);
      setError(cause instanceof Error ? cause.message : gt("Could not save usage access"));
    }
  };

  return (
    <View>
      <EmptyState
        variant="plain"
        title={gt("Show agent usage?")}
        detail={gt("Choose which agents Weavewing may read usage from on each environment.")}
      />
      <View className="gap-5">
        <SettingsSection footer={gt("You can change this for each agent in Settings → Providers.")}>
          {prompts.map((prompt) => {
            const key = promptKey(prompt);
            const snapshot = presentations
              .get(prompt.environmentId)
              ?.serverConfig?.providers.find(
                (provider) => provider.instanceId === prompt.instanceId,
              );
            const label = resolveProviderInstanceDisplayName(
              snapshot ?? { instanceId: prompt.instanceId, driver: prompt.driver },
            );
            const allowed = !declined.has(key);
            return (
              <ListRowLayout
                key={key}
                leading={
                  <ProviderIcon provider={prompt.driver} iconUrl={snapshot?.iconUrl} size={20} />
                }
                label={label}
                description={
                  showEnvironment
                    ? gt("{environment} · {detail}", {
                        environment: prompt.environmentLabel,
                        detail: usageAccessReadsLabel(prompt.driver),
                      })
                    : usageAccessReadsLabel(prompt.driver)
                }
                disabled={saving}
                accessory={
                  <ThemedSwitch
                    accessibilityLabel={label}
                    disabled={saving}
                    style={{ alignSelf: "center" }}
                    value={allowed}
                    onValueChange={(value) =>
                      setDeclined((current) => {
                        const next = new Set(current);
                        if (value) next.delete(key);
                        else next.add(key);
                        return next;
                      })
                    }
                  />
                }
              />
            );
          })}
        </SettingsSection>
        {error ? <ErrorBanner message={error} /> : null}
        <View className="gap-2.5">
          <Button
            label={gt("Allow")}
            tone="primary"
            fullWidth
            loading={saving}
            disabled={prompts.every((prompt) => declined.has(promptKey(prompt)))}
            onPress={() => void answer(true)}
          />
          <Button
            label={gt("Don't allow")}
            fullWidth
            disabled={saving}
            onPress={() => void answer(false)}
          />
        </View>
      </View>
    </View>
  );
}
