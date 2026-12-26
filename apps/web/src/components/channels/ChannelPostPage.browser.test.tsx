import { EnvironmentId } from "@weave/contracts";
import { injectHtmlRenderBootstrap } from "@weave/shared/htmlRender";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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
  const url = URL.createObjectURL(
    new Blob([injectHtmlRenderBootstrap(html)], { type: "text/html" }),
  );
  asset.url = url;
  return {
    [Symbol.dispose]: () => {
      asset.url = null;
      URL.revokeObjectURL(url);
    },
  };
}

const environmentId = EnvironmentId.make("environment");

it("keeps the feed still while a tall page loads and asks before its links open", async () => {
  using _page = servePage(
    `<a href="https://example.com/report">Full report</a><div style="height:900px"></div>`,
  );
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  const onOpenLink = vi.fn();
  await using screen = await render(
    <>
      <ChannelPostPage
        environmentId={environmentId}
        page={{ attachmentId: "page-html", height: 200 }}
        title="Chart"
        onFailed={() => undefined}
        onOpenLink={onOpenLink}
      />
      <p>Next post</p>
    </>,
  );
  const next = screen.getByText("Next post");
  // Within the document, since reaching a control scrolls it.
  const top = () => next.element().getBoundingClientRect().top + window.scrollY;
  const reserved = top();
  const showAll = screen.getByRole("button", { name: "Show all" });
  await expect.element(showAll).toBeVisible();
  expect(top()).toBe(reserved);

  await page.frameLocator(screen.getByTitle("Chart")).getByText("Full report").click();
  await vi.waitFor(() =>
    expect(onOpenLink).toHaveBeenCalledExactlyOnceWith("https://example.com/report"),
  );
  expect(opened).not.toHaveBeenCalled();

  await showAll.click();
  await vi.waitFor(() => expect(top()).toBeGreaterThan(reserved + 600));
  await screen.getByRole("button", { name: "Show less" }).click();
  expect(top()).toBe(reserved);
});

it("reports a page that is gone, so the post can show its text", async () => {
  const onFailed = vi.fn();
  await using _screen = await render(
    <ChannelPostPage
      environmentId={environmentId}
      page={{ attachmentId: "page-html", height: 200 }}
      title="Chart"
      onFailed={onFailed}
      onOpenLink={() => undefined}
    />,
  );
  await vi.waitFor(() => expect(onFailed).toHaveBeenCalled());
});
