import {
  acceptWsl,
  desktop,
  HOST,
  NOTES_KEY,
  ownMachine,
  WSL,
  wslMachine,
} from "../../test/earlyStartDesktop";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { startBeforeSignIn } from "../../test/earlyStart";
import {
  fakeDriver,
  installFakeEnvironment,
  type FakeDriver,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { fakeTimers } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("says what it waits for and goes to the other computers without a saved list", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([threadWithHistory("fresh", 1)]));
  desktop.machines = [ownMachine, wslMachine];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST, WSL]));
  // The server of this computer never starts, so the desktop app never has a token for it.
  desktop.token = () => new Promise(() => {});
  // WSL has an address of its own here, so a request to the page's own one is to this computer.
  const { connect: connectTo } = fakeDriver;
  let wslAnswers = () => {};
  const wslIsUp = new Promise<void>((resolve) => (wslAnswers = resolve));
  stack.use(
    vi.spyOn(fakeDriver, "connect").mockImplementation((entry) =>
      Effect.map(
        Effect.andThen(
          Effect.promise(() => wslIsUp),
          connectTo(entry),
        ),
        (lease) => ({
          ...lease,
          prepared: { ...lease.prepared, httpBaseUrl: "http://wsl.test" },
        }),
      ),
    ),
  );
  const started = vi.fn();
  const starting = startBeforeSignIn(stack, acceptWsl(WSL));
  void starting.then(started);
  {
    using _clock = fakeTimers();
    // Each look lets a second pass.
    await vi.waitFor(
      () => {
        vi.advanceTimersByTime(1_000);
        expect(started).toHaveBeenCalled();
      },
      { timeout: 10_000 },
    );
  }
  const { requests, connect } = await starting;
  await expect
    .element(page.getByText("Windows isn't answering yet", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Windows isn't answering yet. Still trying.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Show error" })).toBeVisible();
  const contacted = () => new Set(connect.mock.calls.map(([entry]) => entry.target.environmentId));
  await expect.poll(contacted, { timeout: 5_000 }).toEqual(new Set([WSL]));
  const list = page.getByRole("navigation", { name: "Threads" });
  // Nobody knows yet that there are no threads, and the computers are connected already.
  await expect.element(list.getByText("No threads yet")).not.toBeInTheDocument();
  await expect.element(page.getByText("Connect a computer")).not.toBeInTheDocument();

  wslAnswers();
  await expect.element(list.getByRole("button", { name: /^Thread fresh/ }).first()).toBeVisible();
  // This computer was asked for the sign-in only.
  expect(requests.filter((path) => path.startsWith("/") && !path.startsWith("/api/auth/"))).toEqual(
    [],
  );
});
