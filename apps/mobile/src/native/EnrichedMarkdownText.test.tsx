import { act, useEffect, type ComponentProps, type ReactNode } from "react";
import { Alert, Linking } from "react-native";
import { openFeedLink } from "../features/feed/openFeedLink";
import { createRoot } from "react-dom/client";
import type { EnrichedMarkdownText } from "react-native-enriched-markdown";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { MobileEnrichedMarkdownText } from "./EnrichedMarkdownText";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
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
        onUntrustedLinkLongPress={openLink}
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
  bridge.current?.onLinkLongPress?.({ url: "file:///example" });
  bridge.current?.onLinkLongPress?.({ url: "https://example.test" });
  expect(openLink.mock.calls).toEqual([["https://example.test"], ["https://example.test"]]);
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

it.each([
  ["[https://example.test/report](https://example.test/report)", "https://example.test/report"],
  ["<https://example.test/report>", "https://example.test/report"],
  [
    "Sign in: \u202E<https://evil.test/#/elpmaxe.doog//:sptth>",
    "https://evil.test/#/elpmaxe.doog//:sptth",
  ],
  [
    "[||https://evil.test/#||https://good.example/login](https://evil.test/#https://good.example/login)",
    "https://evil.test/#https://good.example/login",
  ],
])("asks before opening the body link in %j on tap or long press", async (markdown, url) => {
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <MobileEnrichedMarkdownText
        untrusted
        textStyle={textStyle}
        markdown={markdown}
        onUntrustedLinkPress={openFeedLink}
        onUntrustedLinkLongPress={openFeedLink}
      />,
    ),
  );
  // The native parser reports the drawn label; a label matching the URL earns no trust.
  await act(async () =>
    bridge.current?.onLinksChange?.([
      { url, label: url } as Parameters<
        NonNullable<NonNullable<typeof bridge.current>["onLinksChange"]>
      >[0][number],
    ]),
  );
  bridge.current?.onLinkPress?.({ url });
  bridge.current?.onLinkLongPress?.({ url });
  expect(Linking.openURL).not.toHaveBeenCalled();
  const calls = vi.mocked(Alert.alert).mock.calls;
  expect(calls).toHaveLength(2);
  for (const [title, message] of calls) {
    expect(title).toBe(new URL(url).host);
    expect(message).toBe(url);
  }
  calls[0]![2]?.find((button) => button.text === "Cancel")?.onPress?.();
  expect(Linking.openURL).not.toHaveBeenCalled();
  calls[1]![2]?.find((button) => button.text === "Open")?.onPress?.();
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(url);
  await act(async () => root.unmount());
});

it("offers Cite in the text menu of trusted text only, with the selected passage", async () => {
  const root = createRoot(document.createElement("div"));
  const onCiteSelection = vi.fn();
  const render = (props: { untrusted?: boolean; onCiteSelection?: typeof onCiteSelection }) =>
    act(async () =>
      root.render(
        <MobileEnrichedMarkdownText markdown="One shared copy" textStyle={textStyle} {...props} />,
      ),
    );
  try {
    await render({ onCiteSelection });
    const items = bridge.current?.contextMenuItems;
    expect(items?.map(({ text }) => text)).toEqual(["Cite"]);
    items![0]!.onPress({ text: "shared", selection: { start: 4, end: 10 } });
    expect(onCiteSelection.mock.calls).toEqual([[{ text: "shared", start: 4 }]]);

    await render({ onCiteSelection, untrusted: true });
    expect(bridge.current?.contextMenuItems).toBeUndefined();
    await render({});
    expect(bridge.current?.contextMenuItems).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});
