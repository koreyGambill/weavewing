import {
  EnvironmentId,
  type LibraryKind,
  type LibraryPin,
  NonNegativeInt,
  ThreadId,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { beforeEach, expect, it } from "vite-plus/test";

import { keepPins, keptPins, readKeptPins } from "../../state/libraryPins";
import { ALL_TIME } from "./indexedLinks.logic";
import type { OwnThing } from "./libraryItems.logic";
import { pinnable, pinsNow, shownPins } from "./libraryPins.logic";

const [desk, laptop] = [EnvironmentId.make("desk"), EnvironmentId.make("laptop")];
const [here, other] = [ThreadId.make("here"), ThreadId.make("other")];
const pin = (title: string, pinnedIn: ThreadId | null, more: Partial<LibraryPin> = {}) =>
  ({
    pinId: title,
    pinnedIn,
    pinnedAt: "2026-11-02T10:00:00.000Z",
    key: title,
    kind: "file",
    title,
    at: "2026-11-02T10:00:00.000Z",
    threadId: here,
    threadTitle: "Here",
    ...more,
  }) satisfies LibraryPin;

beforeEach(() => keptPins.setState({ lists: {} }));

it("puts this thread's pins before those everywhere, whichever computer they are on", () => {
  const shown = [
    { environmentId: laptop, pin: pin("everywhere, laptop", null), away: null },
    { environmentId: desk, pin: pin("here", here), away: null },
    { environmentId: desk, pin: pin("plan", null, { kind: "artifact" }), away: null },
  ];
  const none = { text: "", kinds: [], unanswered: false, range: ALL_TIME } as const;
  const titles = (filter: Partial<Parameters<typeof shownPins>[1]>) =>
    shownPins(shown, { ...none, ...filter }).map(({ pin: { title } }) => title);
  expect(titles({})).toEqual(["here", "everywhere, laptop", "plan"]);
  // The one pinned last first, though another computer lists it.
  shown[2]!.pin = { ...shown[2]!.pin, pinnedAt: "2026-11-02T11:00:00.000Z" };
  expect(titles({})).toEqual(["here", "plan", "everywhere, laptop"]);
  expect(titles({ text: "laptop" })).toEqual(["everywhere, laptop"]);
  expect(titles({ kinds: ["document"] })).toEqual(["plan"]);
  expect(titles({ unanswered: true })).toEqual([]);
  shown[2]!.pin = { ...shown[2]!.pin, unansweredQuestions: NonNegativeInt.make(1) };
  expect(titles({ unanswered: true })).toEqual(["plan"]);
});

it("pins what a thread lists itself under the key a search finds it by", () => {
  const thread = scopeThreadRef(desk, here);
  const key = (
    kind: "ticket" | "pull-request" | "mark" | "thread",
    label: string,
    url?: string,
  ) => {
    const own = { key: `${kind}:${label}`, kind, label, search: [], copyValue: url };
    const { thing } = pinnable({ id: "", entry: undefined, own }, thread, label, (address) =>
      address.includes("/pull/") ? "github.com/acme/orders#58" : null,
    );
    return [thing.key, thing.kind, thing.threadId];
  };
  expect(key("ticket", "OR-1")).toEqual(["ticket:OR-1", "ticket", here]);
  expect(key("pull-request", "#58", "https://github.com/acme/orders/pull/58")).toEqual([
    "pull-request:github.com/acme/orders#58",
    "pull-request",
    here,
  ]);
  expect(key("mark", "Hours", "https://example.com/a")).toEqual([
    "url:https://example.com/a",
    "link",
    here,
  ]);
  expect(key("thread", "other")).toEqual(["thread:other", "thread", other]);
});

it("keeps the last pins of each computer for when it is away", () => {
  const read = (environmentId: EnvironmentId, threadId?: ThreadId) =>
    readKeptPins(keptPins.getState().lists, environmentId, threadId).map(({ title }) => title);
  keepPins([
    { environmentId: desk, threadId: here, pins: [pin("mine", here), pin("all", null)] },
    { environmentId: laptop, threadId: undefined, pins: [pin("far", null)] },
  ]);
  expect(read(desk, here)).toEqual(["mine", "all"]);
  expect(read(desk, other)).toEqual(["all"]);
  expect(read(laptop)).toEqual(["far"]);
  // Not having answered says nothing; an empty answer does.
  keepPins([{ environmentId: laptop, threadId: undefined, pins: null }]);
  expect(read(laptop)).toEqual(["far"]);
  keepPins([{ environmentId: desk, threadId: here, pins: [] }]);
  expect(read(desk, here)).toEqual([]);
});

it("gives a thing one identity, listed by the thread, found by the search, or pinned", () => {
  const thread = scopeThreadRef(desk, here);
  const keyOf = (item: Parameters<typeof pinnable>[0]) =>
    pinnable(item, thread, "", (address) => (address.includes("/pull/") ? "x/y#5" : null)).thing;
  const own = (kind: OwnThing["kind"], label: string, copyValue?: string) =>
    keyOf({
      id: "",
      entry: undefined,
      own: { key: `${kind}:${label}`, kind, label, search: [], copyValue },
    });
  const found = (kind: LibraryKind, key: string, target: string) =>
    keyOf({
      id: "",
      own: undefined,
      entry: { ...pin("", null), kind, key, target, environmentId: desk },
    });
  for (const [listed, searched] of [
    [
      own("mark", "Hours", "https://Example.com/hours/"),
      found("link", "url:https://example.com/hours", "https://example.com/hours"),
    ],
    [
      own("pull-request", "#5", "https://github.com/x/y/pull/5"),
      found("pull-request", "pull-request:x/y#5", "https://github.com/x/y/pull/5/files"),
    ],
    [own("ticket", "OR-1"), found("ticket", "ticket:OR-1", "OR-1")],
  ] as const)
    expect(listed.key).toBe(searched.key);
  expect(own("mark", "Hours", "https://example.com/hours").target).toBe(
    "https://example.com/hours",
  );
  // A file keeps the path that opens it.
  expect(own("file", "late.ts", "orders/late.ts")).toMatchObject({
    kind: "file",
    target: "orders/late.ts",
  });
  expect(found("file", "file::orders/late.ts", "orders/late.ts").target).toBe("orders/late.ts");
});

it("shows what a computer last said while it cannot be read, and what it says once it can", () => {
  const [old, now] = [[pin("old", null)], [pin("now", null)]];
  expect(pinsNow(undefined, old, "Laptop")).toEqual({
    pins: old,
    away: { short: "Offline", full: "Laptop is offline" },
  });
  expect(pinsNow({ refused: true, pins: null }, old, "Laptop")).toEqual({
    pins: old,
    away: { short: "No access", full: "No access to Laptop" },
  });
  // Until it has answered, the last answer stands in without a word.
  expect(pinsNow({ refused: false, pins: null }, old, "Laptop")).toEqual({ pins: old, away: null });
  expect(pinsNow({ refused: false, pins: now }, old, "Laptop")).toEqual({ pins: now, away: null });
});
