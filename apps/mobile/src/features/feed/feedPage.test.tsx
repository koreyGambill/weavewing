import { type ChannelPostPage, EnvironmentId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { feedPageViewIsPrivate } from "./feed.logic";
import { FeedPageView } from "./FeedPageView";
import { useFeedPage } from "./useFeedPage";

const view = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));
const uuid = vi.hoisted(() => ({ make: () => "5e0e6c4e-7c3e-4d7e-9f57-0c8f1c1b2a3d" }));

vi.mock("react-native", async () => {
  const { useEffect } = await import("react");
  return {
    Platform: { OS: "ios" },
    View: ({
      children,
      onLayout,
    }: {
      children?: ReactNode;
      onLayout?: (event: { nativeEvent: { layout: { width: number } } }) => void;
    }) => {
      useEffect(() => onLayout?.({ nativeEvent: { layout: { width: 360 } } }), [onLayout]);
      return <div>{children}</div>;
    },
  };
});
vi.mock("react-native-webview", () => ({
  WebView: (props: Record<string, unknown>) => {
    view.props = props;
    return null;
  },
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../threads/HtmlRenderWebView", () => ({
  useHtmlRenderTheme: () => ({ appearance: "light" }),
}));
vi.mock("@weave/shared/htmlRender", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@weave/shared/htmlRender")>()),
  htmlRenderStylesheet: () => "",
}));
vi.mock("./FeedPostBody", () => ({ FeedPostBody: () => null }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => uuid.make() }));
vi.mock("../../state/assets", () => ({
  useAssetUrlState: (environmentId: string | null, asset: { attachmentId: string } | null) =>
    environmentId === null || asset === null
      ? { _tag: "Loading" }
      : { _tag: "Success", url: `https://${environmentId}.test/${asset.attachmentId}` },
}));

const fetched = vi.fn(async (url: string) => new Response(`<p>${url}</p>`));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetched);
  vi.useFakeTimers();
  fetched.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pageOf = (attachmentId: string): ChannelPostPage => ({
  attachmentId,
  height: 200,
});

function Shown({ environment, page }: { environment: string; page: string }) {
  const cleaned = useFeedPage(EnvironmentId.make(environment), pageOf(page));
  return <p>{cleaned === undefined ? "loading" : (cleaned?.html ?? "text")}</p>;
}

async function reader() {
  const element = document.createElement("div");
  const root = createRoot(element);
  return {
    show: async (environment: string, page: string) => {
      await act(async () => root.render(<Shown environment={environment} page={page} />));
      await act(async () => vi.advanceTimersByTimeAsync(100));
      return element.textContent;
    },
    close: () => act(async () => root.unmount()),
  };
}

it("keeps the pages of two environments apart, also where their IDs are the same", async () => {
  const first = await reader();
  expect(await first.show("one", "shared")).toBe("<p>https://one.test/shared</p>");
  // The same view turns to the other environment, then a new view reads both from the cache.
  expect(await first.show("two", "shared")).toBe("<p>https://two.test/shared</p>");
  await first.close();
  const second = await reader();
  expect(await second.show("one", "shared")).toBe("<p>https://one.test/shared</p>");
  expect(await second.show("two", "shared")).toBe("<p>https://two.test/shared</p>");
  expect(fetched).toHaveBeenCalledTimes(2);
  await second.close();
});

it("shows the post's text when cleaning breaks, instead of ending the app", async () => {
  const make = uuid.make;
  uuid.make = () => {
    throw new Error("No random numbers");
  };
  try {
    const only = await reader();
    expect(await only.show("one", "broken")).toBe("text");
    await only.close();
  } finally {
    uuid.make = make;
  }
});

it("lets go of the oldest pages when the kept ones grow large", async () => {
  // A picture of 30 by 20.
  const header = "iVBORw0KGgoAAAANSUhEUgAAAB4AAAAUCAIAAAAAAAAAfwAAAElEQVQA";
  const picture = `<img src="data:image/png;base64,${header}${"A".repeat(7_000_000)}">`;
  fetched.mockImplementation(async () => new Response(picture));
  const only = await reader();
  for (const page of ["a", "b", "c"]) await only.show("large", page);
  expect(fetched).toHaveBeenCalledTimes(3);
  await only.show("large", "c");
  await only.show("large", "b");
  expect(fetched).toHaveBeenCalledTimes(3);
  await only.show("large", "a");
  expect(fetched).toHaveBeenCalledTimes(4);
  await only.close();
});

it.each([
  // As the server sends them: 320 only stands in for a height that nobody measured.
  [
    "measured",
    {
      heights: [
        [360, 640],
        [720, 520],
      ] as const,
    },
  ],
  ["unmeasured", {}],
])("shows all of a tall page that was %s", async (kind, heights) => {
  const onShowWhole = vi.fn();
  const element = document.createElement("div");
  const root = createRoot(element);
  await act(async () =>
    root.render(
      <FeedPageView
        page={{ attachmentId: "a", height: 320, ...heights }}
        cleaned={{ html: "<p>x</p>", links: false }}
        open
        title="Report"
        body="Report"
        onShowWhole={onShowWhole}
        onFailed={() => {}}
      />,
    ),
  );
  const button = () => element.querySelector("button");
  expect(button()?.textContent).toBe("Show all");
  // A page that scrolls inside its frame does not say that there is more.
  expect(view.props.scrollEnabled).toBe(false);
  await act(async () => button()?.click());
  if (kind === "measured") {
    expect(view.props).toMatchObject({ scrollEnabled: true, style: { height: 640 } });
    expect(button()?.textContent).toBe("Show less");
    expect(onShowWhole).not.toHaveBeenCalled();
  } else expect(onShowWhole).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});

it("closes the view off, as a private one only on iOS", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <FeedPageView
        page={pageOf("a")}
        cleaned={{ html: "<p>x</p>", links: false }}
        open
        title="Report"
        body="Report"
        onShowWhole={() => {}}
        onFailed={() => {}}
      />,
    ),
  );
  expect(view.props).toMatchObject({
    incognito: true,
    javaScriptEnabled: false,
    cacheEnabled: false,
  });
  expect((view.props.source as { html: string }).html).toContain("font-src 'none'");
  // Else a card with rounded corners hides the right half of a wide table for good.
  expect((view.props.source as { html: string }).html).toContain(
    ":has(table,pre){overflow:visible!important}",
  );
  await act(async () => root.unmount());
  // The build writes the platform into the view, so Android's answer is asked for here.
  expect(feedPageViewIsPrivate("android")).toBe(false);
});
