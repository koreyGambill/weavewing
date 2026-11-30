import { AppText as Text } from "../../../components/ui/AppText";

// The Android WebView can allow a navigation when its navigation check times out.
export function ArtifactHtmlView() {
  return (
    <Text className="px-1 font-sans text-sm text-foreground-secondary">
      Open this artifact on web or desktop.
    </Text>
  );
}
