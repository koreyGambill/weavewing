import {
  collectFollowUpProviders,
  resolveFollowUpBehavior,
} from "@t3tools/client-runtime/state/composer-dispatch";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import {
  DEFAULT_FOLLOW_UP_BEHAVIOR,
  type FollowUpBehavior,
  type ProviderFollowUpBehavior,
} from "../../lib/followUpBehavior";
import { environmentPresentations } from "../../state/presentation";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";

const FOLLOW_UP_OPTIONS: ReadonlyArray<{
  readonly behavior: FollowUpBehavior;
  readonly label: string;
  readonly description: string;
}> = [
  {
    behavior: "auto",
    label: "Auto",
    description:
      "Steer when the provider supports mid-turn steering without interrupting; otherwise queue.",
  },
  {
    behavior: "queue",
    label: "Queue",
    description: "Your message waits and runs after the current turn finishes.",
  },
  {
    behavior: "steer",
    label: "Steer",
    description: "Your message reaches the agent right away, changing what it is working on.",
  },
];

const allEnvironmentProvidersAtom = Atom.make((get) => {
  const presentationById = get(environmentPresentations.presentationsAtom);
  return [...presentationById.keys()].flatMap(
    (environmentId) => get(serverEnvironment.providersValueAtom(environmentId)) ?? [],
  );
}).pipe(Atom.withLabel("mobile:follow-up-providers"));

export function SettingsFollowUpRouteScreen() {
  const insets = useSafeAreaInsets();
  const providers = useAtomValue(allEnvironmentProvidersAtom);
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);
  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const selectedBehavior = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)
    : null;
  const overrides = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.followUpBehaviorByProvider
    : undefined;
  const followUpProviders = collectFollowUpProviders({
    providers,
    overrides,
  });

  const setProviderOverride = (
    instanceId: string,
    choice: "default" | ProviderFollowUpBehavior,
  ) => {
    const next: Record<string, ProviderFollowUpBehavior> = { ...overrides };
    if (choice === "default") delete next[instanceId];
    else next[instanceId] = choice;
    savePreferences({ followUpBehaviorByProvider: next });
  };

  const content = (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
      className="flex-1"
      contentContainerClassName="gap-3 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
    >
      <SettingsSection title="While the agent is running">
        {FOLLOW_UP_OPTIONS.map((option, index) => (
          <SettingsChoiceRow
            key={option.behavior}
            label={option.label}
            description={option.description}
            selected={selectedBehavior === option.behavior}
            separated={index > 0}
            disabled={!preferencesReady}
            onPress={() => savePreferences({ followUpBehavior: option.behavior })}
          />
        ))}
      </SettingsSection>
      {followUpProviders.length > 0 ? (
        <SettingsSection title="By provider">
          {followUpProviders.map((provider, index) => {
            const override = overrides?.[provider.instanceId];
            const effectiveDefault = resolveFollowUpBehavior({
              defaultBehavior: selectedBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR,
              supportsActiveSteering: provider.supportsActiveSteering,
            });
            const defaultLabel = `Default (${effectiveDefault === "queue" ? "Queue" : "Steer"})`;
            const currentLabel =
              override === "queue" ? "Queue" : override === "steer" ? "Steer" : defaultLabel;
            const currentChoice = override ?? "default";
            return (
              <Menu
                key={provider.instanceId}
                title={provider.displayName}
                actions={[
                  {
                    id: "default",
                    title: defaultLabel,
                    state: currentChoice === "default" ? ("on" as const) : ("off" as const),
                  },
                  {
                    id: "queue",
                    title: "Queue",
                    state: currentChoice === "queue" ? ("on" as const) : ("off" as const),
                  },
                  {
                    id: "steer",
                    title: "Steer",
                    state: currentChoice === "steer" ? ("on" as const) : ("off" as const),
                  },
                ]}
                onPressAction={({ nativeEvent: { event } }) => {
                  if (event === "default" || event === "queue" || event === "steer") {
                    setProviderOverride(provider.instanceId, event);
                  }
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${provider.displayName}, ${currentLabel}`}
                  disabled={!preferencesReady}
                  className={cn(
                    "bg-grouped-card active:opacity-70",
                    index > 0 && "border-t border-border-subtle",
                  )}
                >
                  <ListRowLayout
                    label={provider.displayName}
                    description={
                      provider.supportsActiveSteering === false
                        ? "Steering interrupts and restarts the running turn."
                        : provider.supportsActiveSteering === true
                          ? "Supports steering without interrupting."
                          : undefined
                    }
                    disabled={!preferencesReady}
                    accessory={
                      <View className="flex-row items-center gap-1.5">
                        <Text
                          className={cn(
                            "text-sm",
                            override === undefined ? "text-foreground-muted" : "text-foreground",
                          )}
                        >
                          {currentLabel}
                        </Text>
                        <SymbolView
                          name="chevron.down"
                          size={12}
                          tintColorClassName="accent-icon-muted"
                        />
                      </View>
                    }
                  />
                </Pressable>
              </Menu>
            );
          })}
        </SettingsSection>
      ) : null}
      <Text className="px-2 text-sm text-foreground-muted">
        Long-press the send button to use the other option for a single message. With a hardware
        keyboard, hold {Platform.OS === "android" ? "Ctrl" : "Command"} while sending.
      </Text>
    </ScrollView>
  );

  return <SettingsScreen title="Chat">{content}</SettingsScreen>;
}
