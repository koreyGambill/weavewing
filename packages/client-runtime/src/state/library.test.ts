import { EnvironmentId, type LibraryEntry, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  addLibraryPage,
  type LibraryPagesByEnvironment,
  nextLibraryPage,
  visibleLibraryEntries,
} from "./library.ts";

const desk = EnvironmentId.make("desk");
const laptop = EnvironmentId.make("laptop");
const at = (minute: number) => `2026-11-02T10:${String(minute).padStart(2, "0")}:00.000Z`;
const page = (minutes: ReadonlyArray<number>, nextCursor: string | null) => ({
  entries: minutes.map((minute): LibraryEntry => ({
    key: `${minute}`,
    kind: "file",
    title: `${minute}.ts`,
    at: at(minute),
    threadId: ThreadId.make("thread"),
    threadTitle: "Thread",
  })),
  nextCursor,
  reached: nextCursor === null ? null : at(minutes.at(-1)!),
  looking: false,
});
const shown = (pages: LibraryPagesByEnvironment) =>
  visibleLibraryEntries(pages).map(({ environmentId, key }) => `${environmentId} ${key}`);

it("holds rows back that another computer's next page could come before", () => {
  let pages = addLibraryPage(new Map(), desk, page([50, 40, 30], "desk-2"), true);
  pages = addLibraryPage(pages, laptop, page([45, 5], null), true);
  // The laptop's 5 waits: the desk still holds something older than 30.
  expect(shown(pages)).toEqual(["desk 50", "laptop 45", "desk 40", "desk 30"]);
  expect(nextLibraryPage(pages)).toEqual({ environmentId: desk, cursor: "desk-2" });

  pages = addLibraryPage(pages, desk, page([30, 20], null), false);
  // A row that moved between pages is not repeated.
  expect(shown(pages)).toEqual([
    "desk 50",
    "laptop 45",
    "desk 40",
    "desk 30",
    "desk 20",
    "laptop 5",
  ]);
  expect(nextLibraryPage(pages)).toBeNull();
});

it("asks only the computer that holds the list up", () => {
  let pages = addLibraryPage(new Map(), desk, page([50, 40], "desk-2"), true);
  pages = addLibraryPage(pages, laptop, page([45, 10], "laptop-2"), true);
  expect(nextLibraryPage(pages)).toEqual({ environmentId: desk, cursor: "desk-2" });
});

it("starts over with a new first page", () => {
  const old = addLibraryPage(new Map(), desk, page([50], null), true);
  expect(shown(addLibraryPage(old, desk, page([20], null), true))).toEqual(["desk 20"]);
});

it("keeps rows of the same time where they are when the next page arrives", () => {
  // The laptop answered first, and both computers hold rows of minute 40.
  let pages = addLibraryPage(new Map(), laptop, page([40, 39], null), true);
  pages = addLibraryPage(pages, desk, page([50, 40], "desk-2"), true);
  const before = shown(pages);
  expect(before).toEqual(["desk 50", "desk 40"]);
  const more = page([40, 30], null);
  const later = {
    ...more,
    entries: more.entries.map((entry) => ({ ...entry, key: `b${entry.key}` })),
  };
  pages = addLibraryPage(pages, desk, later, false);
  const after = shown(pages);
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after).toEqual(["desk 50", "desk 40", "desk b40", "laptop 40", "laptop 39", "desk b30"]);
});

it("waits for a computer that has looked back only so far, even without a match", () => {
  let pages = addLibraryPage(new Map(), laptop, page([45, 5], null), true);
  pages = addLibraryPage(
    pages,
    desk,
    { entries: [], nextCursor: "desk-2", reached: at(30), looking: false },
    true,
  );
  expect(shown(pages)).toEqual(["laptop 45"]);
  expect(nextLibraryPage(pages)).toEqual({ environmentId: desk, cursor: "desk-2" });
});

it("loads no later page before the first one is finished", () => {
  const unfinished = { ...page([50, 40], "desk-2"), looking: true };
  let pages = addLibraryPage(new Map(), desk, unfinished, true);
  expect(nextLibraryPage(pages)).toBeNull();
  pages = addLibraryPage(pages, desk, page([50, 45, 40], "desk-2"), true);
  expect(nextLibraryPage(pages)).toEqual({ environmentId: desk, cursor: "desk-2" });
});
