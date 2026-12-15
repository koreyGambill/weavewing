import { ENVIRONMENT_ACCENTS } from "@weave/client-runtime/environment-accents";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { useEnvironmentAccent, useSaveEnvironmentAccent } from "../../state/environment-accents";
import { useAppearancePreferences } from "./appearance/AppearancePreferencesProvider";
import { EnvironmentAccentDot } from "../../components/EnvironmentAccent";
import { SettingsSection } from "./components/SettingsSection";

const NONE = "none";

/** Picks the color this device shows for an environment's threads and filters. */
export function EnvironmentAccentSection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: string;
  readonly environmentLabel: string;
}) {
  const accent = useEnvironmentAccent(environmentId);
  const saveAccent = useSaveEnvironmentAccent();
  const { themeAppearance } = useAppearancePreferences();
  const currentLabel = accent?.name ?? "None";
  return (
    <SettingsSection
      title="On this device"
      footer="Marks this environment's threads and filters here. Other devices keep their own."
    >
      <Menu
        title={`Color for ${environmentLabel}`}
        actions={[
          { id: NONE, title: "None", state: accent === null ? "on" : "off" },
          ...ENVIRONMENT_ACCENTS.map((option) => ({
            id: option.name,
            title: option.name,
            image: "circle.fill",
            imageColor: option[themeAppearance],
            state: accent?.name === option.name ? ("on" as const) : ("off" as const),
          })),
        ]}
        onPressAction={({ nativeEvent: { event } }) => {
          const picked = ENVIRONMENT_ACCENTS.find((option) => option.name === event);
          if (picked) saveAccent(environmentId, picked.name);
          else if (event === NONE) saveAccent(environmentId, null);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Color, ${currentLabel}`}
          className="bg-grouped-card active:opacity-70"
        >
          <ListRowLayout
            label="Color"
            accessory={
              <View className="flex-row items-center gap-1.5">
                {accent ? <EnvironmentAccentDot accent={accent} /> : null}
                <Text
                  className={cn("text-sm", accent ? "text-foreground" : "text-foreground-muted")}
                >
                  {currentLabel}
                </Text>
                <SymbolView name="chevron.down" size={12} tintColorClassName="accent-icon-muted" />
              </View>
            }
          />
        </Pressable>
      </Menu>
    </SettingsSection>
  );
}
