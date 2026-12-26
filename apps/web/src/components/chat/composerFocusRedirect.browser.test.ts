import { expect, it, vi } from "vite-plus/test";

import { pasteTextToFocusComposer, shouldTypeToFocusComposer } from "./composerFocusRedirect";

function tileWithFocusedView(withComposer: boolean) {
  const tile = document.createElement("div");
  tile.dataset.tileContent = withComposer ? "conversation" : "diff:1";
  tile.tabIndex = -1;
  if (withComposer) {
    const composer = document.createElement("div");
    composer.dataset.workspaceArea = "composer";
    tile.append(composer);
  }
  // Stands in for a diff code view, which takes focus back when its find bar closes.
  const view = document.createElement("div");
  view.tabIndex = -1;
  tile.append(view);
  document.body.append(tile);
  view.focus();
  return { view, [Symbol.dispose]: () => tile.remove() };
}

it.each([
  { tile: "a non-chat tile", withComposer: false, redirects: false },
  { tile: "a chat tile", withComposer: true, redirects: true },
])(
  "sends typing and paste to the composer from $tile: $redirects",
  ({ withComposer, redirects }) => {
    using tile = tileWithFocusedView(withComposer);
    const typed = vi.fn((event: KeyboardEvent) => shouldTypeToFocusComposer(event));
    window.addEventListener("keydown", typed, { once: true });
    tile.view.dispatchEvent(
      new KeyboardEvent("keydown", { key: "x", bubbles: true, composed: true }),
    );
    expect(typed).toHaveReturnedWith(redirects);

    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "pasted text");
    const pasted = vi.fn((event: ClipboardEvent) => pasteTextToFocusComposer(event));
    window.addEventListener("paste", pasted, { once: true });
    tile.view.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, composed: true, clipboardData }),
    );
    expect(pasted).toHaveReturnedWith(redirects ? "pasted text" : null);
  },
);

it("leaves Space to the chat, which pages with it", () => {
  using tile = tileWithFocusedView(true);
  const typed = vi.fn((event: KeyboardEvent) => shouldTypeToFocusComposer(event));
  window.addEventListener("keydown", typed, { once: true });
  tile.view.dispatchEvent(
    new KeyboardEvent("keydown", { key: " ", bubbles: true, composed: true }),
  );
  expect(typed).toHaveReturnedWith(false);
});
