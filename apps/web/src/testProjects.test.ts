import { expect, it } from "vite-plus/test";

import { neededBrowserProjects } from "../vite/testProjects";

const browser = (...args: Array<string>) => neededBrowserProjects(args, {}).browser;

it("starts no browser project for a command that names only other test files", () => {
  expect(browser("run", "apps/server/src/ws.test.ts")).toBe(false);
  expect(browser("run", "--reporter=json", "-t", "opens a tab", "src/a.test.ts")).toBe(false);
  expect(browser("run", "src/a.test.ts", "scripts/b.test.mts", "src/c.test.tsx")).toBe(false);
});

it("keeps the browser project whenever a browser test could be meant", () => {
  expect(browser("run")).toBe(true);
  expect(browser("run", "src/a.browser.test.tsx")).toBe(true);
  expect(browser("run", "src/a.test.ts", "src/b.browser.test.ts")).toBe(true);
  expect(browser("run", "src/a.test.ts", "src/components")).toBe(true);
  expect(browser("run", "src/a.test.ts", "Sidebar")).toBe(true);
  expect(browser("run", "--project", "browser", "src/a.test.ts")).toBe(true);
  expect(browser("run", "--project", "unit", "--project=browser")).toBe(true);
  expect(browser("run", "--run", "src/a.browser.test.tsx", "src/b.test.ts")).toBe(true);
  expect(browser("run", "--run", "src/components", "src/a.test.ts")).toBe(true);
});

it("starts the render scenarios only for the script that measures them", () => {
  expect(neededBrowserProjects(["run"], {}).renders).toBe(false);
  expect(neededBrowserProjects(["run"], { WEAVE_RENDER_REPORT_DIR: "/tmp/r" }).renders).toBe(true);
  expect(neededBrowserProjects(["run", "--project", "renders"], {}).renders).toBe(true);
});

it("shows every project to a tool that only reads the configuration", () => {
  const all = { browser: true, renders: true };
  expect(neededBrowserProjects(["--include", "files", "--no-config-hints"], {})).toEqual(all);
  expect(neededBrowserProjects([], {})).toEqual(all);
});
