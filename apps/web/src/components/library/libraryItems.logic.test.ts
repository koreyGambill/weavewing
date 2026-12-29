import type { ScopedLibraryEntry } from "@weave/client-runtime/state/library";
import { EnvironmentId, PositiveInt, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { ALL_TIME } from "./indexedLinks.logic";
import { copyLine, libraryItems, type OwnThing, placeOf } from "./libraryItems.logic";

const at = (minute: number) => `2026-11-02T10:${minute}:00.000Z`;
const entry = (key: string, minute: number, more: Partial<ScopedLibraryEntry> = {}) =>
  ({
    environmentId: EnvironmentId.make("desk"),
    key,
    kind: "file",
    title: key,
    at: at(minute),
    threadId: ThreadId.make("thread"),
    threadTitle: "Thread",
    target: key,
    ...more,
  }) satisfies ScopedLibraryEntry;
const own = (kind: OwnThing["kind"], label: string, minute?: number, copyValue?: string) =>
  ({
    key: `${kind}:${label}`,
    kind,
    label,
    added: minute === undefined ? undefined : at(minute),
    search: [],
    copyValue,
  }) satisfies OwnThing;

const options = {
  rowId: ({ key }: ScopedLibraryEntry) => key,
  pullRequestKey: (url: string) =>
    /github.com\/(.+)\/pull\/(\d+)/.exec(url)?.slice(1).join("#").replace(/^/, "github.com/") ??
    null,
  text: "",
  kinds: [],
  range: ALL_TIME,
  oldest: false,
  complete: true,
} as const;
const ids = (...args: Parameters<typeof libraryItems<OwnThing>>) =>
  libraryItems(...args).map(({ id }) => id);

const rows = [entry("a.ts", 50), entry("OR-97", 40, { kind: "ticket" }), entry("b.ts", 20)];

it("puts what the thread lists itself in its place, and what has no time at the end", () => {
  const things = [own("thread", "Helper"), own("ticket", "OR-1", 30), own("ticket", "OR-2", 10)];
  expect(ids(rows, things, options)).toEqual([
    "a.ts",
    "OR-97",
    "own:ticket:OR-1",
    "b.ts",
    "own:ticket:OR-2",
    "own:thread:Helper",
  ]);
  // Further down, a later page may still name it.
  expect(ids(rows, things, { ...options, complete: false })).toEqual([
    "a.ts",
    "OR-97",
    "own:ticket:OR-1",
    "b.ts",
  ]);
  expect(ids(rows.toReversed(), things, { ...options, oldest: true })).toEqual([
    "own:ticket:OR-2",
    "b.ts",
    "own:ticket:OR-1",
    "OR-97",
    "a.ts",
    "own:thread:Helper",
  ]);
});

it("lists a thing once that both the thread and the search know", () => {
  const url = "https://github.com/acme/orders/pull/58";
  const pullRequest = entry("pr", 45, {
    kind: "pull-request",
    target: url,
    pullRequest: { host: "github.com", repository: "acme/orders", number: PositiveInt.make(58) },
  });
  const link = entry("link", 42, { kind: "link", target: "https://example.com/hours/" });
  const things = [
    own("ticket", "OR-97", 48),
    own("pull-request", "acme/orders#58", 49, `${url}/`),
    own("mark", "Opening hours", 47, "https://example.com/hours"),
  ];
  const items = libraryItems([pullRequest, link, ...rows.slice(1)], things, options);
  expect(items.map(({ id, own }) => [id, own?.label])).toEqual([
    ["pr", "acme/orders#58"],
    ["link", "Opening hours"],
    ["OR-97", "OR-97"],
    ["b.ts", undefined],
  ]);
});

it("filters the thread's own things as the servers filter theirs", () => {
  const things = [own("thread", "Refund helper"), own("ticket", "OR-1", 30)];
  expect(ids([], things, { ...options, text: "refund" })).toEqual(["own:thread:Refund helper"]);
  expect(ids([], things, { ...options, kinds: ["ticket"] })).toEqual(["own:ticket:OR-1"]);
});

it("says where a thing is by its site, repository or folder", () => {
  expect(placeOf("link", "Opening hours", "https://www.notion.so/acme/hours")).toEqual({
    short: "notion.so",
    full: "https://www.notion.so/acme/hours",
  });
  expect(
    placeOf(
      "pull-request",
      "Lock orders #61",
      "https://github.com/acme/orchard/pull/61",
      "acme/orchard",
    ),
  ).toEqual({ short: "acme/orchard", full: "https://github.com/acme/orchard/pull/61" });
  expect(placeOf("file", "orders/late.ts", "src/orders/late.ts")).toEqual({
    short: "src/orders",
    full: "src/orders/late.ts",
  });
  expect(placeOf("picture", "Totals", "C:\\work\\totals.png")?.short).toBe("C:\\work");
  expect(placeOf("file", "late.ts", "/late.ts")?.short).toBe("/");
});

it("does not say where a thing is when its title does, or when it is nowhere", () => {
  expect(placeOf("link", "example.com/hours", "https://example.com/hours")).toBeNull();
  expect(placeOf("file", "README.md", "README.md")).toBeNull();
  expect(placeOf("ticket", "OR-97", "OR-97")).toBeNull();
  expect(placeOf("link", "The orders environment", "xwing-environment:0000abcd")).toBeNull();
  expect(placeOf("document", "Plan", undefined)).toBeNull();
});

it("copies a thing as one line with its address", () => {
  expect(copyLine("Hours [new]\nfor all", "https://example.com/a_(b)")).toBe(
    "[Hours \\[new\\] for all](https://example.com/a_%28b%29)",
  );
  expect(copyLine("OR-97", "OR-97", "Warn the driver")).toBe("OR-97: Warn the driver");
  expect(copyLine("OR-97", "OR-97")).toBe("OR-97");
  expect(copyLine("orders/late.ts", "src/orders/late.ts")).toBe("src/orders/late.ts");
  expect(copyLine("Switch checklist", "docs/switch.md")).toBe("Switch checklist: docs/switch.md");
  expect(copyLine("Plan", undefined)).toBe("Plan");
});
