import { describe, expect, it } from "vite-plus/test";

import {
  MAX_HISTORY_SEARCH_PAGES,
  nextTimelineHistorySearchStep,
} from "./useTimelineHistorySearch";

const locateQ3 = (rows: ReadonlyArray<string>) => rows.indexOf("Q3");
const moreHistory = { hasMoreHistory: true, loading: false, error: null };

function step(
  overrides: {
    readonly rows?: ReadonlyArray<string>;
    readonly pages?: number;
    readonly loading?: boolean;
    readonly key?: string;
    readonly history?: { hasMoreHistory: boolean; loading: boolean; error: string | null };
  } = {},
) {
  return nextTimelineHistorySearchStep({
    search: {
      key: "thread-a",
      locate: locateQ3,
      pages: overrides.pages ?? 0,
      loading: overrides.loading ?? false,
    },
    key: overrides.key ?? "thread-a",
    rows: overrides.rows ?? ["Q4", "Q5"],
    history: overrides.history ?? moreHistory,
  });
}

describe("nextTimelineHistorySearchStep", () => {
  it("loads an earlier page while the row is missing and the thread has more history", () => {
    expect(step()).toEqual({ _tag: "load" });
  });

  it("reveals the row once a page brought it in", () => {
    expect(step({ rows: ["Q3", "Q4"], pages: 2 })).toEqual({ _tag: "reveal", index: 0 });
  });

  it("waits while its own page or another request's page is in flight", () => {
    expect(step({ loading: true, pages: 1 })).toEqual({ _tag: "wait" });
    expect(step({ history: { ...moreHistory, loading: true } })).toEqual({ _tag: "wait" });
  });

  it("reports the row missing once the whole history is loaded", () => {
    expect(step({ pages: 3, history: { ...moreHistory, hasMoreHistory: false } })).toEqual({
      _tag: "notFound",
    });
  });

  it("retries an earlier failed page once, then reports a failed page as missing", () => {
    const failed = { ...moreHistory, error: "Could not load history." };
    expect(step({ history: failed })).toEqual({ _tag: "load" });
    expect(step({ pages: 1, history: failed })).toEqual({ _tag: "notFound" });
  });

  it("stops after the page limit", () => {
    expect(step({ pages: MAX_HISTORY_SEARCH_PAGES })).toEqual({ _tag: "notFound" });
  });

  it("drops a search the timeline left for another thread", () => {
    expect(step({ key: "thread-b" })).toEqual({ _tag: "drop" });
  });
});
