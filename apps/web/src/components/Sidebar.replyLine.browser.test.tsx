import { createMemoryHistory } from "@tanstack/react-router";
import { AuthStandardClientScopes, RuntimeRequestId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS, type SidebarList } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import { DEFAULT_SIDEBAR_LIST } from "~/components/sidebar/sidebarFields";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  emitThreadShell,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const at = (time: string) => DateTime.makeUnsafe(`2026-01-01T${time}:00.000Z`);

/** A thread whose reply came after the user's last visit. */
const finished = (name: string, line: string, shell: FakeThread["shell"] = {}): FakeThread => ({
  ...threadWithHistory(name, 1),
  shell: {
    lastVisitedAt: at("10:00"),
    latestRunCompletedAt: at("11:00"),
    unreadReplyLine: line,
    ...shell,
  },
});
const opened = (thread: FakeThread): FakeThread => {
  const { unreadReplyLine: _, ...shell } = thread.shell ?? {};
  return { ...thread, shell: { ...shell, lastVisitedAt: at("12:00") } };
};

/** Turns on the lines that say what a thread needs or replied. */
const WITH_LINES = {
  ...DEFAULT_SIDEBAR_LIST,
  changes: { compact: { need: true, reply: true }, detailed: {} },
} as const;
const WITH_LABELS = {
  ...DEFAULT_SIDEBAR_LIST,
  density: "detailed",
  changes: { compact: { labels: true }, detailed: { labels: true } },
} as const;

async function mountList(
  stack: AsyncDisposableStack,
  threads: ReadonlyArray<FakeThread>,
  sidebarList: SidebarList = WITH_LINES,
) {
  await page.viewport(1440, 900);
  const chat = threadWithHistory("chat", 1);
  stack.use(
    installFakeEnvironment([chat, ...threads], {
      acceptCommands: true,
      scopes: [...AuthStandardClientScopes],
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarList,
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${chat.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
}

const row = (name: string) =>
  page.getByTestId("sidebar-row-quiet").filter({ hasText: `Thread ${name}` });
const top = (name: string) => row(name).element().getBoundingClientRect().top;

it("shows a new reply's line, but none where the thread needs the user, failed or is settled", async () => {
  await using stack = new AsyncDisposableStack();
  await mountList(stack, [
    finished("done", "All 14 prices are right."),
    finished("asking", "I wait for you.", {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("asking-request"),
        kind: "user_input",
        createdAt: at("11:00"),
      },
    }),
    finished("failed", "Half a sen", { status: "failed" }),
    opened(finished("read", "Seen before.")),
    finished("answered", "Seen elsewhere.", { lastVisitedAt: at("12:00") }),
  ]);
  await expect.element(row("done").getByText("All 14 prices are right.")).toBeVisible();
  await expect.element(row("done")).toHaveAccessibleDescription("All 14 prices are right.");
  await expect.element(row("asking")).toBeVisible();
  for (const line of ["I wait for you.", "Half a sen", "Seen before.", "Seen elsewhere."])
    expect(page.getByText(line).query()).toBeNull();

  await act(() =>
    emitThreadShell(
      finished("done", "All 14 prices are right.", {
        settledOverride: "settled",
        settledAt: at("12:00"),
      }),
    ),
  );
  await expect.element(page.getByText("All 14 prices are right.")).not.toBeInTheDocument();
});

it("moves no row while the pointer is on the list, and drops the line once it leaves", async () => {
  await using stack = new AsyncDisposableStack();
  const first = finished("first", "The first reply.");
  const quiet = opened(finished("quiet", ""));
  await mountList(stack, [first, quiet, opened(finished("last", ""))]);
  const line = row("first").getByText("The first reply.");
  await expect.element(line).toBeVisible();

  const names = ["first", "quiet", "last"];
  const places = () => names.map((name) => [name, top(name)]);
  await userEvent.hover(line);
  const before = places();
  await act(() => emitThreadShell(opened(first)));
  await act(() => emitThreadShell(finished("quiet", "A reply that came meanwhile.")));
  await expect.element(row("quiet").getByRole("img", { name: "New reply" })).toBeVisible();
  expect(places()).toEqual(before);
  await expect.element(line).toBeVisible();
  expect(page.getByText("A reply that came meanwhile.").query()).toBeNull();

  await userEvent.hover(page.getByTestId("composer-editor"));
  await expect.element(line).not.toBeInTheDocument();
  await expect.element(row("quiet").getByText("A reply that came meanwhile.")).toBeVisible();
});

it("moves no row while the list scrolls", async () => {
  await using stack = new AsyncDisposableStack();
  const first = finished("first", "The first reply.");
  await mountList(stack, [first, opened(finished("last", ""))]);
  const line = row("first").getByText("The first reply.");
  await expect.element(line).toBeVisible();
  const before = top("last");
  const viewport = row("first").element().closest('[data-slot="scroll-area-viewport"]')!;
  viewport.dispatchEvent(new Event("scroll"));
  await act(() => emitThreadShell(opened(first)));
  await expect
    .element(row("first").getByRole("img", { name: "New reply" }))
    .not.toBeInTheDocument();
  expect(top("last")).toBe(before);
  await expect.element(line).not.toBeInTheDocument();
  expect(top("last")).toBeLessThan(before);
});

it("adds a row's label line only once the pointer leaves the list", async () => {
  await using stack = new AsyncDisposableStack();
  const quiet = (name: string, tags: string[] = []) => opened(finished(name, "", { tags }));
  await mountList(stack, [quiet("first"), quiet("last")], WITH_LABELS);
  await expect.element(row("last")).toBeVisible();
  const lower = top("first") < top("last") ? "last" : "first";
  const upper = lower === "last" ? "first" : "last";
  await userEvent.hover(row(upper));
  const before = top(lower);
  await act(() => emitThreadShell(quiet(upper, ["boop"])));
  await expect.element(row(upper)).toHaveAccessibleName(/Labels: boop$/);
  expect(top(lower)).toBe(before);

  await userEvent.hover(page.getByTestId("composer-editor"));
  await expect.element(row(upper).getByText("boop")).toBeVisible();
  expect(top(lower)).toBeGreaterThan(before);
});

it("keeps a row's labels on one line and counts those that do not fit", async () => {
  await using stack = new AsyncDisposableStack();
  const tags = ["sidebar", "bug", "needs design", "web", "phone", "customer", "release-4"];
  await mountList(stack, [opened(finished("many", "", { tags }))], WITH_LABELS);
  const rest = row("many").getByRole("img", { name: /^Also labeled/ });
  await expect.element(rest).toBeVisible();
  const read = () => {
    const chips = [...row("many").element().querySelectorAll("[data-label-chip]")];
    const shown = chips.filter((chip) => getComputedStyle(chip).visibility === "visible");
    const count = rest.element().getBoundingClientRect();
    return {
      total: shown.length + Number(rest.element().textContent),
      oneLine: new Set(shown.map((chip) => chip.getBoundingClientRect().top)).size === 1,
      fits: count.right <= rest.element().parentElement!.getBoundingClientRect().right,
      shown: shown.length,
    };
  };
  const wide = read();
  expect(wide).toMatchObject({ total: tags.length, oneLine: true, fits: true });
  const wrapper = document.querySelector<HTMLElement>("[style*='--sidebar-width']")!;
  wrapper.style.setProperty("--sidebar-width", "170px");
  await vi.waitFor(() => expect(read().shown).toBeLessThan(wide.shown));
  expect(read()).toMatchObject({ total: tags.length, oneLine: true, fits: true });
});

it("says on its signs, not on a line, what a thread asks and replied", async () => {
  await using stack = new AsyncDisposableStack();
  const question = (key: string, title: string) =>
    ({ kind: "question", ref: key, key, title, state: "open" }) as const;
  const asked = finished("asked", "All five texts are done.", {
    waiting: [question("Q1", "Which price?"), question("Q2", "Who signs?")],
    waitingCounts: { question: 2, task: 0 },
  });
  await mountList(stack, [asked, opened(finished("quiet", ""))], DEFAULT_SIDEBAR_LIST);
  const sign = row("asked").getByRole("img", { name: "Needs you: 2 questions for you" });
  const dot = row("asked").getByRole("img", { name: "New reply" });
  await expect.element(sign).toBeVisible();
  await expect.element(row("asked")).toHaveAccessibleDescription("Which price?");
  const box = (locator: typeof sign) => locator.element().getBoundingClientRect();
  expect(box(sign).right).toBeLessThan(box(dot).left);
  expect(box(row("asked")).height).toBe(box(row("quiet")).height);

  await userEvent.hover(sign);
  await expect.element(page.getByText("Who signs?")).toBeVisible();
  // The row's own card stays away while a sign has the pointer.
  expect(document.querySelectorAll('[data-slot="tooltip-popup"]')).toHaveLength(1);
  await userEvent.hover(dot);
  await expect.element(page.getByText("New reply: All five texts are done.")).toBeVisible();
});
