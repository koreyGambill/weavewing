import { AppText as Text } from "../../../components/ui/AppText";

// Keep the static fallback until fail-closed navigation is verified on Android.
export function ArtifactHtmlView() {
  return (
    <Text className="px-1 font-sans text-sm text-foreground-secondary">
      Open this artifact on web or desktop.
    </Text>
  );
}
