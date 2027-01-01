import type { LegendListRef } from "@legendapp/list/react";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useStableCallback } from "../../hooks/useStableCallback";
import { attachTimelineViewport, type TimelineNavigation } from "./timelineViewport";
import { useTimelineFollow } from "./useTimelineFollow";

const CHAT_HEIGHT = 600;
const COMPOSER_HEIGHT = 200;
/** What stays in view across a page step, so a reader finds their place. */
const PAGE_OVERLAP = 36;
const PAGE_STEP = CHAT_HEIGHT - COMPOSER_HEIGHT - PAGE_OVERLAP;

function ChatProbe({
  inset = 0,
  onNavigate = () => {},
}: {
  inset?: number;
  onNavigate?: (navigation: TimelineNavigation) => void;
}) {
  const legendListRef = useRef<LegendListRef | null>(null);
  const {
    attachTimelineViewport: attachFollow,
    attachComposerOverlay,
    onTimelineFooterGrowStable,
  } = useTimelineFollow({
    legendListRef,
    composerTimelineInset: inset,
    routeThreadKey: "page-keys",
    activeThreadKey: "page-keys",
    isServerThread: false,
    serverProjection: null,
    threadStatus: "live",
    activeActivityRun: null,
    activeRunningTurnId: null,
    timelineEntries: [],
    timelineAnchorMessageId: null,
    setTimelineAnchor: () => {},
  });
  const attach = useStableCallback((node: HTMLDivElement | null) => {
    if (node === null) return;
    const viewport = attachTimelineViewport(node);
    const detach = attachFollow(viewport);
    const unsubscribe = viewport.subscribe(onNavigate);
    return () => {
      unsubscribe();
      detach();
      viewport.dispose();
    };
  });
  return (
    <>
      <div
        ref={attach}
        data-testid="chat"
        tabIndex={-1}
        style={{ height: CHAT_HEIGHT, overflowY: "auto" }}
      >
        <button type="button">Fold</button>
        <div style={{ height: 4000 }} />
      </div>
      <button type="button" onClick={onTimelineFooterGrowStable}>
        Grow the footer
      </button>
      <div ref={attachComposerOverlay} style={{ height: COMPOSER_HEIGHT }} />
    </>
  );
}

it("pages the chat by what the message box leaves visible", async () => {
  await using screen = await render(<ChatProbe />, { router: false });
  const chat = screen.getByTestId("chat").element() as HTMLElement;
  chat.focus();

  await userEvent.keyboard("{PageDown}");
  await vi.waitFor(() => expect(chat.scrollTop).toBe(PAGE_STEP));
  await userEvent.keyboard("[Space]");
  await vi.waitFor(() => expect(chat.scrollTop).toBe(2 * PAGE_STEP));
  await userEvent.keyboard("{Shift>}[Space]{/Shift}");
  await vi.waitFor(() => expect(chat.scrollTop).toBe(PAGE_STEP));
  await userEvent.keyboard("{PageUp}");
  await vi.waitFor(() => expect(chat.scrollTop).toBe(0));
});

it("leaves Space to a focused button in the chat", async () => {
  await using screen = await render(<ChatProbe />, { router: false });
  const button = screen.getByRole("button", { name: "Fold" }).element() as HTMLElement;
  const pressed = vi.fn();
  button.addEventListener("click", pressed);
  button.focus();

  await userEvent.keyboard("[Space]");

  expect(pressed).toHaveBeenCalledOnce();
  expect(screen.getByTestId("chat").element().scrollTop).toBe(0);
});

it("leaves the page keys alone while the focus is outside the chat", async () => {
  await using _screen = await render(<ChatProbe />, { router: false });
  (document.activeElement as HTMLElement | null)?.blur();
  const pressed = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
  window.addEventListener("keydown", pressed);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", pressed),
  };

  await userEvent.keyboard("{PageDown}[Space]");

  expect(pressed.mock.results.map(({ value }) => value)).toEqual([false, false]);
});

it("does not take a growing message box or footer for a command of the reader", async () => {
  const onNavigate = vi.fn();
  await using screen = await render(<ChatProbe onNavigate={onNavigate} />, { router: false });
  await screen.rerender(<ChatProbe inset={40} onNavigate={onNavigate} />);
  screen
    .getByRole("button", { name: "Grow the footer" })
    .element()
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  // It would end the way back to a row that still loads.
  expect(onNavigate).not.toHaveBeenCalled();
});
