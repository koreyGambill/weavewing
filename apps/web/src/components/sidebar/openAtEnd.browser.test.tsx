import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { readTimelinePosition, rememberTimelinePosition } from "../chat/timelineScrollAnchoring";
import { closeAppModal, startMainAppLocationTracking } from "./mainAppLocation";

const THREAD = "env-1:thread-a";

function createAppRouter() {
  const rootRoute = createRootRoute();
  const route = (path: string) => createRoute({ getParentRoute: () => rootRoute, path });
  return createRouter({
    routeTree: rootRoute.addChildren([route("$environmentId/$threadId"), route("usage")]),
    history: createMemoryHistory({ initialEntries: ["/env-1/thread-start"] }),
  });
}

async function openThreadA() {
  const stack = new AsyncDisposableStack();
  const router = createAppRouter();
  await router.load();
  stack.defer(startMainAppLocationTracking(router));
  stack.use(await render(<RouterProvider router={router} />, { router: false }));
  const go = async (move: () => unknown, path: string) => {
    await act(async () => void (await move()));
    await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe(path));
  };
  await go(() => router.navigate({ href: "/env-1/thread-a" }), "/env-1/thread-a");
  rememberTimelinePosition(
    THREAD,
    { rowId: "row", offsetWithinRow: 4, scrollOffset: 900, atEnd: false },
    false,
  );
  return { router, go, [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

it("opens a thread left further up at its end from a link", async () => {
  await using app = await openThreadA();
  await app.go(() => app.router.navigate({ href: "/env-1/thread-b" }), "/env-1/thread-b");
  await app.go(() => app.router.navigate({ href: "/env-1/thread-a" }), "/env-1/thread-a");
  expect(readTimelinePosition(THREAD)).toMatchObject({ atEnd: true });
});

it("returns to the reader's place with Back and Forward", async () => {
  await using app = await openThreadA();
  await app.go(() => app.router.navigate({ href: "/env-1/thread-b" }), "/env-1/thread-b");
  await app.go(() => app.router.history.back(), "/env-1/thread-a");
  expect(readTimelinePosition(THREAD)).toMatchObject({ atEnd: false, scrollOffset: 900 });
  await app.go(() => app.router.history.back(), "/env-1/thread-start");
  await app.go(() => app.router.history.forward(), "/env-1/thread-a");
  expect(readTimelinePosition(THREAD)).toMatchObject({ atEnd: false, scrollOffset: 900 });
});

it("keeps the place of the thread behind Usage", async () => {
  await using app = await openThreadA();
  await app.go(() => app.router.navigate({ href: "/usage" }), "/usage");
  await app.go(() => closeAppModal(app.router), "/env-1/thread-a");
  expect(readTimelinePosition(THREAD)).toMatchObject({ atEnd: false, scrollOffset: 900 });
});

it("keeps the place when the address is replaced on the same thread, as a reload does", async () => {
  await using app = await openThreadA();
  await app.go(
    () => app.router.navigate({ href: "/env-1/thread-a?from=reload", replace: true }),
    "/env-1/thread-a",
  );
  expect(readTimelinePosition(THREAD)).toMatchObject({ atEnd: false, scrollOffset: 900 });
});
