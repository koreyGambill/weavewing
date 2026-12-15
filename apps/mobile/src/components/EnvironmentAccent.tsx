import type { EnvironmentAccent } from "@weave/client-runtime/environment-accents";
import { View } from "react-native";

import { cn } from "../lib/cn";
import { useEnvironmentAccent } from "../state/environment-accents";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";

export function EnvironmentAccentDot({ accent }: { readonly accent: EnvironmentAccent }) {
  const { themeAppearance } = useAppearancePreferences();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={`environment-accent-${accent.name}`}
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: accent[themeAppearance] }}
    />
  );
}

/** A thin bar on a row's leading edge, framed on selected rows so it reads on their fill. */
export function EnvironmentAccentEdge({
  environmentId,
  selected,
}: {
  readonly environmentId: string;
  readonly selected: boolean;
}) {
  const accent = useEnvironmentAccent(environmentId);
  const { themeAppearance } = useAppearancePreferences();
  if (accent === null) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={`environment-accent-edge-${accent.name}`}
      className={cn(
        "absolute top-2 bottom-2 left-0 w-[3px] rounded-full",
        selected && "border border-thread-selected-foreground-muted",
      )}
      style={{ backgroundColor: accent[themeAppearance] }}
    />
  );
}
