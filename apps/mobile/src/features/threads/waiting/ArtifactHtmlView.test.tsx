import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  platform: { OS: "ios" },
  props: null as Record<string, unknown> | null,
}));

vi.mock("react-native", () => ({
  Platform: harness.platform,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

vi.mock("react-native-webview", () => ({
  WebView: (props: Record<string, unknown>) => {
    harness.props = props;
    return null;
  },
}));

import { ArtifactHtmlView } from "./ArtifactHtmlView";

it("renders artifact HTML as a static page that cannot script, fetch or navigate away", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(<ArtifactHtmlView html="<h1>Plan</h1>" title="Plan" colorScheme="dark" />);
  });
  const props = harness.props!;
  const source = props.source as { html: string; baseUrl: string };
  expect(source.html).toContain(`content="default-src 'none'; img-src data:;`);
  expect(source.html).toContain("form-action 'none'");
  expect(source.html).toContain("base-uri 'none'");
  expect(source.html).toContain(
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
  );
  expect(source.html).toContain(":root{color-scheme:dark;background:Canvas}");
  expect(source.html).toContain("color:CanvasText");
  expect(source.html.endsWith("<h1>Plan</h1>")).toBe(true);
  expect(props).toMatchObject({
    javaScriptEnabled: false,
    originWhitelist: ["*"],
    setSupportMultipleWindows: false,
    allowsLinkPreview: false,
    allowFileAccess: false,
    incognito: true,
  });
  for (const key of ["onMessage", "injectedJavaScript", "injectedJavaScriptBeforeContentLoaded"])
    expect(props).not.toHaveProperty(key);
  const allows = props.onShouldStartLoadWithRequest as (request: { url: string }) => boolean;
  expect(allows({ url: source.baseUrl })).toBe(true);
  expect(allows({ url: `${source.baseUrl}#section` })).toBe(true);
  for (const url of [
    "https://example.com/",
    "file:///etc/hosts",
    "javascript:alert(1)",
    "data:text/html,<p>",
    "tel:5550100",
  ])
    expect(allows({ url })).toBe(false);
  await act(async () => root.unmount());
});

it("offers an Android fallback without mounting a WebView for the artifact", async () => {
  harness.platform.OS = "android";
  harness.props = null;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<ArtifactHtmlView html="<h1>Plan</h1>" title="Plan" colorScheme="light" />);
    });
    expect(harness.props).toBeNull();
    expect(container.textContent).toContain("Open this artifact on web or desktop.");
  } finally {
    harness.platform.OS = "ios";
    await act(async () => root.unmount());
  }
});
