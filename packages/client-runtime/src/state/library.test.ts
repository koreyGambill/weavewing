import { EnvironmentId, type LibraryEntry, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  addLibraryPage,
  arrangeLibrary,
  type LibrarySource,
  type LibrarySources,
  NEW_LIBRARY_SOURCE,
  nextLibraryPages,
  type ScopedLibraryEntry,
} from "./library.ts";

const desk = EnvironmentId.make("desk");
const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");
const at = (minute: number) => `2026-11-02T10:${String(minute).padStart(2, "0")}:00.000Z`;
const entry = (key: string, minute: number): LibraryEntry => ({
  key,
  kind: "file",
  title: key,
  at: at(minute),
  threadId: ThreadId.make("thread"),
  threadTitle: "Thread",
});
const page = (minutes: ReadonlyArray<number>, nextCursor: string | null) => ({
  entries: minutes.map((minute) => entry(`${minute}`, minute)),
  nextCursor,
  reached: nextCursor === null ? null : at(minutes.at(-1)!),
  looking: false,
});
const first = (id: EnvironmentId, minutes: ReadonlyArray<number>, nextCursor: string | null) =>
  addLibraryPage(NEW_LIBRARY_SOURCE, id, page(minutes, nextCursor), true);
const names = (rows: ReadonlyArray<ScopedLibraryEntry>) =>
  rows.map(({ environmentId, key }) => `${environmentId} ${key}`);
const asked = (sources: LibrarySources) =>
  nextLibraryPages(sources).map(({ environmentId }) => environmentId);

it("holds rows back that another computer's next page could come before", () => {
  const sources = new Map([
    [desk, first(desk, [50, 40, 30], "2")],
    [laptop, first(laptop, [45, 5], null)],
  ]);
  const { rows } = arrangeLibrary(sources, [], true);
  // The laptop's 5 waits: the desk still holds something older than 30.
  expect(names(rows)).toEqual(["desk 50", "laptop 45", "desk 40", "desk 30"]);
  expect(asked(sources)).toEqual([desk]);

  sources.set(desk, addLibraryPage(sources.get(desk)!, desk, page([30, 20], null), false));
  expect(names(arrangeLibrary(sources, rows, true).rows)).toEqual([
    ...names(rows),
    "desk 20",
    "laptop 5",
  ]);
  expect(asked(sources)).toEqual([]);
});

it("goes on without a computer that failed or is still indexing", () => {
  for (const stuck of [{ status: "failed" }, { looking: true }] as const) {
    const sources = new Map<EnvironmentId, LibrarySource>([
      [desk, { ...first(desk, [50, 40], "2"), ...stuck }],
      [laptop, first(laptop, [45, 5], "2")],
      [server, NEW_LIBRARY_SOURCE],
    ]);
    expect(names(arrangeLibrary(sources, [], true).rows)).toEqual([
      "desk 50",
      "laptop 45",
      "desk 40",
      "laptop 5",
    ]);
    expect(asked(sources)).toEqual([laptop]);
  }
});

it("counts what belongs above rows already shown instead of moving them", () => {
  const sources = new Map([[laptop, first(laptop, [45, 35], null)]]);
  const { rows } = arrangeLibrary(sources, [], true);
  sources.set(desk, first(desk, [50, 40, 30], null));
  const next = arrangeLibrary(sources, rows, true);
  expect(names(next.rows)).toEqual(["laptop 45", "laptop 35", "desk 30"]);
  expect(next.late).toBe(2);
  const whole = arrangeLibrary(sources, next.rows, false);
  expect(names(whole.rows)).toEqual(["desk 50", "laptop 45", "desk 40", "laptop 35", "desk 30"]);
  expect(whole.late).toBe(0);
});

it("drops the rows of a computer that is gone", () => {
  const sources = new Map([
    [laptop, first(laptop, [45], null)],
    [desk, first(desk, [50], null)],
  ]);
  const { rows } = arrangeLibrary(sources, [], true);
  sources.delete(desk);
  expect(names(arrangeLibrary(sources, rows, true).rows)).toEqual(["laptop 45"]);
});

it("ends with the plain merge of three computers, whatever arrives when", () => {
  // A fixed sequence, so a failure repeats.
  let state = 11;
  const random = (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
  for (let round = 0; round < 40; round += 1) {
    const size = [1, 3, 10, 200][round % 4]!;
    // Mentions newest first, with repeated keys and few different times.
    const held = new Map(
      [desk, laptop, server].map((id) => [
        id,
        Array.from({ length: random(120) }, () => entry(`k${random(30)}`, random(20))).sort(
          (left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0),
        ),
      ]),
    );
    const plain = [...held]
      .flatMap(([id, entries]) => {
        const keys = new Set<string>();
        return entries
          .filter(({ key }) => !keys.has(key) && keys.add(key))
          .map((found) => ({ ...found, id }));
      })
      .sort((left, right) =>
        left.at < right.at
          ? 1
          : left.at > right.at
            ? -1
            : left.id < right.id
              ? -1
              : left.id > right.id
                ? 1
                : 0,
      )
      .map(({ id, key, at: time }) => `${id} ${key} ${time}`);

    const answer = (id: EnvironmentId, cursor: number) => {
      const entries = held.get(id)!;
      const end = cursor + size;
      return {
        entries: entries.slice(cursor, end),
        nextCursor: end >= entries.length ? null : `${end}`,
        reached: end >= entries.length ? null : entries[end - 1]!.at,
        looking: false,
      };
    };
    const sources = new Map<EnvironmentId, LibrarySource>();
    const unasked = [desk, laptop, server];
    let rows: ReadonlyArray<ScopedLibraryEntry> = [];
    for (;;) {
      const open = [
        ...unasked.map((environmentId) => ({ environmentId, cursor: null })),
        ...nextLibraryPages(sources),
      ];
      if (open.length === 0) break;
      const { environmentId, cursor } = open[random(open.length)]!;
      if (cursor === null) unasked.splice(unasked.indexOf(environmentId), 1);
      sources.set(
        environmentId,
        addLibraryPage(
          sources.get(environmentId) ?? NEW_LIBRARY_SOURCE,
          environmentId,
          answer(environmentId, Number(cursor ?? 0)),
          cursor === null,
        ),
      );
      const next = arrangeLibrary(sources, rows, true);
      // Rows on the screen never move.
      expect(names(next.rows).slice(0, rows.length)).toEqual(names(rows));
      rows = next.rows;
    }
    const { rows: whole, late } = arrangeLibrary(sources, [], true);
    expect(
      whole.map(({ environmentId, key, at: time }) => `${environmentId} ${key} ${time}`),
    ).toEqual(plain);
    expect(late).toBe(0);
    expect(arrangeLibrary(sources, rows, true).late).toBe(plain.length - rows.length);
  }
});

it("sorts rows into a list nobody touched without taking any away", () => {
  const sources = new Map([[laptop, first(laptop, [45, 5], null)]]);
  const { rows } = arrangeLibrary(sources, [], false);
  // The desk has looked back only to 30, which alone would hold the laptop's 5 back.
  sources.set(desk, first(desk, [50, 30], "2"));
  const next = arrangeLibrary(sources, rows, false);
  expect(names(next.rows)).toEqual(["desk 50", "laptop 45", "desk 30", "laptop 5"]);
  expect(next.late).toBe(0);
  sources.set(desk, addLibraryPage(sources.get(desk)!, desk, page([20], null), false));
  expect(names(arrangeLibrary(sources, next.rows, false).rows)).toEqual([
    "desk 50",
    "laptop 45",
    "desk 30",
    "desk 20",
    "laptop 5",
  ]);
});

it("shows what changed about a row, and moves it only while nobody reads the list", () => {
  const old = new Map([[desk, first(desk, [50, 40], null)]]);
  const { rows } = arrangeLibrary(old, [], true);
  const [top, below] = first(desk, [50, 40], null).entries;
  const newer = { ...below!, title: "Second version", at: at(55) };
  const sources = new Map([[desk, { ...old.get(desk)!, entries: [newer, top!] }]]);
  const titles = (held: boolean) =>
    arrangeLibrary(sources, rows, held).rows.map(({ title }) => title);
  expect(titles(true)).toEqual([top!.title, "Second version"]);
  expect(titles(false)).toEqual(["Second version", top!.title]);
});

it("drops a row its computer no longer lists, and leaves the others where they are", () => {
  const { rows } = arrangeLibrary(new Map([[desk, first(desk, [50, 40, 30, 20], null)]]), [], true);
  // Asked again, it goes back to 30 and has more after that, which may still hold 20.
  const again = new Map([[desk, first(desk, [50, 30], "2")]]);
  expect(names(arrangeLibrary(again, rows, true).rows)).toEqual(["desk 50", "desk 30", "desk 20"]);
  const none = new Map([[desk, first(desk, [], null)]]);
  expect(arrangeLibrary(none, rows, true).rows).toEqual([]);
  // While it is still reading, or gone, nothing says so.
  for (const change of [
    { looking: true },
    { status: "offline" as const },
    { status: "failed" as const },
  ])
    expect(
      arrangeLibrary(new Map([[desk, { ...none.get(desk)!, ...change }]]), rows, true).rows,
    ).toHaveLength(4);
});
