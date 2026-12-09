import { resolveNativeMarkdownTypography } from "../lib/appearancePreferences";
import { FONT_FAMILIES } from "../lib/fontFamilies";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { Platform } from "react-native";
import type { SelectableMarkdownTextProps } from "./SelectableMarkdownText.types";

import { MobileEnrichedMarkdownText } from "./EnrichedMarkdownText";
import { themeColorWithAlpha } from "../lib/mobileTheme";
import { useUniwindTheme } from "../lib/useUniwindTheme";

export type {
  MarkdownFileContextMenu,
  MarkdownFileContextMenuAction,
  MarkdownImageRenderer,
  MarkdownImageRequest,
  MarkdownImageSourceResolver,
  MarkdownLinkCustomization,
  NativeMarkdownTextStyle,
  SelectableMarkdownSkill,
} from "./SelectableMarkdownText.types";

export function SelectableMarkdownText(props: SelectableMarkdownTextProps) {
  const theme = useUniwindTheme();
  const selectionColor = themeColorWithAlpha(theme["--color-focus"], 0.32);
  const selectionHandleColor = theme["--color-focus"];
  const textStyle =
    Platform.OS === "android"
      ? { selectionColor, selectionHandleColor, ...props.textStyle }
      : props.textStyle;
  return <MobileEnrichedMarkdownText {...props} textStyle={textStyle} />;
}

export function useReportMarkdownStyle() {
  const theme = useUniwindTheme();
  const { appearance } = useAppearancePreferences();
  return {
    ...resolveNativeMarkdownTypography(appearance.baseFontSize),
    color: theme["--color-md-body"],
    strongColor: theme["--color-md-strong"],
    mutedColor: theme["--color-foreground-secondary"],
    linkColor: theme["--color-md-link"],
    inlineCodeColor: theme["--color-md-code-text"],
    codeColor: theme["--color-md-code-text"],
    codeBackgroundColor: theme["--color-md-code-bg"],
    codeBlockBackgroundColor: theme["--color-md-code-bg"],
    fileTextColor: theme["--color-md-code-text"],
    quoteMarkerColor: theme["--color-md-blockquote-border"],
    dividerColor: theme["--color-md-hr"],
    fontFamily: FONT_FAMILIES.regular,
    boldFontFamily: FONT_FAMILIES.bold,
    headingFontFamily: FONT_FAMILIES.bold,
  };
}
