import {
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
  type LibraryEntry,
  type LibraryPin,
  LibraryPinError,
  type LibraryPinsListInput,
  type LibraryPinsUpdateInput,
  type LibrarySearchInput,
  NonNegativeInt,
  WS_METHODS,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { keptPins } from "../../state/libraryPins";
import {
  answerRpc,
  type FakeDriver,
  goOffline,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act } from "../../../test/render";
import { emptyWorkspace, mountApp } from "../ToolSidebar.testkit";
import {
  librarySearchOf,
  openLibrarySearch,
  resetLibrarySearchForTests,
} from "./librarySearchStore";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// A thread of its own for each test, as an answer is kept for a while by its thread.
let mounted = 0;
let thread = threadWithHistory("pins", 1);
const address = (name: string) => `https://example.com/${name.replaceAll(" ", "-")}`;
const link = (name: string): LibraryEntry => ({
  key: `url:${address(name)}`,
  kind: "link",
  title: name,
  at: "2026-11-02T10:00:00.000Z",
  threadId: thread.id,
  threadTitle: thread.title,
  target: address(name),
});
const pinned = (name: string, more: Partial<LibraryPin> = {}): LibraryPin => ({
  ...link(name),
  pinId: name,
  pinnedIn: null,
  pinnedAt: "2026-11-02T10:00:00.000Z",
  ...more,
});

/** The Library on this thread, over a server that keeps `pins` as the real one does. */
async function mountPins(
  entries: ReadonlyArray<LibraryEntry>,
  /** A function builds them once the thread is there, for pins its files are looked up by. */
  start: ReadonlyArray<LibraryPin> | (() => ReadonlyArray<LibraryPin>) = [],
  scopes?: ReadonlyArray<AuthEnvironmentScope>,
  /** What the server finds after `entries`. */
  secondPage: ReadonlyArray<LibraryEntry> = [],
) {
  await using fixtures = new AsyncDisposableStack();
  const clean = () => {
    resetLibrarySearchForTests();
    keptPins.setState({ lists: {} });
  };
  clean();
  fixtures.defer(clean);
  thread = threadWithHistory(`pins-${(mounted += 1)}`, 1);
  let pins = [...(typeof start === "function" ? start() : start)];
  fixtures.use(
    answerRpc(WS_METHODS.librarySearch, (input: LibrarySearchInput) =>
      Effect.succeed({
        entries: (input.cursor === undefined ? entries : secondPage).filter(
          ({ title, threadTitle }) => `${title} ${threadTitle}`.includes(input.query ?? ""),
        ),
        ...(input.cursor === undefined && secondPage.length > 0
          ? { nextCursor: "second", reached: entries.at(-1)!.at }
          : { nextCursor: null, reached: null }),
        looking: false,
      }),
    ),
  );
  fixtures.use(
    answerRpc(WS_METHODS.libraryPinsList, ({ threadId }: LibraryPinsListInput) =>
      Effect.sync(() => pins.filter(({ pinnedIn }) => pinnedIn === null || pinnedIn === threadId)),
    ),
  );
  fixtures.use(
    answerRpc(WS_METHODS.libraryPinsUpdate, (input: LibraryPinsUpdateInput) =>
      Effect.sync(() => {
        if (input._tag === "unpin") pins = pins.filter(({ pinId }) => pinId !== input.pinId);
        else
          pins = [
            { ...pinned(input.thing.title), pinnedIn: input.pinnedIn },
            ...pins.filter(({ key }) => key !== input.thing.key),
          ];
      }),
    ),
  );
  const { stack, screen } = await mountApp([thread], 1280, undefined, undefined, scopes);
  fixtures.use(stack);
  // The opened thread's message box takes the keyboard once, which `press` must not mistake for a return.
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  await act(() => {
    openLibrarySearch();
    librarySearchOf(null).store.setState({ scope: "thread" });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return {
    panel,
    top: panel.getByRole("region", { name: "Pinned", exact: true }),
    results: panel.getByRole("list", { name: "Results" }),
    pins: () => pins.map(({ title, pinnedIn }) => `${title} ${pinnedIn ?? "everywhere"}`),
    fixtures: fixtures.move(),
  };
}

const press = async (name: string) => {
  const button = page.getByRole("button", { name, exact: true });
  // BW-4932: soon after the window gets the keyboard, the message box takes it, even from a button.
  // A new return replaces the one still waiting, and is over once the message box has the keyboard.
  await act(() => {
    (document.activeElement as HTMLElement).blur();
    window.dispatchEvent(new Event("focus"));
  });
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  await act(() => (button.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
};

it("pins a thing in this thread, moves it everywhere, and unpins it with a way back", async () => {
  const { panel, top, results, pins, fixtures } = await mountPins([link("hours"), link("prices")]);
  await using _app = fixtures;
  await expect.element(results.getByRole("link", { name: "hours" })).toBeVisible();
  await expect.element(top).not.toBeInTheDocument();
  await press("Pin: hours");
  await page.getByRole("menuitemradio", { name: "In this thread" }).click();
  await expect.element(top.getByRole("link", { name: "hours" })).toBeVisible();
  // At the top, and not a second time below.
  await expect.element(results.getByRole("link", { name: "hours" })).not.toBeInTheDocument();
  await expect.element(results.getByRole("link", { name: "prices" })).toBeVisible();
  expect(pins()).toEqual([`hours ${thread.id}`]);

  await press("Pinned in this thread: hours");
  await expect
    .element(page.getByRole("menuitemradio", { name: "In this thread" }))
    .toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Everywhere" }).click();
  await expect.element(top.getByRole("img", { name: "Pinned everywhere" })).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "All threads", exact: true }));
  await expect.element(top.getByRole("link", { name: "hours" })).toBeVisible();
  // Only what is pinned everywhere shows here, so nothing needs to say so.
  await expect.element(top.getByRole("img", { name: "Pinned everywhere" })).not.toBeInTheDocument();

  await press("Pinned everywhere: hours");
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await expect.element(top).not.toBeInTheDocument();
  await expect.element(results.getByRole("link", { name: "hours" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.element(top.getByRole("link", { name: "hours" })).toBeVisible();
  expect(pins()).toEqual(["hours everywhere"]);
});

it("shows four pins at first, filters them with the search, and counts a document's questions", async () => {
  const { panel, top, fixtures } = await mountPins(
    [link("hours")],
    [
      ...["one", "two", "three", "four", "five"].map((name) => pinned(name)),
      pinned("the plan", { kind: "artifact", unansweredQuestions: NonNegativeInt.make(2) }),
    ],
  );
  await using _app = fixtures;
  await expect.element(top.getByRole("listitem").nth(3)).toBeVisible();
  expect(top.getByRole("listitem").elements()).toHaveLength(4);
  await userEvent.click(top.getByRole("button", { name: "Show all 6" }));
  await expect.element(top.getByText("2 questions to answer")).toBeInTheDocument();
  await panel.getByRole("searchbox", { name: "Search the Library" }).fill("plan");
  await expect.element(top.getByRole("button", { name: "the plan", exact: true })).toBeVisible();
  await vi.waitFor(() => expect(top.getByRole("listitem").elements()).toHaveLength(1));
});

it("keeps a pin that cannot be opened, says why, and lets it go", async () => {
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
    Effect.succeed({ entries: [null] }),
  );
  const { top, fixtures } = await mountPins(
    [link("hours")],
    [
      pinned("docs/old.md", { kind: "file", target: "docs/old.md" }),
      pinned("the plan", { kind: "artifact", gone: "thing" }),
      pinned("a picture", { kind: "picture", gone: "thread" }),
    ],
  );
  await using _app = fixtures;
  for (const reason of ["File is gone", "Document is gone", "Thread deleted"])
    await expect.element(top.getByText(reason, { exact: true })).toBeVisible();
  // Nothing to press but its pin.
  await expect.element(top.getByRole("link")).not.toBeInTheDocument();
  await press("Pinned everywhere: docs/old.md");
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await expect.element(top.getByText("File is gone")).not.toBeInTheDocument();
});

it("asks again for a pinned file once its computer is back", async () => {
  let isThere = false;
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
    Effect.sync(() => ({ entries: [isThere ? { kind: "file" as const } : null] })),
  );
  const { top, fixtures } = await mountPins([link("hours")], () => [
    pinned("docs/plan.md", { kind: "file", target: "docs/plan.md" }),
  ]);
  await using _app = fixtures;
  await expect.element(top.getByText("File is gone", { exact: true })).toBeVisible();
  const offline = await goOffline();
  await expect.element(top.getByText("Offline", { exact: true })).toBeVisible();
  isThere = true;
  offline[Symbol.dispose]();
  await expect.element(top.getByRole("link", { name: "docs/plan.md" })).toBeVisible();
});

it("does not call a pinned file gone when its computer could not look", async () => {
  const asked = vi.fn(() => Effect.die("The disk is busy."));
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, asked);
  const { top, fixtures } = await mountPins([link("hours")], () => [
    pinned("docs/plan.md", { kind: "file", target: "docs/plan.md" }),
  ]);
  await using _app = fixtures;
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  await expect.element(top.getByRole("link", { name: "docs/plan.md" })).toBeVisible();
  await expect.element(top.getByText("File is gone")).not.toBeInTheDocument();
});

it("keeps showing the pins and rows of a computer that goes offline, with its name", async () => {
  const { panel, top, results, fixtures } = await mountPins([link("hours")], [pinned("prices")]);
  await using _app = fixtures;
  await expect.element(top.getByRole("link", { name: "prices" })).toBeVisible();
  using _offline = await goOffline();
  // Its name, which may be long, is said once above and not in each row, where it would hide the title.
  await expect.element(top.getByText("Offline", { exact: true })).toBeVisible();
  await expect.element(top.getByText("prices")).toBeVisible();
  await expect.element(top.getByRole("link", { name: "prices" })).not.toBeInTheDocument();
  await expect.element(panel.getByText(/^Not searched: .+ is offline\.$/)).toBeVisible();
  await expect.element(results.getByText("hours")).toBeVisible();
});

it("shows pins to a connection that may only read, without a way to change them", async () => {
  const { top, results, fixtures } = await mountPins(
    [link("hours")],
    [pinned("prices")],
    [AuthOrchestrationReadScope],
  );
  await using _app = fixtures;
  await expect.element(top.getByRole("link", { name: "prices" })).toBeVisible();
  await expect.element(results.getByRole("link", { name: "hours" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Pin(ned|:)/ })).not.toBeInTheDocument();
});

it("shows a fifth pin rather than a line that says there is one more", async () => {
  const names = ["one", "two", "three", "four", "five"];
  const { top, fixtures } = await mountPins(
    [],
    names.map((name) => pinned(name)),
  );
  await using _app = fixtures;
  await expect.element(top.getByRole("link", { name: "five" })).toBeVisible();
  await expect.element(top.getByRole("button", { name: /^Show all/ })).not.toBeInTheDocument();
});

it("lists a pinned thing below when its pin does not match the search", async () => {
  // The search finds it by its thread's name, which the pin was not given.
  const { panel, top, results, fixtures } = await mountPins(
    [{ ...link("hours"), threadTitle: "Where shops are planned" }],
    [pinned("hours", { threadTitle: "" })],
  );
  await using _app = fixtures;
  await expect.element(top.getByRole("link", { name: "hours" })).toBeVisible();
  await expect.element(results.getByRole("link", { name: "hours" })).not.toBeInTheDocument();
  await panel.getByRole("searchbox", { name: "Search the Library" }).fill("planned");
  await expect.element(top).not.toBeInTheDocument();
  await expect.element(results.getByRole("link", { name: "hours" })).toBeVisible();
  // It still says that it is pinned.
  await expect
    .element(page.getByRole("button", { name: "Pinned everywhere: hours" }))
    .toBeInTheDocument();
});

it("goes on to the next page though everything on the first is pinned", async () => {
  const older = { ...link("prices"), at: "2026-11-01T10:00:00.000Z" };
  // A full page, after which the list waits to be asked.
  const names = Array.from({ length: 50 }, (_, n) => `hours ${n}`);
  const { top, results, fixtures } = await mountPins(
    names.map(link),
    names.map((name) => pinned(name)),
    undefined,
    [older],
  );
  await using _app = fixtures;
  await expect.element(top.getByRole("button", { name: "Show all 50" })).toBeVisible();
  await expect.element(results.getByRole("link", { name: "prices" })).toBeVisible();
});

it("returns the focus to the pinned document it was opened from", async () => {
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, () => Effect.succeed(emptyWorkspace));
  const plan = pinned("the plan", { kind: "artifact", artifactId: "plan", target: undefined });
  const { panel, top, fixtures } = await mountPins([link("hours")], [plan]);
  await using _app = fixtures;
  const row = top.getByRole("button", { name: "the plan", exact: true });
  await act(() => (row.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  const back = panel.getByRole("button", { name: "Back to results" });
  await expect.element(back).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(row).toHaveFocus();
});

it("says why a thing could not be pinned", async () => {
  const { results, fixtures } = await mountPins([link("hours")]);
  await using _app = fixtures;
  using _full = answerRpc(WS_METHODS.libraryPinsUpdate, () =>
    Effect.fail(new LibraryPinError({ reason: "too-many" })),
  );
  await expect.element(results.getByRole("link", { name: "hours" })).toBeVisible();
  await press("Pin: hours");
  await page.getByRole("menuitemradio", { name: "Everywhere" }).click();
  await expect.element(page.getByText(/200 things/)).toBeVisible();
});
