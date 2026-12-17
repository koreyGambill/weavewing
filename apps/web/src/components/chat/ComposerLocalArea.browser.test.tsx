import { EnvironmentId, ThreadId } from "@weave/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerLocalArea } from "./ComposerLocalArea";
import {
  dropComposerLocalArea,
  setComposerQuickLookHeight,
  useComposerLocalArea,
} from "./composerLocalAreaState";

import "~/index.css";

const threadRef = {
  environmentId: EnvironmentId.make("environment-quick-look"),
  threadId: ThreadId.make("thread-quick-look"),
};

/** A chat column with a toggle, the quick look above a draft, and a menu portalled outside. */
function QuickLookHarness(props: {
  readonly onOpenInPanel: () => void;
  readonly chatHeight: number;
}) {
  const { open, toggle, select } = useComposerLocalArea(threadRef);
  const [draft, setDraft] = useState("");
  const tab = open?.tab ?? "first";
  return (
    <div
      data-chat-column
      className="flex flex-col justify-end"
      style={{ height: props.chatHeight }}
    >
      <p>Chat history</p>
      <div data-chat-composer-stack className="relative">
        {open === null ? null : (
          <ComposerLocalArea
            threadRef={threadRef}
            id="quick-look"
            label="Peek"
            regionLabel="Peek in this thread"
            icon={null}
            tabs={{
              label: "Peek views",
              value: tab,
              items: [
                { value: "first", label: "First" },
                { value: "second", label: "Second" },
              ],
            }}
            onOpenInPanel={props.onOpenInPanel}
          >
            <p>{tab === "first" ? "First content" : "Second content"}</p>
            <div className="h-[900px]" />
          </ComposerLocalArea>
        )}
        <div data-slot="composer-shell">
          <textarea aria-label="Draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
        </div>
        <button type="button" onClick={(event) => toggle("agents", event.currentTarget)}>
          Toggle peek
        </button>
        <button type="button" onClick={(event) => select("agents", event.currentTarget, "second")}>
          Show second
        </button>
      </div>
      <div role="menu" aria-label="Portalled menu" tabIndex={-1}>
        Menu item
      </div>
    </div>
  );
}

async function renderHarness(chatHeight = 600) {
  dropComposerLocalArea(threadRef);
  setComposerQuickLookHeight(null);
  const onOpenInPanel = vi.fn();
  const screen = await render(
    <QuickLookHarness onOpenInPanel={onOpenInPanel} chatHeight={chatHeight} />,
  );
  return { screen, onOpenInPanel };
}

const quickLook = () => page.getByRole("region", { name: "Peek in this thread" });
const toggleButton = () => page.getByRole("button", { name: "Toggle peek" });

it("restores an expanded quick look on the first Escape and closes it on the second", async () => {
  const { screen } = await renderHarness();
  await using _screen = screen;
  await toggleButton().click();
  await expect.element(quickLook()).toHaveFocus();
  await quickLook().getByRole("button", { name: "Expand" }).click();
  await expect.element(quickLook().getByRole("button", { name: "Restore" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(quickLook().getByRole("button", { name: "Expand" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(quickLook()).not.toBeInTheDocument();
  await expect.element(toggleButton()).toHaveFocus();
});

it("covers the draft while expanded and gives it back with its text", async () => {
  const { screen } = await renderHarness();
  await using _screen = screen;
  const draft = page.getByRole("textbox", { name: "Draft" });
  await draft.fill("half a thought");
  await toggleButton().click();
  await quickLook().getByRole("button", { name: "Expand" }).click();
  const shell = document.querySelector<HTMLElement>('[data-slot="composer-shell"]')!;
  expect(shell.inert).toBe(true);
  // The controls it covers leave the tab order with the draft.
  expect((toggleButton().element() as HTMLElement).inert).toBe(true);
  await quickLook().getByRole("button", { name: "Restore" }).click();
  expect(shell.inert).toBe(false);
  expect((toggleButton().element() as HTMLElement).inert).toBe(false);
  await expect.element(draft).toHaveValue("half a thought");
  await expect.element(quickLook().getByRole("button", { name: "Expand" })).toHaveFocus();
});

it("closes on a click in the chat unless pinned, and stays open for the draft and menus", async () => {
  const { screen } = await renderHarness();
  await using _screen = screen;
  await toggleButton().click();
  // Typing in the draft keeps it open.
  await page.getByRole("textbox", { name: "Draft" }).click();
  await userEvent.keyboard("hello");
  await expect.element(quickLook()).toBeVisible();
  await page.getByRole("menu", { name: "Portalled menu" }).click();
  await expect.element(quickLook()).toBeVisible();

  await quickLook().getByRole("button", { name: "Pin" }).click();
  await page.getByText("Chat history").click();
  await expect.element(quickLook()).toBeVisible();
  await quickLook().getByRole("button", { name: "Unpin" }).click();
  await page.getByText("Chat history").click();
  await expect.element(quickLook()).not.toBeInTheDocument();
});

it("resizes from its top edge by keyboard within bounds", async () => {
  const { screen } = await renderHarness();
  await using _screen = screen;
  await toggleButton().click();
  const body = () => document.querySelector<HTMLElement>("[data-composer-quick-look-body]")!;
  const grip = quickLook().getByRole("separator", { name: "Resize Peek" });
  (grip.element() as HTMLElement).focus();
  await userEvent.keyboard("{Home}");
  await vi.waitFor(() => expect(body().getBoundingClientRect().height).toBe(96));
  await userEvent.keyboard("{ArrowUp}");
  await vi.waitFor(() => expect(body().getBoundingClientRect().height).toBe(128));
  await userEvent.keyboard("{End}");
  const max = body().getBoundingClientRect().height;
  // The chat above keeps room, and the quick look stays under its share of the window.
  expect(max).toBeLessThanOrEqual(window.innerHeight * 0.6);
  expect(max).toBeGreaterThan(128);
  await userEvent.keyboard("{ArrowUp}");
  expect(body().getBoundingClientRect().height).toBe(max);
});

it("switches tabs by keyboard and opens the panel, closing the quick look", async () => {
  const { screen, onOpenInPanel } = await renderHarness();
  await using _screen = screen;
  await toggleButton().click();
  await quickLook().getByRole("tab", { name: "First" }).click();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(quickLook().getByRole("tab", { name: "Second" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(quickLook().getByText("Second content")).toBeVisible();
  await quickLook().getByRole("button", { name: "Open in panel" }).click();
  expect(onOpenInPanel).toHaveBeenCalledOnce();
  await expect.element(quickLook()).not.toBeInTheDocument();
});

it("takes the keyboard again when a control outside retargets it to another tab", async () => {
  const { screen } = await renderHarness();
  await using _screen = screen;
  await toggleButton().click();
  await expect.element(quickLook()).toHaveFocus();
  await page.getByRole("button", { name: "Show second" }).click();
  await expect.element(quickLook().getByText("Second content")).toBeVisible();
  await expect.element(quickLook()).toHaveFocus();
  // So the first Escape reaches it.
  await userEvent.keyboard("{Escape}");
  await expect.element(quickLook()).not.toBeInTheDocument();
});

it("keeps its header inside a short pane, whatever height the user stored", async () => {
  const { screen } = await renderHarness(300);
  await using _screen = screen;
  setComposerQuickLookHeight(480);
  await toggleButton().click();
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  await vi.waitFor(() =>
    expect(quickLook().element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      column.getBoundingClientRect().top,
    ),
  );
  await quickLook().getByRole("button", { name: "Expand" }).click();
  await vi.waitFor(() =>
    expect(quickLook().element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      column.getBoundingClientRect().top,
    ),
  );
});
