import { afterEach, beforeEach } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import { initializeI18n } from "../src/i18n/initializeI18n";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    /** Defined in vite.config.ts. Moves Playwright's mouse off the page. */
    resetPointer: () => Promise<void>;
    /** Defined in vite.config.ts. Closes the tabs tests opened and returns their addresses. */
    closeOpenedTabs: () => Promise<string[]>;
    /** Defined in vite.config.ts. Listens on 127.0.0.1 over TCP and UDP and returns the port. */
    openLocalListener: () => Promise<number>;
    /** Defined in vite.config.ts. Closes the listener and returns the request line of each connection. */
    closeLocalListener: () => Promise<string[]>;
  }
}

// Files share the browser's storage, and stores read it as they load. Without this a file starts
// with what an earlier one left, such as a remembered arc that its own data does not have.
localStorage.clear();
sessionStorage.clear();

// Playwright's mouse outlives each test and each file, so whatever the next test mounts
// under its last position starts hovered. Registered here rather than in render() so tests
// that mount without it are covered too. Before each test, not after: a timed-out test keeps
// running and can move the mouse after its own afterEach.
beforeEach(async () => {
  await commands.resetPointer();
});

// Runs after the one below, which must close its tabs even if this throws.
// Chromium's touch emulation leaves the browser without a mouse for good, so every later file that
// hovers would fail instead of the one that did it. Fake a finger as composerImagesInText does.
afterEach(() => {
  if (!window.matchMedia("(hover: hover)").matches)
    throw new Error("This test or an earlier one left the browser without a mouse.");
});

// To avoid this, stub window.open or prevent the default of a link click the app leaves alone.
// A tab can appear only after its test has ended, so a later test may report it.
afterEach(async () => {
  const opened = await commands.closeOpenedTabs();
  if (opened.length > 0)
    throw new Error(`This test or an earlier one opened a browser tab: ${opened.join(", ")}`);
});

// The app initializes GT at startup; components using its hooks need the same here.
initializeI18n(() => {});
