import * as React from "react";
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

// React's development build creates an Error for each element it renders, up to 10,000 a second, only
// to name the owner in warnings. That took half of the time the app needs to start in a test. A full
// counter turns it off; React sets it back every second, so the setter ignores that.
const { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: reactInternals } =
  React as unknown as Record<string, object>;
if (!reactInternals || !("recentlyCreatedOwnerStacks" in reactInternals))
  throw new Error("React no longer counts owner stacks here, so app tests start twice as slowly.");
Object.defineProperty(reactInternals, "recentlyCreatedOwnerStacks", {
  get: () => Number.POSITIVE_INFINITY,
  set: () => {},
});

// Files share the browser's storage, and stores read it as they load. Without this a file starts
// with what an earlier one left, such as a remembered arc that its own data does not have.
localStorage.clear();
sessionStorage.clear();
// The saved lists of threads and folders are in here. A later open waits until this is done.
for (const { name } of await indexedDB.databases()) if (name) indexedDB.deleteDatabase(name);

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
