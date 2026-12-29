import { createMemoryHistory } from "@tanstack/react-router";
import { AuthStandardClientScopes, RuntimeRequestId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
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

async function mountList(stack: AsyncDisposableStack, threads: ReadonlyArray<FakeThread>) {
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
