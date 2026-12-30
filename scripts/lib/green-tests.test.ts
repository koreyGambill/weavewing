// @effect-diagnostics nodeBuiltinImport:off - the store reads files synchronously, so its fixtures do too.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { greenTests, type InputKind, recordGreenTest } from "./green-tests.ts";

const DAY = 24 * 60 * 60 * 1000;
const test = "src/a.test.ts";
const files = {
  [test]: 'import "./a.ts";',
  "src/a.ts": "export const a = 1;",
  "fixtures/one.txt": "1",
  "node_modules/.pnpm/lock.yaml": "lockfileVersion: 9",
};
const inputs = new Map<string, InputKind>([
  [test, "file"],
  ["src/a.ts", "file"],
  ["src/later.ts", "file"],
  ["fixtures", "list"],
]);

describe("remembered green tests", () => {
  let base: string;
  const now = Date.UTC(2100, 0);
  const checkout = (name: string) => NodePath.join(base, name);
  const write = (name: string, file: string, text: string) => {
    const path = NodePath.join(checkout(name), file);
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, text);
  };
  const record = (name: string, startedAt = now) =>
    recordGreenTest({
      store: checkout("store"),
      root: checkout(name),
      test,
      inputs,
      environment: "env",
      startedAt,
      now,
    });
  const taken = (name: string, environment = "env", at = now) =>
    greenTests({
      store: checkout("store"),
      root: checkout(name),
      tests: [test],
      environment,
      now: at,
    }).has(test);

  beforeEach(() => {
    base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "green-tests-"));
    for (const name of ["one", "two"])
      for (const [file, text] of Object.entries(files)) write(name, file, text);
  });
  afterEach(() => NodeFS.rmSync(base, { recursive: true, force: true }));

  it("takes a pass over in another checkout with the same content", () => {
    expect(taken("two")).toBe(false);
    expect(record("one")).toBe(true);
    expect(taken("two")).toBe(true);
    write("two", "src/unrelated.ts", "export {};");
    expect(taken("two")).toBe(true);
  });

  it.each([
    ["the test", test, "changed"],
    ["a module it loads", "src/a.ts", "export const a = 2;"],
    ["a file it looked for in vain", "src/later.ts", "export {};"],
    ["a new file in a folder it lists", "fixtures/two.txt", "2"],
    ["the installed packages", "node_modules/.pnpm/lock.yaml", "lockfileVersion: 10"],
  ])("runs again after a change to %s", (_what, file, text) => {
    record("one");
    write("two", file, text);
    expect(taken("two")).toBe(false);
  });

  it("runs again in another environment, after a week, or when the record is damaged", () => {
    record("one");
    expect(taken("two", "other")).toBe(false);
    expect(taken("two", "env", now + 8 * DAY)).toBe(false);
    const store = checkout("store");
    for (const file of NodeFS.readdirSync(store, { recursive: true, encoding: "utf8" }))
      if (file.endsWith(".gz")) NodeFS.writeFileSync(NodePath.join(store, file), "{");
    expect(taken("two")).toBe(false);
  });

  it("refuses to record inputs that changed while the test ran", () => {
    expect(record("one", 0)).toBe(false);
    expect(taken("one")).toBe(false);
  });

  it("keeps passes for several contents, so two branches do not push each other out", () => {
    record("one");
    write("two", "src/a.ts", "export const a = 2;");
    record("two");
    expect([taken("one"), taken("two")]).toEqual([true, true]);
  });
});
