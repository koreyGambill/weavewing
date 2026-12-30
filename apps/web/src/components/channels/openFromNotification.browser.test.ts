import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";

import { openFromNotification } from "./openFromNotification";
import { useSettingsTile } from "../settings/settingsTile";

async function routerAt(path: string) {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren(
      ["/", "/settings/general", "/usage"].map((routePath) =>
        createRoute({ getParentRoute: () => root, path: routePath }),
      ),
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return router;
}

it.each(["/settings/general", "/usage"])("closes a modal %s page before opening", async (path) => {
  const router = await routerAt(path);
  const open = vi.fn();
  openFromNotification(router, open);
  expect(open).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
});

it("leaves tiled Settings open", async () => {
  using stack = new DisposableStack();
  stack.defer(() => useSettingsTile.setState(useSettingsTile.getInitialState()));
  useSettingsTile.setState({ ownerKey: "environment:thread" });
  const router = await routerAt("/settings/general");
  const open = vi.fn();
  openFromNotification(router, open);
  expect(open).toHaveBeenCalledOnce();
  await router.load();
  expect(router.state.location.pathname).toBe("/settings/general");
});
