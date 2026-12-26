import { EnvironmentId, type LibraryEntry, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  addLibraryPage,
  type LibraryPagesByEnvironment,
  nextLibraryPages,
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
  indexing: false,
});
const shown = (pages: LibraryPagesByEnvironment) =>
  visibleLibraryEntries(pages).map(({ environmentId, key }) => `${environmentId} ${key}`);

it("holds rows back that another computer's next page could come before", () => {
  let pages = addLibraryPage(new Map(), desk, page([50, 40, 30], "desk-2"), true);
  pages = addLibraryPage(pages, laptop, page([45, 5], null), true);
  // The laptop's 5 waits: the desk still holds something older than 30.
  expect(shown(pages)).toEqual(["desk 50", "laptop 45", "desk 40", "desk 30"]);
  expect(nextLibraryPages(pages)).toEqual([{ environmentId: desk, cursor: "desk-2" }]);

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
  expect(nextLibraryPages(pages)).toEqual([]);
});

it("asks only the computer that holds the list up", () => {
  let pages = addLibraryPage(new Map(), desk, page([50, 40], "desk-2"), true);
  pages = addLibraryPage(pages, laptop, page([45, 10], "laptop-2"), true);
  expect(nextLibraryPages(pages)).toEqual([{ environmentId: desk, cursor: "desk-2" }]);
});

it("starts over with a new first page", () => {
  const old = addLibraryPage(new Map(), desk, page([50], null), true);
  expect(shown(addLibraryPage(old, desk, page([20], null), true))).toEqual(["desk 20"]);
});
