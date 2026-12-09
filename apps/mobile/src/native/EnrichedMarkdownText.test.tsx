import { act, useEffect, type ComponentProps, type ReactNode } from "react";
import { Alert, Linking } from "react-native";
import { openFeedLink } from "../features/feed/openFeedLink";
import { createRoot } from "react-dom/client";
import type { EnrichedMarkdownText } from "react-native-enriched-markdown";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { MobileEnrichedMarkdownText } from "./EnrichedMarkdownText";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

const bridge = vi.hoisted(() => ({
  current: undefined as ComponentProps<typeof EnrichedMarkdownText> | undefined,
}));

vi.mock("react-native-enriched-markdown", () => ({
  EnrichedMarkdownText(props: ComponentProps<typeof EnrichedMarkdownText>) {
    bridge.current = props;
    useEffect(() => {
      props.onLinksChange?.([
        { url: "https://example.test", label: "Example" } as Parameters<
          NonNullable<typeof props.onLinksChange>
        >[0][number],
      ]);
    }, []);
    return null;
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn(async () => {}) },
  StyleSheet: { hairlineWidth: 1 },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Image: { resolveAssetSource: () => ({ uri: "test-icon" }) },
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark", mathRenderingEnabled: false }),
}));
vi.mock("../lib/contextChipIcons.generated", () => ({
  CONTEXT_CHIP_ICON_SOURCES: {},
  PROVIDER_CHIP_ICONS: {},
}));
vi.mock("../lib/markdownFileIcons.generated", () => ({ MARKDOWN_FILE_ICON_SOURCES: {} }));
vi.mock("../lib/markdownLinkIcons.generated", () => ({ SOURCE_CONTROL_LINK_ICON_SOURCES: {} }));
vi.mock("../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("./HighlightedCodeBlock", () => ({ HighlightedCodeBlock: () => null }));
vi.mock("./MermaidCodeBlock", () => ({ MermaidCodeBlock: () => null }));
vi.mock("../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../components/ui/Dialog", () => ({}));
vi.mock("../lib/copyTextWithHaptic", () => ({}));

const textStyle: NativeMarkdownTextStyle = {
  color: "#fff",
  strongColor: "#fff",
  mutedColor: "#fff",
  linkColor: "#fff",
  inlineCodeColor: "#fff",
  codeColor: "#fff",
  codeBackgroundColor: "#000",
  codeBlockBackgroundColor: "#000",
  fileTextColor: "#fff",
  quoteMarkerColor: "#fff",
  dividerColor: "#fff",
  fontSize: 16,
  lineHeight: 24,
  fontFamily: "System",
  boldFontFamily: "System",
  headingFontFamily: "System",
};

it("passes neither file chips nor an image URL through the untrusted native boundary", async () => {
  const root = createRoot(document.createElement("div"));
  const image = { url: "https://example.test/tracker" } as Parameters<
    NonNullable<ComponentProps<typeof EnrichedMarkdownText>["resolveImageSource"]>
  >[0];
  const openLink = vi.fn();
  await act(async () =>
    root.render(
      <MobileEnrichedMarkdownText
        untrusted
        textStyle={textStyle}
        markdown="[secret](/etc/passwd)"
        onUntrustedLinkPress={openLink}
        onImagePress={openLink}
      />,
    ),
  );
  expect(bridge.current?.markdown).toBe("secret");
  expect(bridge.current?.markdownStyle?.linkVariants).toBeUndefined();
  expect(bridge.current?.linkPillContent).toBeUndefined();
  expect(bridge.current?.onImagePress).toBeUndefined();
  expect(bridge.current?.enableLinkPreview).toBe(false);
  expect(bridge.current?.renderers?.image?.({} as never)?.props).toEqual({});
  expect(bridge.current?.renderers?.video?.({} as never)?.props).toEqual({});
  bridge.current?.onLinkPress?.({ url: "file:///example" });
  bridge.current?.onLinkPress?.({ url: "https://example.test" });
  expect(openLink.mock.calls).toEqual([["https://example.test", ["Example"]]]);
  const source = await bridge.current?.resolveImageSource?.(image);
  expect(source).toEqual({ uri: "" });
  await act(async () => root.unmount());
});

it("renders excessive nesting as native plain text without calling the Markdown renderer", async () => {
  bridge.current = undefined;
  const element = document.createElement("div");
  const root = createRoot(element);
  const markdown = ">".repeat(799) + "a";
  await act(async () =>
    root.render(<MobileEnrichedMarkdownText untrusted markdown={markdown} textStyle={textStyle} />),
  );
  expect(bridge.current).toBeUndefined();
  expect(element.textContent).toBe(markdown);
  await act(async () => root.unmount());
});

it("lets a long press inspect an untrusted link before opening it", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <MobileEnrichedMarkdownText
        untrusted
        textStyle={textStyle}
        markdown="[Example](https://example.test/report)"
        onUntrustedLinkLongPress={openFeedLink}
      />,
    ),
  );
  bridge.current?.onLinkLongPress?.({ url: "https://example.test/report" });
  expect(Alert.alert).toHaveBeenCalledWith("Open example.test?", "https://example.test/report", [
    { text: "Cancel", style: "cancel" },
    { text: "Open", onPress: expect.any(Function) },
  ]);
  expect(Linking.openURL).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
