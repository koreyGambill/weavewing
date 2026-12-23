import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { noteArcPlace, pushArcPlace, useArcHistory } from "./arcHistory";
import type { ArcSection } from "./arcSection";

const FIRST: ArcSection = "initiative:desk:first:false:";
const SECOND: ArcSection = "initiative:desk:second:false:";

/** Says what the side panel shows, and follows the history as the panel does. */
function Panel() {
  useArcHistory();
  const { open, view, workTab, arc } = useToolSidebarStore();
  return <output>{open ? `${view} ${workTab} ${arc?.split(":")[2]}` : "closed"}</output>;
}

// The app's tests keep history in memory, which never merges entries the way a browser's does.
it("returns through the browser's own history, also once the arc page has gone", async () => {
  const history = createBrowserHistory();
  using _history = { [Symbol.dispose]: () => history.destroy() };
  const router = createRouter({
    history,
    routeTree: createRootRoute({ component: Panel, notFoundComponent: () => null }),
  });
  const { dispatch } = useToolSidebarStore.getState();
  using _panel = {
    [Symbol.dispose]: () => {
      useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
      useToolSidebarStore.persist.clearStorage();
    },
  };
  // The test brings the router whose history it drives.
  await using _screen = await render(<RouterProvider router={router} />, { router: false });
  const shows = (text: string) => expect.element(page.getByRole("status")).toHaveTextContent(text);
  const arcTab = (name: string) => shows(`work-map work-map:initiative ${name}`);
  const choose = (arc: ArcSection) =>
    act(() => {
      pushArcPlace(router, arc, false);
      dispatch({ type: "selectArc", arc });
    });
  await act(() => {
    dispatch({ type: "show", view: "work-map", section: "work-map:initiative" });
    dispatch({ type: "selectArc", arc: FIRST });
  });
  await choose(SECOND);
  await arcTab("second");
  await act(() => history.back());
  await arcTab("first");
  await act(() => history.forward());
  await arcTab("second");

  // On another tab, and with the panel closed, Back still shows the arc it returns to.
  await act(() => dispatch({ type: "show", view: "work-map", section: "work-map:workmap" }));
  await shows("work-map work-map:workmap second");
  await act(() => history.back());
  await arcTab("first");
  await choose(SECOND);
  await act(() => dispatch({ type: "close" }));
  await shows("closed");
  await act(() => history.back());
  await arcTab("first");

  // Something that leaves the page notes where it was, so that Back finds it again.
  await act(() => {
    dispatch({ type: "selectArc", arc: SECOND });
    noteArcPlace(router);
    history.push("/elsewhere");
    dispatch({ type: "close" });
  });
  await act(() => history.back());
  await arcTab("second");
});
