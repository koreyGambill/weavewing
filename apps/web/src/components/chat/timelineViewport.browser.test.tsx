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

  describe.each([
    { gesture: "wheel", move: () => new WheelEvent("wheel", { deltaY: 10 }) },
    { gesture: "touch", move: () => new TouchEvent("touchmove") },
  ])("a $gesture gesture", ({ gesture, move }) => {
    async function renderThread(row: "hidden" | "shown" | "none") {
      // A turn ends the gesture of the test before, which would go on into this one.
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 }));
      const screen = await render(
        <div data-testid="timeline" style={{ height: 300, overflowY: "auto" }}>
          {row !== "none" && (
            <div
              data-testid="row"
              data-timeline-row-id="row"
              style={{ height: 1200, opacity: row === "hidden" ? 0 : 1 }}
            />
          )}
        </div>,
        { router: false },
      );
      const timeline = screen.getByTestId("timeline").element() as HTMLElement;
      const viewport = attachTimelineViewport(timeline);
      const heard = vi.fn();
      viewport.subscribe(({ source }) => heard(source));
      return {
        screen,
        viewport,
        heard,
        send: (event = move()) => timeline.dispatchEvent(event),
        sendUntilHeard: () =>
          vi.waitFor(
            () => {
              timeline.dispatchEvent(move());
              expect(heard).toHaveBeenCalledWith(gesture);
            },
            { timeout: 5_000 },
          ),
        [Symbol.asyncDispose]: async () => {
          viewport.dispose();
          await screen[Symbol.asyncDispose]();
        },
      };
    }

    it("is heard once the reader has seen the thread, whatever it still loads", async () => {
      await using thread = await renderThread("hidden");
      const begunBefore = move();
      thread.viewport.awaitFirstView("first", true);
      thread.send();
      expect(thread.viewport.hasBeenSeen()).toBe(false);
      await expect.element(thread.screen.getByTestId("row")).toHaveStyle({ opacity: "0" });
      thread.send();
      expect(thread.heard).not.toHaveBeenCalled();
      thread.viewport.navigate({ releasesFollow: true });
      expect(thread.heard.mock.calls).toEqual([["command"]]);

      (thread.screen.getByTestId("row").element() as HTMLElement).style.opacity = "1";
      await thread.sendUntilHeard();
      expect(thread.viewport.hasBeenSeen()).toBe(true);
      thread.heard.mockClear();
      thread.send(begunBefore);
      expect(thread.heard).not.toHaveBeenCalled();
      thread.viewport.awaitFirstView("first", true);
      thread.send();
      expect(thread.heard).toHaveBeenCalledTimes(1);

      thread.heard.mockClear();
      thread.viewport.awaitFirstView("second", true);
      thread.send();
      expect(thread.heard).not.toHaveBeenCalled();
      await thread.sendUntilHeard();
    });

    it.each([{ row: "shown" as const }, { row: "hidden" as const }])(
      "is heard right after the first paint of a row $row until then, however long the next frame takes",
      async ({ row }) => {
        await using thread = await renderThread(row);
        const element = thread.screen.getByTestId("row").element() as HTMLElement;
        thread.viewport.awaitFirstView("first", true);
        await new Promise<void>((resolve) => {
          // Runs in the first frame that shows the thread, after the viewport's own callback in it.
          // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- the moment between a paint and the next frame is what this tests
          requestAnimationFrame(() => {
            element.style.opacity = "1";
            thread.send();
            expect(thread.heard).not.toHaveBeenCalled();
            const afterPaint = new MessageChannel();
            afterPaint.port1.onmessage = () => {
              thread.send();
              afterPaint.port1.close();
              resolve();
            };
            afterPaint.port2.postMessage(null);
          });
        });
        expect(thread.heard).toHaveBeenCalledWith(gesture);
      },
    );

    it("is not heard before a row is drawn, also when an earlier frame is reported late", async () => {
      await using thread = await renderThread("hidden");
      const element = thread.screen.getByTestId("row").element() as HTMLElement;
      thread.viewport.awaitFirstView("first", true);
      await new Promise<void>((resolve) => {
        // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- the row must appear between a paint and the next frame
        requestAnimationFrame(() => {
          const afterPaint = new MessageChannel();
          afterPaint.port1.onmessage = async () => {
            afterPaint.port1.close();
            element.style.opacity = "1";
            // Lets the viewport hear of the change, but draws nothing.
            await Promise.resolve();
            thread.send();
            resolve();
          };
          afterPaint.port2.postMessage(null);
        });
      });
      expect(thread.heard).not.toHaveBeenCalled();
      await thread.sendUntilHeard();
    });

    it("is heard at once in a thread without rows, which can show other things", async () => {
      await using thread = await renderThread("none");
      thread.viewport.awaitFirstView("first", false);
      thread.send();
      expect(thread.heard).not.toHaveBeenCalled();
      // Well before the wait for a row would end by itself.
      await vi.waitFor(() => expect(thread.viewport.hasBeenSeen()).toBe(true), { timeout: 500 });
      thread.send();
      expect(thread.heard).toHaveBeenCalledWith(gesture);
    });

    it("is heard soon after something around the thread shows it", async () => {
      await using thread = await renderThread("shown");
      const around = thread.viewport.scrollNode.parentElement!;
      around.style.opacity = "0";
      thread.viewport.awaitFirstView("first", true);
      await expect.element(thread.screen.getByTestId("row")).toBeInTheDocument();
      thread.send();
      expect(thread.heard).not.toHaveBeenCalled();
      around.style.opacity = "1";
      // Well before the wait for a row would end by itself.
      await vi.waitFor(() => expect(thread.viewport.hasBeenSeen()).toBe(true), { timeout: 500 });
      thread.send();
      expect(thread.heard).toHaveBeenCalledWith(gesture);
    });

    it("is heard again in a thread that never shows, as in a hidden pane", async () => {
      await using thread = await renderThread("hidden");
      thread.viewport.awaitFirstView("first", true);
      thread.send();
      expect(thread.heard).not.toHaveBeenCalled();
      await thread.sendUntilHeard();
    });

    it("is heard in a chat while the one beside it has not been seen", async () => {
      await using beside = await renderThread("shown");
      await using main = await renderThread("shown");
      main.viewport.awaitFirstView("main", true);
      beside.send();
      main.send();
      expect(beside.heard).toHaveBeenCalledWith(gesture);
      expect(main.heard).not.toHaveBeenCalled();
    });
  });

  it("reads a finger's direction from its last place, also from before the first view", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, overflowY: "auto" }}>
        <div data-testid="row" data-timeline-row-id="row" style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const row = screen.getByTestId("row").element() as HTMLElement;
    timeline.scrollTop = 500;
    const onUserScrollUp = vi.fn();
    const viewport = attachTimelineViewport(timeline, undefined, onUserScrollUp);
    using _viewport = { [Symbol.dispose]: viewport.dispose };
    const finger = (type: "touchstart" | "touchmove", clientY: number) =>
      row.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          touches: [new Touch({ identifier: 1, target: row, clientY })],
        }),
      );
    viewport.awaitFirstView("first", true);
    finger("touchstart", 100);
    finger("touchmove", 60);
    expect(onUserScrollUp).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(viewport.hasBeenSeen()).toBe(true));
    // Down by ten pixels, which scrolls the thread up.
    finger("touchmove", 70);
    expect(onUserScrollUp).toHaveBeenCalledTimes(1);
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
