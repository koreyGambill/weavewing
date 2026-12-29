import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, type ThreadQuestion, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { TileAppearanceContext } from "../../hooks/tileAppearance";
import { getThemeSnapshot, setAppearanceMode } from "../../hooks/useTheme";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";
import { getStandardThemeColors, type ThemeAppearance } from "../../themePalette";
import ChatMarkdown from "../ChatMarkdown";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { act, render } from "../../../test/render";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

const writes = vi.hoisted(() => ({ sent: [] as unknown[] }));
vi.mock(import("../../state/use-atom-command"), async () => {
  const command = async ({ input }: { input: unknown }) => {
    writes.sent.push(input);
    return { _tag: "Success", value: { revision: 1, questions: [] } };
  };
  return { useAtomCommand: (() => command) as never };
});
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    threadQuestionDraft: {
      ...actual.threadQuestionDraft,
      permissionAtom: () => Atom.make(true),
    } as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQueryRefresh: () => ({ refresh: () => {}, isPending: () => false }),
}));
// The frame loads its page from the environment; the test reads which page it was given. The
// "tightest" page draws at a fixed 350 px, wider than a tile, and reports that width as a page does.
const MOCK_FRAME_HEIGHTS: Readonly<Record<string, number>> = {
  "thread-1-rows-html": 200,
  "thread-1-long-html": 600,
  "thread-1-legacy-html": 200,
  "thread-1-medium-html": 400,
  "thread-1-tall-html": 1200,
};
const WIDE_MOCK = "thread-1-tightest-html";
vi.mock(import("../chat/HtmlRenderFrame"), () => ({
  HtmlRenderFrame: (
    props: Parameters<typeof import("../chat/HtmlRenderFrame").HtmlRenderFrame>[0],
  ) => (
    <div
      data-testid="mock-frame"
      data-attachment={props.htmlRender.attachmentId}
      data-fullscreen-button={String(props.showFullscreenButton ?? true)}
      className="relative"
      style={{ height: MOCK_FRAME_HEIGHTS[props.htmlRender.attachmentId] ?? 96 }}
    >
      {props.htmlRender.attachmentId === "thread-1-rows-html" ? (
        <button type="button" onClick={() => props.onLoadState?.("failed")}>
          Fail the page
        </button>
      ) : null}
      {/* The page's own frame, which would take the pointer and the keyboard if it could. */}
      <iframe title={props.htmlRender.title} sandbox="allow-scripts" className="absolute inset-0" />
      {props.htmlRender.attachmentId === WIDE_MOCK ? (
        <div
          data-testid="wide-content"
          ref={() => {
            props.onContentWidth?.(350);
          }}
          style={{ width: 350, height: 8 }}
        />
      ) : (
        <div
          ref={(node) => {
            if (node && props.htmlRender.attachmentId !== "thread-1-legacy-html") {
              props.onContentWidth?.(node.clientWidth);
            }
          }}
        />
      )}
    </div>
  ),
}));

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));

const visual: ThreadQuestion = {
  id: "Q92",
  prompt: "What does one bar show?",
  options: [
    { id: "tightest", label: "Tightest limit", description: "One bar per provider." },
    { id: "pair", label: "Session and week", description: "Two thin bars per provider." },
    { id: "rows", label: "Rows", description: "Grows taller, not wider." },
  ],
  recommendedOptionIds: ["tightest"],
  multiSelect: false,
  state: "open",
  createdAt: "2026-12-11T07:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  visual: {
    options: [
      {
        optionId: "tightest",
        cost: "Hides the weekly limit.",
        why: "Reads at a glance.",
        mockAttachmentId: "thread-1-tightest-html",
      },
      { optionId: "pair", mockAttachmentId: "thread-1-pair-html" },
      { optionId: "rows", mockAttachmentId: "thread-1-rows-html" },
    ],
  },
};

const chosen = () =>
  writes.sent.flatMap((input) => {
    const answers = (input as { answers?: Record<string, { chosenOptionIds: string[] }> }).answers;
    return answers?.Q92 ? [answers.Q92.chosenOptionIds] : [];
  });

it("shows a visual question's options as tiles that the part under the picture picks, with reasons folded", async () => {
  writes.sent.length = 0;
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  const tiles = screen.getByRole("radiogroup", { name: visual.prompt });
  expect(tiles.getByRole("radio").elements()).toHaveLength(3);
  const tightest = tiles.getByRole("radio", { name: "Tightest limit" });
  await expect.element(tightest.getByText("Recommended")).toBeVisible();
  await expect.element(tightest.getByText("One bar per provider.")).toBeVisible();
  await expect.element(tightest).not.toBeChecked();
  await expect
    .element(screen.getByTestId("mock-frame").first())
    .toHaveAttribute("data-attachment", "thread-1-tightest-html");
  await expect
    .element(screen.getByTestId("mock-frame").first())
    .toHaveAttribute("data-fullscreen-button", "false");

  const rows = tiles.getByRole("radio", { name: "Rows" });
  // The card's question never takes the saved draft here, so the pick shows as the write.
  await userEvent.click(rows);
  await vi.waitFor(() => expect(chosen().at(-1)).toEqual(["rows"]));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

  await expect.element(screen.getByText("Cost: Hides the weekly limit.")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Cost and reasoning" }));
  await expect.element(screen.getByText("Cost: Hides the weekly limit.")).toBeVisible();
  await expect.element(screen.getByText("Why: Reads at a glance.")).toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Note for Q92" })).toBeVisible();
});

it("expands a tile's mock and steps through the options, picking one with Select this", async () => {
  writes.sent.length = 0;
  // A desktop window, wide enough for the dialog to show the mock larger than its tile.
  await page.viewport(1280, 900);
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: "Expand Session and week" }));
  // The dialog renders in a portal, outside the card's container.
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: /Session and week/ })).toBeVisible();
  await expect
    .element(dialog.getByTestId("mock-frame"))
    .toHaveAttribute("data-attachment", "thread-1-pair-html");
  await expect.element(dialog.getByText(/Q92 · Option 2 of 3/)).toBeVisible();
  // A small mock shows larger than its tile picture, and no taller than most of the screen.
  await vi.waitFor(() => {
    const height = dialog.getByTestId("expanded-mock").element().getBoundingClientRect().height;
    expect(height).toBeGreaterThan(2 * 96);
    expect(height).toBeLessThanOrEqual(window.innerHeight * 0.65 + 2);
  });
  // Larger than true size, it says by how much.
  await expect.element(dialog.getByText(/^Shown at \d+%$/)).toBeVisible();

  await vi.waitFor(() => expect(dialog.element().contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(dialog.getByRole("heading", { name: /Rows/ })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Next option" })).toBeDisabled();
  await userEvent.click(dialog.getByRole("button", { name: "Previous option" }));
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(dialog.getByRole("heading", { name: /Tightest limit/ })).toBeVisible();
  await expect.element(dialog.getByText("Recommended")).toBeVisible();
  await expect.element(dialog.getByText("Hides the weekly limit.")).toBeVisible();
  await expect.element(dialog.getByText("Reads at a glance.")).toBeVisible();

  await userEvent.click(dialog.getByRole("button", { name: "Select this" }));
  await vi.waitFor(() => expect(chosen().at(-1)).toEqual(["tightest"]));
});

it.each([{ multiSelect: false }, { multiSelect: true }])(
  "opens a picture on click without choosing it, then gives the focus back on Escape (choose any: $multiSelect)",
  async ({ multiSelect }) => {
    writes.sent.length = 0;
    await page.viewport(1280, 900);
    await using screen = await render(
      <ThreadQuestionCard question={{ ...visual, multiSelect }} threadRef={threadRef} />,
      { router: false },
    );
    const picture = screen.getByTestId("tile-picture").nth(1);
    const open = screen.getByRole("button", { name: "Expand Session and week" });
    const symbol = open.getByTestId("expand-symbol");
    await expect.element(symbol).not.toBeVisible();
    // A pointer over the middle of the picture, with nothing on the page focused yet.
    const box = picture.element().getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect();
    const at = {
      x: box.left + box.width / 2 + (frame?.left ?? 0),
      y: box.top + box.height / 2 + (frame?.top ?? 0),
    };
    await cdp().send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    await expect.element(symbol).toBeVisible();
    expect(document.activeElement).toBe(document.body);
    const under = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)!;
    expect(getComputedStyle(under).cursor).toBe("zoom-in");

    const press = { button: "left", clickCount: 1, ...at } as const;
    await cdp().send("Input.dispatchMouseEvent", { type: "mousePressed", ...press });
    await cdp().send("Input.dispatchMouseEvent", { type: "mouseReleased", ...press });
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("heading", { name: /Session and week/ })).toBeVisible();
    await vi.waitFor(() => expect(dialog.element().contains(document.activeElement)).toBe(true));
    expect(document.activeElement?.tagName).not.toBe("IFRAME");
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(open).toHaveFocus();
    expect(chosen()).toEqual([]);

    // The keyboard goes from opening an option to choosing it, two controls side by side.
    await userEvent.keyboard("{Tab}");
    const choice = screen.getByRole(multiSelect ? "checkbox" : "radio", {
      name: "Session and week",
    });
    await expect.element(choice).toHaveFocus();
    await userEvent.keyboard(" ");
    await vi.waitFor(() => expect(chosen().at(-1)).toEqual(["pair"]));
    expect(screen.container.querySelector("button button")).toBeNull();
  },
);

it("gives the focus back to the picture when a click left it elsewhere, as in Safari", async () => {
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  const note = screen.getByRole("textbox", { name: "Note for Q92" });
  await userEvent.click(note);
  const open = screen.getByRole("button", { name: "Expand Rows" });
  // A scripted click runs the handler without moving the focus.
  (open.element() as HTMLElement).click();
  const dialog = page.getByRole("dialog");
  await vi.waitFor(() => expect(dialog.element().contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(open).toHaveFocus();
});

it("says outside the large picture that it is loading or could not load", async () => {
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: "Expand Rows" }));
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  await expect.element(status).toHaveTextContent("Loading the picture");
  dialog.element().querySelector<HTMLButtonElement>("[inert] button")!.click();
  await expect.element(status).toHaveTextContent("The picture could not be loaded");
});

/** Turns on every rule for "some pointer is coarse", which Chromium can only emulate with no mouse. */
function addTouchScreenBesideMouse() {
  const changed: CSSMediaRule[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule && rule.media.mediaText === "(any-pointer: coarse)") {
        rule.media.mediaText = "all";
        changed.push(rule);
      }
      if ("cssRules" in rule) visit(rule.cssRules as CSSRuleList);
    }
  };
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  return {
    [Symbol.dispose]: () => {
      for (const rule of changed) rule.media.mediaText = "(any-pointer: coarse)";
    },
  };
}

it("always shows the open symbol on a laptop with both a mouse and a touch screen", async () => {
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  const symbol = screen.getByTestId("expand-symbol").first();
  await expect.element(symbol).not.toBeVisible();
  using _touch = addTouchScreenBesideMouse();
  expect(matchMedia("(pointer: fine) and (hover: hover)").matches).toBe(true);
  await expect.element(symbol).toBeVisible();
});

it("shows a mock at true size when it fits its tile, and shrinks only one that would be clipped", async () => {
  await page.viewport(1280, 900);
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  const pictures = screen.getByTestId("tile-picture");
  const frames = screen.getByTestId("mock-frame");
  await vi.waitFor(() => {
    const boxes = pictures.elements().map((picture) => picture.getBoundingClientRect());
    expect(boxes).toHaveLength(3);
    // The wide mock shows its right edge, shrunk to the tile, and says so.
    expect(boxes[0]!.width).toBeLessThan(350);
    const wide = screen.getByTestId("wide-content").element().getBoundingClientRect();
    expect(wide.right).toBeLessThanOrEqual(boxes[0]!.right + 0.5);
    expect(wide.width).toBeCloseTo(boxes[0]!.width, 0);
    // A mock that fits is drawn 1:1: as wide and as tall as it lays out.
    const pair = frames.elements()[1]!;
    expect(pair.getBoundingClientRect().width).toBeCloseTo(boxes[1]!.width, 0);
    expect(pair.getBoundingClientRect().height).toBe(96);
    // Every picture is as tall as the tallest mock shown, here the 200 px one, with no band under it.
    for (const box of boxes) expect(box.height).toBeCloseTo(201, 0);
    expect(frames.elements()[2]!.getBoundingClientRect().bottom).toBeLessThan(boxes[2]!.bottom);
  });
  const percent = Math.round((pictures.elements()[0]!.getBoundingClientRect().width / 350) * 100);
  await expect.element(pictures.nth(0).getByText(`Shown at ${percent}%`)).toBeInTheDocument();
  await expect.element(pictures.nth(1).getByText(/Shown at/)).not.toBeInTheDocument();
  await expect.element(pictures.nth(2).getByText(/Shown at/)).not.toBeInTheDocument();
});

it("keeps a mock at true size when its edges snap to opposite sides of a pixel", async () => {
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  const pictures = screen.getByTestId("tile-picture").elements();
  for (const picture of pictures) {
    if (picture instanceof HTMLElement) picture.style.width = "349.33px";
  }
  await vi.waitFor(() => {
    const tile = pictures[0]!;
    expect(tile.getBoundingClientRect().width).toBeCloseTo(349.33, 1);
    const wide = screen.getByTestId("wide-content").element();
    expect(wide.getBoundingClientRect().width).toBe(350);
  });
});

it("scales tall mocks to the cap and fades previews that would become too small", async () => {
  const question: ThreadQuestion = {
    ...visual,
    visual: {
      options: [
        { optionId: "tightest", mockAttachmentId: "thread-1-medium-html" },
        { optionId: "pair", mockAttachmentId: "thread-1-long-html" },
        { optionId: "rows", mockAttachmentId: "thread-1-legacy-html" },
      ],
    },
  };
  await using screen = await render(
    <ThreadQuestionCard question={question} threadRef={threadRef} />,
  );
  const pictures = screen.getByTestId("tile-picture");
  const frames = screen.getByTestId("mock-frame");
  await vi.waitFor(() => {
    for (const picture of pictures.elements()) expect(picture.clientHeight).toBe(320);
    expect(frames.elements()[0]!.getBoundingClientRect().height).toBeCloseTo(320);
    const long = frames.elements()[1]!;
    expect(long.getBoundingClientRect().height).toBeCloseTo(360);
    expect(getComputedStyle(long.parentElement!.parentElement!).maskImage).toContain(
      "linear-gradient",
    );
    expect(frames.elements()[2]!.parentElement!.parentElement!.clientHeight).toBe(143);
  });
});

it("centres a mock in the Expand dialog when it shrinks to fit the screen's height, and says its scale", async () => {
  await page.viewport(1280, 900);
  const tall: ThreadQuestion = {
    ...visual,
    visual: { options: [{ optionId: "rows", mockAttachmentId: "thread-1-tall-html" }] },
  };
  await using screen = await render(<ThreadQuestionCard question={tall} threadRef={threadRef} />, {
    router: false,
  });
  await userEvent.click(screen.getByRole("button", { name: "Expand Rows" }));
  const dialog = page.getByRole("dialog");
  await vi.waitFor(() => {
    const box = dialog.getByTestId("expanded-mock").element().getBoundingClientRect();
    const mock = dialog.getByTestId("mock-frame").element().getBoundingClientRect();
    expect(mock.width).toBeLessThan(box.width - 100);
    expect(mock.left - box.left).toBeCloseTo(box.right - mock.right, 0);
    const percent = Math.round((mock.width / 360) * 100);
    expect(dialog.getByText(`Shown at ${percent}%`).query()).not.toBeNull();
  });
});

const icons: ThreadQuestion = {
  ...visual,
  id: "Q93",
  prompt: "Which icons should thread symbols offer?",
  options: Array.from({ length: 30 }, (_, index) => ({
    id: `icon${index}`,
    label: `Icon ${index}`,
    description: "",
  })),
  recommendedOptionIds: [],
  multiSelect: true,
  visual: {
    grid: true,
    template: '<svg viewBox="0 0 24 24">{{mock}}</svg>',
    options: Array.from({ length: 30 }, (_, index) => ({
      optionId: `icon${index}`,
      drawing: `<circle cx="12" cy="12" r="${(index % 10) + 1}"/>`,
    })),
  },
};

it("pages a grid question's small tiles at a fixed height, keeping picks across pages", async () => {
  writes.sent.length = 0;
  await page.viewport(800, 900);
  // A pick saved earlier, on the first page, stays part of the answer on the last.
  const drafted: ThreadQuestion = {
    ...icons,
    answer: { chosenOptionIds: ["icon0"], notes: "", submittedAt: null },
  };
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={drafted} threadRef={threadRef} />,
    {
      router: false,
    },
  );
  const grid = screen.getByRole("group", { name: icons.prompt });
  await expect.element(screen.getByText(/^Page 1 of \d+$/)).toBeVisible();
  await expect.element(grid.getByRole("checkbox", { name: "Icon 0" })).toBeChecked();
  const perPage = grid.getByRole("checkbox").elements().length;
  expect(perPage).toBeLessThan(30);
  expect(perPage % 3).toBe(0);
  const height = grid.element().getBoundingClientRect().height;

  const pages = Math.ceil(30 / perPage);
  for (let flip = 1; flip < pages; flip += 1)
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
  await expect.element(screen.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  await expect.element(screen.getByText("1 picked")).toBeVisible();
  expect(grid.element().getBoundingClientRect().height).toBe(height);
  await userEvent.click(grid.getByRole("checkbox", { name: "Icon 29" }));
  await vi.waitFor(() =>
    expect(writes.sent.at(-1)).toMatchObject({
      answers: { Q93: { chosenOptionIds: ["icon0", "icon29"] } },
    }),
  );

  const previousPage = screen.getByRole("button", { name: "Previous page" });
  (previousPage.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText(`Page ${pages - 1} of ${pages}`)).toBeVisible();
  const firstOnPage = grid.getByRole("checkbox").first();
  (firstOnPage.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await vi.waitFor(() => expect(writes.sent.length).toBeGreaterThanOrEqual(2));
});

it("keeps untrusted grid SVG drawings inert and clipped to their tile", async () => {
  await page.viewport(800, 900);
  const key = "__weaveUntrustedGridSvgRan";
  const hostile: ThreadQuestion = {
    ...icons,
    id: "Q94",
    options: [
      { id: "hostile", label: "Hostile", description: "" },
      { id: "plain", label: "Plain", description: "" },
    ],
    visual: {
      grid: true,
      options: [
        {
          optionId: "hostile",
          drawing: `<svg width="99999" height="99999" onload="window.${key}=1"><script>window.${key}=2</script><foreignObject width="9999" height="9999"><div xmlns="http://www.w3.org/1999/xhtml">Big</div></foreignObject><image href="https://example.invalid/x.png" width="24" height="24"/></svg>`,
        },
        {
          optionId: "plain",
          drawing: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
        },
      ],
    },
  };
  await using screen = await render(
    <ThreadQuestionCard question={hostile} threadRef={threadRef} />,
    { router: false },
  );
  const tile = screen.getByRole("checkbox", { name: "Hostile" }).element();
  const img = tile.querySelector("img");
  expect(img).not.toBeNull();
  expect(img!.getBoundingClientRect().width).toBeLessThanOrEqual(40);
  expect(img!.getBoundingClientRect().height).toBeLessThanOrEqual(40);
  expect(tile.getBoundingClientRect().height).toBeLessThanOrEqual(90);
  expect(Reflect.get(window, key)).toBeUndefined();
});

it("keeps transparent dark drawings readable in dark mode and leaves colorful drawings alone", async () => {
  const question: ThreadQuestion = {
    ...icons,
    options: [
      { id: "ink", label: "Black ring", description: "" },
      { id: "color", label: "Two colors", description: "" },
    ],
    visual: {
      grid: true,
      template: '<svg viewBox="0 0 24 24">{{mock}}</svg>',
      options: [
        {
          optionId: "ink",
          drawing: '<circle cx="12" cy="12" r="8" fill="none" stroke="black" stroke-width="2"/>',
        },
        {
          optionId: "color",
          drawing: '<circle cx="12" cy="12" r="8" fill="#e11d48" stroke="#2563eb"/>',
        },
      ],
    },
  };
  using appearance = new DisposableStack();
  const previous = getThemeSnapshot().appearanceMode;
  appearance.defer(() => setAppearanceMode(previous));
  await act(() => setAppearanceMode("light"));
  await using screen = await render(
    <ThreadQuestionCard question={question} threadRef={threadRef} />,
    {
      router: false,
    },
  );
  const background = (name: string) =>
    getComputedStyle(screen.getByRole("checkbox", { name }).element().querySelector("img")!)
      .backgroundColor;
  expect(background("Black ring")).toBe("rgba(0, 0, 0, 0)");
  expect(background("Two colors")).toBe("rgba(0, 0, 0, 0)");

  await act(() => setAppearanceMode("dark"));
  expect(background("Black ring")).toBe("rgb(243, 244, 246)");
  expect(background("Two colors")).toBe("rgba(0, 0, 0, 0)");
});

it.each([
  ["light", "dark", "rgb(243, 244, 246)", "rgba(0, 0, 0, 0)"],
  ["dark", "light", "rgba(0, 0, 0, 0)", "rgb(243, 244, 246)"],
] as const)(
  "uses the %s window and the %s tile for their own content",
  async (windowScheme, tileScheme, tileBacking, windowBacking) => {
    using appearance = new DisposableStack();
    const previous = getThemeSnapshot().appearanceMode;
    appearance.defer(() => setAppearanceMode(previous));
    await act(() => setAppearanceMode(windowScheme));
    await getSyntaxHighlighterPromise("ts");

    const question: ThreadQuestion = {
      ...icons,
      options: [{ id: "ink", label: "Black ring", description: "" }],
      visual: {
        grid: true,
        options: [
          {
            optionId: "ink",
            drawing: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="black"/></svg>',
          },
        ],
      },
    };
    const code = '~~~ts\nconst tile = "syntax";\n~~~';
    const content = (scheme: ThemeAppearance | null, open = false) => (
      <TileAppearanceContext
        value={scheme ? { scheme, colors: getStandardThemeColors(scheme) } : null}
      >
        <div style={{ colorScheme: scheme ?? undefined }}>
          <ChatMarkdown text={code} cwd={undefined} />
          <ThreadQuestionCard question={question} threadRef={threadRef} />
          <Dialog open={open}>
            <DialogPopup>
              <DialogTitle>Code preview</DialogTitle>
              <ChatMarkdown text={code} cwd={undefined} />
            </DialogPopup>
          </Dialog>
        </div>
      </TileAppearanceContext>
    );
    await using screen = await render(content(null));
    const syntaxColor = (root: ParentNode) => {
      const token = root.querySelector(".chat-markdown-shiki .line span");
      return token ? getComputedStyle(token).color : undefined;
    };
    const background = () =>
      getComputedStyle(
        screen.getByRole("checkbox", { name: "Black ring" }).element().querySelector("img")!,
      ).backgroundColor;
    await vi.waitFor(() => expect(syntaxColor(screen.container)).toBeDefined());
    const windowColor = syntaxColor(screen.container);
    expect(background()).toBe(windowBacking);

    await screen.rerender(content(tileScheme));
    await vi.waitFor(() => expect(syntaxColor(screen.container)).not.toBe(windowColor));
    expect(syntaxColor(screen.container)).toBeDefined();
    expect(background()).toBe(tileBacking);

    await screen.rerender(content(tileScheme, true));
    const dialog = page.getByRole("dialog", { name: "Code preview" });
    await expect.element(dialog).toBeVisible();
    await vi.waitFor(() => expect(syntaxColor(dialog.element())).toBe(windowColor));

    await screen.rerender(content(null));
    await vi.waitFor(() => expect(syntaxColor(screen.container)).toBe(windowColor));
    expect(background()).toBe(windowBacking);
  },
);
