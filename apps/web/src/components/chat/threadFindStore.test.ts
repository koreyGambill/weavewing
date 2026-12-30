import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  attachThreadFindTimeline,
  closeThreadFind,
  followThreadFindView,
  openThreadFind,
  openThreadFindOnQuery,
  retainThreadFindForRoute,
  setThreadFindQuery,
  useThreadFindStore,
} from "./threadFindStore";

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));
const otherRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-2"));
const threadKey = "env-1:thread-1";

function setup() {
  closeThreadFind();
  const screen = { visible: [{ entryId: "entry-9", occurrence: 1 }] };
  const navigate = vi.fn();
  const readViewEnd = vi.fn(() => ({ entryId: "entry-10", occurrence: 0 }));
  const readVisible = () => screen.visible;
  const timeline = { threadKey, navigate, readViewEnd, readVisible, isAtOrAfter: () => false };
  return { navigate, readViewEnd, screen, timeline };
}

describe("thread find store", () => {
  it("counts a typed query from the end of the view without going to a match", () => {
    const { navigate, readViewEnd, timeline } = setup();
    const detach = attachThreadFindTimeline(timeline);
    openThreadFind(threadKey);
    // Opening find is manual navigation; reopening it is not.
    expect(navigate).toHaveBeenCalledTimes(1);

    setThreadFindQuery(threadKey, " needle ");
    expect(readViewEnd).toHaveBeenLastCalledWith("needle");
    const typed = {
      query: " needle ",
      place: {
        kind: "view",
        start: { entryId: "entry-10", occurrence: 0 },
        seen: { first: { match: { entryId: "entry-9" } } },
      },
      moved: false,
      navigationId: 0,
    };
    expect(useThreadFindStore.getState()).toMatchObject({ ...typed, focusRequestId: 1 });
    openThreadFind(threadKey);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(useThreadFindStore.getState()).toMatchObject({ ...typed, focusRequestId: 2 });
    detach();
  });

  it("counts from the view once the match gone to has been shown and scrolled away", () => {
    const { screen, timeline } = setup();
    const detach = attachThreadFindTimeline(timeline);
    openThreadFind(threadKey);
    setThreadFindQuery(threadKey, "needle");
    const place = {
      kind: "match" as const,
      match: { entryId: "entry-2", runId: null, occurrence: 0 },
    };
    useThreadFindStore.setState({ place, navigationId: 5, shownNavigationId: 4 });
    // Still on its way to the match.
    followThreadFindView(threadKey);
    expect(useThreadFindStore.getState().place).toBe(place);

    screen.visible = [{ entryId: "entry-2", occurrence: 0 }];
    useThreadFindStore.setState({ shownNavigationId: 5 });
    followThreadFindView(threadKey);
    expect(useThreadFindStore.getState().place).toBe(place);

    screen.visible = [];
    followThreadFindView(threadKey);
    expect(useThreadFindStore.getState().place).toMatchObject({ kind: "view", seen: null });
    detach();
  });

  it("reads the main chat's view while a side chat shows beside it", () => {
    const { readViewEnd, timeline } = setup();
    const detach = attachThreadFindTimeline(timeline);
    const detachSide = attachThreadFindTimeline({
      ...setup().timeline,
      threadKey: "env-1:side-chat",
    });
    openThreadFind(threadKey);
    setThreadFindQuery(threadKey, "needle");
    expect(readViewEnd).toHaveBeenCalledOnce();
    detachSide();
    detach();
  });

  it("opens a search result's find for a thread before its timeline shows it", () => {
    const { navigate, readViewEnd, timeline } = setup();
    const detach = attachThreadFindTimeline({ ...timeline, threadKey: "env-1:thread-2" });
    openThreadFindOnQuery(threadKey, { query: "Café", start: { entryId: "m", occurrence: 0 } });
    expect(useThreadFindStore.getState()).toMatchObject({
      threadKey,
      query: "Café",
      place: { kind: "seek", start: { entryId: "m", occurrence: 0 } },
      moved: true,
    });
    // Another thread's timeline does not answer for this one.
    setThreadFindQuery(threadKey, "Caf");
    expect(readViewEnd).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    detach();
  });

  it("keeps find over Settings and Usage, and closes it on any other route", () => {
    setup();
    openThreadFindOnQuery(threadKey, { query: "x" });
    retainThreadFindForRoute({ modalPage: false, threadRef });
    retainThreadFindForRoute({ modalPage: true, threadRef: null });
    expect(useThreadFindStore.getState()).toMatchObject({ threadKey, query: "x" });

    retainThreadFindForRoute({ modalPage: false, threadRef: otherRef });
    expect(useThreadFindStore.getState()).toMatchObject({ threadKey: null, query: "" });

    openThreadFindOnQuery(threadKey, { query: "x" });
    retainThreadFindForRoute({ modalPage: false, threadRef: null });
    expect(useThreadFindStore.getState().threadKey).toBeNull();
  });
});
