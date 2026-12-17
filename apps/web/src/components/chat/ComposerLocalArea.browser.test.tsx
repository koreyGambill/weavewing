import { EnvironmentId, ThreadId } from "@weave/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { cn } from "~/lib/utils";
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

type StackPlacement = "bottom" | "flow" | "inline-side-chat";

/**
 * A chat column with a toggle, the quick look above a draft, and a menu portalled outside. The
 * composer sits at the chat's bottom, flows right under the history, or flows under a timeline
 * that gives up its height as an inline side chat's does.
 */
function QuickLookHarness(props: {
  readonly onOpenInPanel: () => void;
  readonly chatHeight: number;
  readonly placement: StackPlacement;
  readonly draftHeight: number | undefined;
  /** The tab whose content is a single line; the other runs long. */
  readonly shortTab: "first" | "second" | undefined;
  readonly tabbed: boolean;
}) {
  const { open, toggle, select } = useComposerLocalArea(threadRef);
  const [draft, setDraft] = useState("");
  const tab = open?.tab ?? "first";
  const stack = (
    <div data-chat-composer-stack className="relative">
      {open === null ? null : (
        <ComposerLocalArea
          threadRef={threadRef}
          id="quick-look"
          label="Peek"
          regionLabel="Peek in this thread"
          icon={null}
          {...(props.tabbed && {
            tabs: {
              label: "Peek views",
              value: tab,
              items: [
                { value: "first", label: "First" },
                { value: "second", label: "Second" },
              ],
            },
          })}
          onOpenInPanel={props.onOpenInPanel}
        >
          <p>{tab === "first" ? "First content" : "Second content"}</p>
          {props.shortTab === tab ? null : <div className="h-[900px]" />}
        </ComposerLocalArea>
      )}
      <div data-slot="composer-shell">
        <textarea
          aria-label="Draft"
          value={draft}
          style={{ height: props.draftHeight }}
          onChange={(e) => setDraft(e.target.value)}
        />
      </div>
      <button type="button" onClick={(event) => toggle("agents", event.currentTarget)}>
        Toggle peek
      </button>
      <button type="button" onClick={(event) => select("agents", event.currentTarget, "second")}>
        Show second
      </button>
    </div>
  );
  const menu = (
    <div role="menu" aria-label="Portalled menu" tabIndex={-1}>
      Menu item
    </div>
  );
  if (props.placement === "inline-side-chat")
    return (
      <div data-chat-canvas className="flex flex-col" style={{ height: props.chatHeight }}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <p>Chat history</p>
          <div className="h-[600px]" />
        </div>
        <div data-chat-composer-overlay className="relative py-1">
          {stack}
        </div>
        {menu}
      </div>
    );
  return (
    <div
      data-chat-column
      className={cn("flex flex-col", props.placement === "bottom" && "justify-end")}
      style={{ height: props.chatHeight }}
    >
      <p>Chat history</p>
      {stack}
      {menu}
    </div>
  );
}

async function renderHarness(
  chatHeight = 600,
  placement: StackPlacement = "bottom",
  draftHeight?: number,
  content: { readonly shortTab?: "first" | "second"; readonly tabbed?: boolean } = {},
) {
  dropComposerLocalArea(threadRef);
  setComposerQuickLookHeight(null);
  const onOpenInPanel = vi.fn();
  const screen = await render(
    <QuickLookHarness
      onOpenInPanel={onOpenInPanel}
      chatHeight={chatHeight}
      placement={placement}
      draftHeight={draftHeight}
      shortTab={content.shortTab}
      tabbed={content.tabbed ?? true}
    />,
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

it.each([
  ["unpinned", false],
  ["pinned", true],
] as const)(
  "switches tabs by keyboard and opens the panel, staying %s on its tab until a click elsewhere",
  async (_state, pinned) => {
    const { screen, onOpenInPanel } = await renderHarness();
    await using _screen = screen;
    await toggleButton().click();
    await quickLook().getByRole("tab", { name: "First" }).click();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(quickLook().getByRole("tab", { name: "Second" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(quickLook().getByText("Second content")).toBeVisible();
    if (pinned) await quickLook().getByRole("button", { name: "Pin" }).click();
    const pin = quickLook().getByRole("button", { name: pinned ? "Unpin" : "Pin" });

    await quickLook().getByRole("button", { name: "Open in panel" }).click();
    expect(onOpenInPanel).toHaveBeenCalledOnce();
    await expect.element(quickLook().getByText("Second content")).toBeVisible();
    await expect
      .element(quickLook().getByRole("tab", { name: "Second" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(pin).toBeVisible();

    await page.getByText("Chat history").click();
    if (pinned) await expect.element(quickLook().getByText("Second content")).toBeVisible();
    else await expect.element(quickLook()).not.toBeInTheDocument();
  },
);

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

const quickLookBody = () => document.querySelector<HTMLElement>("[data-composer-quick-look-body]")!;

/** Records every height the quick look's content is given, from each commit's inline style. */
function recordBodyHeights() {
  const heights: string[] = [];
  const observer = new MutationObserver(() => heights.push(quickLookBody().style.height));
  observer.observe(quickLookBody(), { attributes: true, attributeFilter: ["style"] });
  return { heights, stop: () => observer.disconnect() };
}

it.each([
  { placement: "bottom", chatHeight: 600 },
  { placement: "flow", chatHeight: 600 },
  { placement: "inline-side-chat", chatHeight: 600 },
  { placement: "inline-side-chat", chatHeight: 420 },
] as const)(
  "keeps its fitted height when the composer sits $placement in a $chatHeight px chat",
  async ({ placement, chatHeight }) => {
    const { screen } = await renderHarness(chatHeight, placement);
    await using _screen = screen;
    await toggleButton().click();
    const area = quickLook().element().getBoundingClientRect();
    const body = () => quickLookBody().getBoundingClientRect();
    const stack = document.querySelector("[data-chat-composer-stack]")!.getBoundingClientRect();
    const chrome = body().top - area.top;
    const below = stack.bottom - body().bottom;
    // The default fit, held under the room that leaves 160 px of chat above it.
    const expected = Math.max(
      32,
      Math.min(Math.round(chatHeight * 0.4), chatHeight - below - chrome - 160),
    );
    expect(expected).toBeGreaterThan(96);
    await vi.waitFor(() => expect(body().height).toBe(expected));
  },
);

it("restores beside a tall draft at the height it had, without a taller frame first", async () => {
  const { screen } = await renderHarness(600, "bottom", 220);
  await using _screen = screen;
  setComposerQuickLookHeight(480);
  await toggleButton().click();
  await vi.waitFor(() => expect(quickLookBody().style.height).not.toBe(""));
  const before = quickLookBody().style.height;
  await quickLook().getByRole("button", { name: "Expand" }).click();
  await expect.element(quickLook().getByRole("button", { name: "Restore" })).toBeVisible();
  const recorded = recordBodyHeights();
  await quickLook().getByRole("button", { name: "Restore" }).click();
  await expect.element(quickLook().getByRole("button", { name: "Expand" })).toBeVisible();
  await vi.waitFor(() => expect(quickLookBody().style.height).toBe(before));
  recorded.stop();
  expect(recorded.heights.filter((height) => height !== "")).toEqual([before]);
});

it.each([
  { shortTab: "first", placement: "bottom", pinned: false },
  { shortTab: "second", placement: "bottom", pinned: true },
  { shortTab: "first", placement: "flow", pinned: true },
  { shortTab: "second", placement: "inline-side-chat", pinned: false },
] as const)(
  "holds its height and tab line between a short and a long tab ($shortTab short, $placement)",
  async ({ shortTab, placement, pinned }) => {
    const { screen } = await renderHarness(600, placement, undefined, { shortTab });
    await using _screen = screen;
    await toggleButton().click();
    if (pinned) await quickLook().getByRole("button", { name: "Pin" }).click();
    const tabLine = () =>
      document.querySelector("[data-composer-quick-look-tabs]")!.getBoundingClientRect().top;
    const draft = page.getByRole("textbox", { name: "Draft" });
    const draftTop = () => (draft.element() as HTMLElement).getBoundingClientRect().top;
    await expect.element(quickLook().getByText("First content")).toBeVisible();
    await vi.waitFor(() => expect(quickLookBody().getAttribute("style")).not.toBeNull());
    const first = { body: quickLookBody().getBoundingClientRect().height, tabs: tabLine() };
    const firstDraftTop = draftTop();

    await quickLook().getByRole("tab", { name: "Second" }).click();
    await expect.element(quickLook().getByText("Second content")).toBeVisible();
    expect(quickLookBody().getBoundingClientRect().height).toBe(first.body);
    expect(tabLine()).toBe(first.tabs);
    expect(draftTop()).toBe(firstDraftTop);

    await quickLook().getByRole("tab", { name: "First" }).click();
    await expect.element(quickLook().getByText("First content")).toBeVisible();
    expect(quickLookBody().getBoundingClientRect().height).toBe(first.body);
    expect(tabLine()).toBe(first.tabs);

    // The draft still takes clicks and typing with the quick look open, pinned or not.
    await draft.click();
    await userEvent.keyboard("still typing");
    await expect.element(draft).toHaveValue("still typing");
    await expect.element(quickLook()).toBeVisible();
  },
);

it("keeps a resized height across tabs of any length", async () => {
  const { screen } = await renderHarness(600, "bottom", undefined, { shortTab: "second" });
  await using _screen = screen;
  await toggleButton().click();
  const grip = quickLook().getByRole("separator", { name: "Resize Peek" });
  (grip.element() as HTMLElement).focus();
  await userEvent.keyboard("{Home}{ArrowUp}");
  await vi.waitFor(() => expect(quickLookBody().getBoundingClientRect().height).toBe(128));
  await quickLook().getByRole("tab", { name: "Second" }).click();
  await expect.element(quickLook().getByText("Second content")).toBeVisible();
  expect(quickLookBody().getBoundingClientRect().height).toBe(128);
});

it("fits short content without tabs instead of holding the default height", async () => {
  const { screen } = await renderHarness(600, "bottom", undefined, {
    shortTab: "first",
    tabbed: false,
  });
  await using _screen = screen;
  await toggleButton().click();
  await expect.element(quickLook().getByText("First content")).toBeVisible();
  await vi.waitFor(() => expect(quickLookBody().style.maxHeight).not.toBe(""));
  const body = quickLookBody();
  expect(body.style.height).toBe("");
  expect(body.getBoundingClientRect().height).toBeLessThan(96);
  expect(body.getBoundingClientRect().height).toBe(body.scrollHeight);
});
