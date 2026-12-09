import { act, useEffect, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { EnrichedMarkdownText } from "react-native-enriched-markdown";
import { parseMarkdown } from "react-native-enriched-markdown/src/web/parseMarkdown";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { MobileEnrichedMarkdownText } from "./EnrichedMarkdownText";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

interface MarkdownNode {
  readonly type: string;
  readonly attributes?: { readonly url?: string; readonly src?: string };
  readonly children?: readonly MarkdownNode[];
}

// The stand-in native view parses with the bundled md4c and reports what it found, as the
// native view does, so these tests see the hostile nodes the sanitizer would have removed.
const native = vi.hoisted(() => ({
  props: undefined as ComponentProps<typeof EnrichedMarkdownText> | undefined,
  parsed: Promise.resolve(),
  nodes: [] as MarkdownNode[],
}));

vi.mock("react-native-enriched-markdown", () => ({
  EnrichedMarkdownText(props: ComponentProps<typeof EnrichedMarkdownText>) {
    native.props = props;
    useEffect(() => {
      native.parsed = parseMarkdown(props.markdown, props.md4cFlags ?? {}).then((root) => {
        const nodes: MarkdownNode[] = [];
        const walk = (node: MarkdownNode) => {
          nodes.push(node);
          node.children?.forEach(walk);
        };
        walk(root as MarkdownNode);
        native.nodes = nodes;
        props.onLinksChange?.(
          nodes
            .filter(({ type }) => type === "Link")
            .map((node) => ({ url: node.attributes?.url ?? "", label: "" }) as never),
        );
      });
    }, [props.markdown]);
    return null;
  },
}));
vi.mock("../lib/markdownDocument", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/markdownDocument")>()),
  neutralizeUntrustedMarkdown: (markdown: string) => markdown,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  StyleSheet: { hairlineWidth: 1 },
  Text: ({ children }: { children?: ReactNode }) => <span data-plain>{children}</span>,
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

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.props = undefined;
  native.nodes = [];
});
afterEach(() => vi.unstubAllGlobals());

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

const http = (url: string) => /^https?:\/\//i.test(url);

it.each([
  '﻿```\n<video src="https://example.test/c.mp4">\n```',
  "﻿~~~\n[c](file:///etc/passwd)\n~~~",
  "|a|\n|-|\n```\n![x](https://example.test/a.png)\n```",
  "|a|\n|-|\n~~~\n[c](file:///etc/passwd)\n~~~",
  "[^a]: javascript:alert(1)\n\n[^a]",
  "www.x.test/[c](javascript:alert(1))",
  "https://x.test/[c](intent://x)",
  "|a|b|\n|-|-|\n|[c](javascript:alert(1)//|y)|z|",
  "ftp://example.test/x",
  "x@y.test1. a",
])("renders hostile parser output for %j without media or a non-web link", async (markdown) => {
  const element = document.createElement("div");
  const root = createRoot(element);
  const pressed = vi.fn();
  const longPressed = vi.fn();
  await act(async () =>
    root.render(
      <MobileEnrichedMarkdownText
        untrusted
        textStyle={textStyle}
        markdown={markdown}
        onUntrustedLinkPress={pressed}
        onUntrustedLinkLongPress={longPressed}
      />,
    ),
  );
  const props = native.props;
  await act(async () => native.parsed);
  const media = native.nodes.filter(({ type }) => type === "Image" || type === "Video");
  const links = native.nodes.flatMap(({ type, attributes }) =>
    type === "Link" ? [attributes?.url ?? ""] : [],
  );
  // The input must reach the renderer hostile, or this test proves nothing.
  expect(media.length + links.filter((url) => !http(url)).length).toBeGreaterThan(0);

  for (const node of media) {
    const block = { url: node.attributes?.url ?? node.attributes?.src ?? "" } as never;
    expect(await props?.resolveImageSource?.(block)).toEqual({ uri: "" });
    const rendered = (node.type === "Image" ? props?.renderers?.image : props?.renderers?.video)?.(
      block,
    );
    expect(rendered?.props).toEqual({});
  }
  for (const url of links) {
    props?.onLinkPress?.({ url } as never);
    props?.onLinkLongPress?.({ url } as never);
  }
  expect(pressed.mock.calls.flat().every(http)).toBe(true);
  expect(longPressed.mock.calls.flat().every(http)).toBe(true);
  expect(props?.enableLinkPreview).toBe(false);
  expect(props?.linkContextMenuItems).toBeFalsy();

  if (links.some((url) => !http(url))) {
    expect(element.querySelector("[data-plain]")?.textContent).toBe(markdown);
  }
  await act(async () => root.unmount());
});
