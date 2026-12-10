import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { VIEW_DEFINITIONS } from "./viewRegistry";

// Holds the view's code back until the test releases it, as on a slow first load.
const gate = vi.hoisted(() => {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
});
vi.mock(import("../components/sidebar/ShortcutReferenceDialog"), async () => {
  await gate.promise;
  return { ShortcutReference: () => <p>Shortcuts</p> } as never;
});

it("says a view is loading while its code loads on first open", async () => {
  const view = VIEW_DEFINITIONS.find((entry) => entry.id === "shortcut-reference");
  // The reference has no navigation.
  await using screen = await render(<>{view?.render({} as never)}</>, { router: false });
  await expect.element(screen.getByRole("status")).toHaveTextContent("Loading…");
  gate.resolve();
  await expect.element(screen.getByText("Shortcuts")).toBeVisible();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});
