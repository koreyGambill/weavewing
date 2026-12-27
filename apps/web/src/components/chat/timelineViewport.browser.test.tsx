import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { attachTimelineViewport } from "./timelineViewport";

describe("attachTimelineViewport", () => {
  it("reports an upward scroll only while input is on an embedded frame", async () => {
    // A plain scroller; the viewport needs no routes.
    await using screen = await render(
      <div>
        <div data-testid="outside" style={{ height: 40 }} />
        <div data-testid="timeline" style={{ height: 300, overflowY: "auto" }}>
          <div style={{ height: 1200 }} />
          {/* Real renders have their own origin, so they run in their own process. Playwright sends
              the mouse straight there, and this page misses the hover that a real mouse causes. */}
          <iframe
            title="render"
            sandbox="allow-same-origin"
            srcDoc="<p>frame</p>"
            style={{ display: "block", height: 200 }}
          />
          <div data-testid="tail" style={{ height: 1200 }} />
        </div>
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const tail = screen.getByTestId("tail").element() as HTMLElement;
    const scrolled = () =>
      new Promise<void>((resolve) =>
        timeline.addEventListener("scroll", () => resolve(), { once: true }),
      );
    let scroll = scrolled();
    timeline.scrollTop = 1500;
    await scroll;
    const viewport = attachTimelineViewport(timeline);
    const sources: string[] = [];
    viewport.subscribe((navigation) => sources.push(navigation.source));

    await userEvent.hover(screen.getByTestId("outside"));
    scroll = scrolled();
    timeline.scrollTop -= 100;
    await scroll;
    // Content that shrinks and grows back in one task clamps scrollTop with no input at all.
    scroll = scrolled();
    timeline.scrollTop = timeline.scrollHeight;
    await scroll;
    scroll = scrolled();
    tail.style.height = "400px";
    void timeline.scrollTop;
    tail.style.height = "1200px";
    await scroll;
    expect(sources).toEqual([]);

    await userEvent.hover(screen.getByTitle("render"));
    scroll = scrolled();
    timeline.scrollTop -= 100;
    await scroll;
    expect(sources).toEqual(["scroll"]);
    const frame = screen.getByTitle("render").element() as HTMLIFrameElement;
    const resize = (height: number, source: Window | null = frame.contentWindow) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          data: { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height } },
        }),
      );
    sources.length = 0;
    resize(200);
    resize(400);
    expect(sources).toEqual([]);
    frame.focus();
    resize(400, window);
    resize(400);
    expect(sources).toEqual([]);
    resize(600);
    resize(200);
    expect(sources).toEqual(["command", "command"]);
    viewport.dispose();
    resize(800);
    expect(sources).toEqual(["command", "command"]);
  });

  it("keeps an armed upward gesture from treating layout shrinkage or navigation as input", async () => {
    // A plain scroller; the viewport needs no routes.
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, overflowY: "auto" }}>
        <div data-testid="content" style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const content = screen.getByTestId("content").element() as HTMLElement;
    timeline.scrollTop = 180;
    const onUserScrollUp = vi.fn();
    const viewport = attachTimelineViewport(timeline, undefined, onUserScrollUp);
    using _viewport = { [Symbol.dispose]: viewport.dispose };

    const wheelUp = () => timeline.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 }));
    const scroll = (top: number) => {
      timeline.scrollTop = top;
      timeline.dispatchEvent(new Event("scroll"));
    };

    wheelUp();
    content.style.height = "1100px";
    // A row shrinking above the viewport can pull its anchor up with it.
    scroll(80);
    expect(onUserScrollUp).toHaveBeenCalledTimes(1);

    scroll(500);
    wheelUp();
    viewport.navigate({ releasesFollow: true });
    scroll(50);
    expect(onUserScrollUp).toHaveBeenCalledTimes(2);

    scroll(500);
    wheelUp();
    using _hold = { [Symbol.dispose]: viewport.holdProgrammaticScroll() };
    scroll(50);
    expect(onUserScrollUp).toHaveBeenCalledTimes(3);
  });

  it("hears a gesture only once the reader has seen the thread it is meant for", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, overflowY: "auto" }}>
        <div data-testid="row" data-timeline-row-id="row" style={{ height: 1200, opacity: 0 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const row = screen.getByTestId("row").element() as HTMLElement;
    const viewport = attachTimelineViewport(timeline);
    using _viewport = { [Symbol.dispose]: viewport.dispose };
    const heard = vi.fn();
    viewport.subscribe(({ source }) => heard(source));
    const wheel = () => new WheelEvent("wheel", { deltaY: 10 });
    const turnUntilHeard = () =>
      vi.waitFor(() => {
        timeline.dispatchEvent(wheel());
        expect(heard).toHaveBeenCalledWith("wheel");
      });
    const begunBefore = wheel();

    viewport.awaitFirstView("first");
    timeline.dispatchEvent(wheel());
    // The thread takes long to show, and nothing of it can be seen yet.
    await expect.element(screen.getByTestId("row")).toHaveStyle({ opacity: "0" });
    timeline.dispatchEvent(wheel());
    expect(heard).not.toHaveBeenCalled();
    viewport.navigate({ releasesFollow: true });
    expect(heard.mock.calls).toEqual([["command"]]);

    // Seen is enough, whatever the thread still loads.
    row.style.opacity = "1";
    await turnUntilHeard();
    heard.mockClear();
    timeline.dispatchEvent(begunBefore);
    expect(heard).not.toHaveBeenCalled();
    viewport.awaitFirstView("first");
    timeline.dispatchEvent(wheel());
    expect(heard).toHaveBeenCalledTimes(1);

    heard.mockClear();
    viewport.awaitFirstView("second");
    timeline.dispatchEvent(wheel());
    expect(heard).not.toHaveBeenCalled();
    await turnUntilHeard();
  });

  it("reports a scrollbar press but not a click on the scroller's empty padding", async () => {
    await using screen = await render(
      <div
        data-testid="timeline"
        style={{ height: 300, width: 400, overflowY: "auto", padding: "0 42px" }}
      >
        <div style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const viewport = attachTimelineViewport(timeline);
    const navigations: unknown[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    await userEvent.click(screen.getByTestId("timeline"), { position: { x: 10, y: 150 } });
    await userEvent.click(screen.getByTestId("timeline"), {
      position: { x: timeline.offsetWidth - 2, y: 150 },
    });

    expect(navigations).toEqual([
      { source: "pointer", onScrollbar: false },
      { source: "pointer", onScrollbar: true },
    ]);
    viewport.dispose();
  });
});
