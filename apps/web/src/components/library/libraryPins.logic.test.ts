import { EnvironmentId, type LibraryPin, NonNegativeInt, ThreadId } from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { beforeEach, expect, it } from "vite-plus/test";

import { keepPins, keptPins, readKeptPins } from "../../state/libraryPins";
import { ALL_TIME } from "./indexedLinks.logic";
import { pinnable, shownPins } from "./libraryPins.logic";

const [desk, laptop] = [EnvironmentId.make("desk"), EnvironmentId.make("laptop")];
const [here, other] = [ThreadId.make("here"), ThreadId.make("other")];
const pin = (title: string, pinnedIn: ThreadId | null, more: Partial<LibraryPin> = {}) =>
  ({
    pinId: title,
    pinnedIn,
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
    { environmentId: laptop, pin: pin("everywhere, laptop", null), offline: null },
    { environmentId: desk, pin: pin("here", here), offline: null },
    { environmentId: desk, pin: pin("plan", null, { kind: "artifact" }), offline: null },
  ];
  const none = { text: "", kinds: [], unanswered: false, range: ALL_TIME } as const;
  const titles = (filter: Partial<Parameters<typeof shownPins>[1]>) =>
    shownPins(shown, { ...none, ...filter }).map(({ pin: { title } }) => title);
  expect(titles({})).toEqual(["here", "everywhere, laptop", "plan"]);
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
