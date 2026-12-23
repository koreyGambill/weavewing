import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import type { ArcSection } from "./arcSection";
import { useArcHistory } from "./useArcHistory";

const FIRST: ArcSection = "initiative:desk:first:false:";
const SECOND: ArcSection = "initiative:desk:second:false:";

function Host({ name }: { name: string }) {
  const [section, setSection] = useState<ArcSection | null>(FIRST);
  const history = useArcHistory(name, section, setSection);
  return (
    <button
      type="button"
      onClick={() => {
        history.push(SECOND, true);
        setSection(SECOND);
      }}
    >
      {name} {section?.split(":")[2]}
    </button>
  );
}

// The app's tests keep history in memory, which never merges entries the way a browser's does.
it("returns through the browser's own history, each panel to what it showed itself", async () => {
  const history = createBrowserHistory();
  using _history = { [Symbol.dispose]: () => history.destroy() };
  const router = createRouter({
    history,
    routeTree: createRootRoute({
      component: () => (
        <>
          <Host name="panel" />
          <Host name="tile" />
        </>
      ),
      notFoundComponent: () => null,
    }),
  });
  // The test brings the router whose history it drives.
  await using _screen = await render(<RouterProvider router={router} />, { router: false });
  const shows = (text: string) =>
    expect.element(page.getByRole("button", { name: text })).toBeVisible();
  await page.getByRole("button", { name: "panel first" }).click();
  await shows("panel second");
  await page.getByRole("button", { name: "tile first" }).click();
  await shows("tile second");
  await act(() => history.back());
  await shows("tile first");
  await shows("panel second");
  await act(() => history.forward());
  await shows("tile second");
});
