import { EnvironmentId } from "@weave/contracts";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const asset = vi.hoisted(() => ({ url: null as string | null }));
vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () =>
    asset.url === null
      ? ({ _tag: "Failure" } as never)
      : { _tag: "Success", url: asset.url, expiresAt: Date.now() + 60 * 60_000 },
}));

import { ChannelPostPage } from "./ChannelPostPage";

function servePage(html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  asset.url = url;
  return {
    [Symbol.dispose]: () => {
      asset.url = null;
      URL.revokeObjectURL(url);
    },
  };
}

const renderPage = (props: Partial<ComponentProps<typeof ChannelPostPage>> = {}) =>
  render(
    <>
      <ChannelPostPage
        environmentId={EnvironmentId.make("environment")}
        page={{ attachmentId: "feed_page-html", height: 200 }}
        title="Chart"
        onFailed={() => undefined}
        onOpenLink={() => undefined}
        {...props}
      />
      <p>Next post</p>
    </>,
  );

it("keeps the feed still while a tall page loads and asks before its links open", async () => {
  using _page = servePage(
    `<a href="https://example.com/report">Full report</a><div style="height:900px"></div>`,
  );
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  const onOpenLink = vi.fn();
  await using screen = await renderPage({ onOpenLink });
  const next = screen.getByText("Next post");
  // Within the document, since reaching a control scrolls it.
  const top = () => next.element().getBoundingClientRect().top + window.scrollY;
  const reserved = top();
  const showAll = screen.getByRole("button", { name: "Show all" });
  await expect.element(showAll).toBeVisible();
  expect(top()).toBe(reserved);

  await page.frameLocator(screen.getByTitle("Chart")).getByText("Full report").click();
  expect(onOpenLink).toHaveBeenCalledExactlyOnceWith(
    "https://example.com/report",
    expect.anything(),
  );
  expect(opened).not.toHaveBeenCalled();

  await showAll.click();
  await vi.waitFor(() => expect(top()).toBeGreaterThan(reserved + 600));
  await screen.getByRole("button", { name: "Show less" }).click();
  expect(top()).toBe(reserved);
});

it("shrinks a page that is wider than its post, so no figure is cut off", async () => {
  using _page = servePage(
    `<style>td{padding:0 9px;white-space:nowrap}</style><table><tr><td>Standard invoices</td><td>1,204</td><td>84,310.50</td></tr></table>`,
  );
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(260, 600);
  await using screen = await renderPage();
  const frame = screen.getByTitle("Chart");
  await expect.element(page.frameLocator(frame).getByText("84,310.50")).toBeVisible();
  const { contentDocument, clientWidth } = frame.element() as HTMLIFrameElement;
  const last = contentDocument!.querySelector("td:last-child")!;
  await vi.waitFor(() =>
    expect(last.getBoundingClientRect().right).toBeLessThanOrEqual(clientWidth),
  );
});

it("runs nothing in a page and lets it reach no address, not even by a click", async () => {
  const port = await commands.openLocalListener();
  const at = `http://127.0.0.1:${port}`;
  const call = (name: string) => `parent.feedPageRan=true;fetch('${at}/${name}')`;
  using _page = servePage(`<!doctype html><html><head>
    <meta http-equiv="refresh" content="0;url=${at}/refresh">
    <link rel="preconnect" href="${at}"><link rel="stylesheet" href="${at}/sheet">
    <style>@import url(${at}/import);body{background:url(${at}/background)}
      summary:hover{background:url(${at}/hover)}</style>
    <script>${call("script")};
      const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${port}" }] });
      peer.createDataChannel("x"); peer.createOffer().then((offer) => peer.setLocalDescription(offer));
    </script></head><body onload="${call("body")}">
    <details><summary>More</summary><p>Unfolded</p></details>
    <a href="${at}/link" ping="${at}/ping" target="_blank">Web link</a>
    <a href="javascript:${call("href")}">Script link</a>
    <span data-weave-href="javascript:${call("own")}">Own address</span>
    <audio src="${at}/audio"></audio>
    <img src="${at}/image" onerror="${call("image")}"><img src="data:image/png,x" onerror="${call("data")}">
    <form action="${at}/form"><button onclick="${call("button")}">Send</button></form>
    <svg width="200" height="40" onload="${call("svg")}"><script>${call("svg-script")}</script>
      <image href="${at}/svg-image" width="9" height="9"/>
      <a href="${at}/svg-link"><text y="20">Drawn link</text></a></svg>
    <iframe src="${at}/frame"></iframe><object data="${at}/object"></object>
    <video src="${at}/video" poster="${at}/poster" autoplay></video></body></html>`);
  const onOpenLink = vi.fn();
  await using screen = await renderPage({ onOpenLink });
  const title = screen.getByTitle("Chart");
  const frame = page.frameLocator(title);
  await frame.getByText("More").click();
  await expect.element(frame.getByText("Unfolded")).toBeVisible();
  await frame.getByText("Web link").click();
  await frame.getByText("Web link").click({ button: "middle" });
  await frame.getByText("Script link").click();
  await frame.getByText("Own address").click();
  await frame.getByText("Send").click();
  await frame.getByText("Drawn link").click();
  expect(onOpenLink.mock.calls.map(([url, { button }]) => [url, button])).toEqual([
    [`${at}/link`, 0],
    [`${at}/link`, 1],
    [`${at}/svg-link`, 0],
  ]);

  // The policy would block outside media as well; it must not even get that far.
  const shown = (title.element() as HTMLIFrameElement).contentDocument!;
  expect(
    [...shown.querySelectorAll("img, image, video, audio, iframe, object, link")].map((node) =>
      node.getAttribute("src"),
    ),
  ).toEqual(["data:image/png,x"]);

  // With the app's origin, a script in this frame could act as the user.
  expect(title.element().getAttribute("sandbox")).toBe("allow-same-origin");
  expect(window).not.toHaveProperty("feedPageRan");
  // The listener does hear this test, so its silence about the page means something.
  await fetch(`${at}/control`);
  expect(await commands.closeLocalListener()).toEqual(["GET /control HTTP/1.1"]);
});

it("reports a page whose file is gone behind a valid address, so the post can show its text", async () => {
  using _page = servePage("");
  using _fetch = vi
    .spyOn(window, "fetch")
    .mockResolvedValue(new Response("Not Found", { status: 404 }));
  const onFailed = vi.fn();
  await using screen = await renderPage({ onFailed });
  await vi.waitFor(() => expect(onFailed).toHaveBeenCalledOnce());
  expect(screen.getByTitle("Chart").query()).toBeNull();
});

it("takes only the room of a short page that was stored without being measured", async () => {
  using _page = servePage("<ul><li>One</li><li>Two</li></ul>");
  await using screen = await renderPage({ page: { attachmentId: "feed_page-html", height: 320 } });
  const frame = screen.getByTitle("Chart");
  await expect.element(page.frameLocator(frame).getByText("Two")).toBeVisible();
  const box = () => frame.element().parentElement!.parentElement!.getBoundingClientRect().height;
  await vi.waitFor(() => expect(box()).toBeLessThan(110));
  expect(screen.getByRole("button", { name: "Show all" }).query()).toBeNull();
});

it("shows a short page whole when its words wrap to more lines than were measured", async () => {
  using _page = servePage(`<div style="height:130px">Two rows</div>`);
  await using screen = await renderPage({ page: { attachmentId: "feed_page-html", height: 60 } });
  const frame = screen.getByTitle("Chart");
  const box = () => frame.element().parentElement!.parentElement!.getBoundingClientRect().height;
  await vi.waitFor(() => expect(box()).toBeGreaterThan(145));
  expect(screen.getByRole("button", { name: "Show all" }).query()).toBeNull();
});
