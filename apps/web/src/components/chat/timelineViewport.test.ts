import { describe, expect, it } from "vite-plus/test";

import {
  FOLLOWING,
  initialTimelineFollow,
  navigationReleasesFollow,
  nextListOpening,
  transitionTimelineFollow,
  type TimelineFollow,
  type TimelineListOpening,
} from "./timelineViewport";

describe("nextListOpening", () => {
  const unmounted: TimelineListOpening = { mounted: false };

  it("records the thread a list mounts on", () => {
    expect(nextListOpening(unmounted, true, "a")).toEqual({ mounted: true, identity: "a" });
  });

  it("drops the opening once the list shows another thread, even after returning", () => {
    const switched = nextListOpening({ mounted: true, identity: "a" }, true, "b");
    expect(switched).toEqual({ mounted: true, identity: null });
    expect(nextListOpening(switched, true, "a")).toBe(switched);
  });

  it("records a fresh opening after the list unmounts and remounts", () => {
    const gone = nextListOpening({ mounted: true, identity: null }, false, "b");
    expect(gone).toEqual(unmounted);
    expect(nextListOpening(gone, true, "b")).toEqual({ mounted: true, identity: "b" });
  });

  it("keeps the same state object when nothing changes", () => {
    const opened: TimelineListOpening = { mounted: true, identity: "a" };
    expect(nextListOpening(opened, true, "a")).toBe(opened);
    expect(nextListOpening(unmounted, false, "a")).toBe(unmounted);
  });
});

describe("transitionTimelineFollow", () => {
  const releasedAtEnd: TimelineFollow = { mode: "released", atEnd: true };
  const releasedAway: TimelineFollow = { mode: "released", atEnd: false };

  it("releases on navigation, and a reader who turns back up stays released", () => {
    expect(transitionTimelineFollow(FOLLOWING, { type: "navigated" })).toEqual(releasedAtEnd);
    expect(transitionTimelineFollow(releasedAtEnd, { type: "navigated" })).toBe(releasedAtEnd);
    expect(transitionTimelineFollow(releasedAway, { type: "navigated" })).toEqual(releasedAtEnd);
  });

  it("ignores the end band flicker while following", () => {
    expect(transitionTimelineFollow(FOLLOWING, { type: "leftEnd" })).toBe(FOLLOWING);
  });

  it("re-arms only after the reader has headed for the end", () => {
    expect(transitionTimelineFollow(releasedAtEnd, { type: "reachedEnd" })).toBe(releasedAtEnd);
    const away = transitionTimelineFollow(releasedAtEnd, { type: "leftEnd" });
    expect(away).toEqual(releasedAway);
    const arrived = { mode: "following", arrived: true };
    expect(transitionTimelineFollow(away, { type: "reachedEnd" })).toEqual(arrived);
  });

  it("follows the end on request from any state", () => {
    expect(transitionTimelineFollow(releasedAway, { type: "followEnd" })).toBe(FOLLOWING);
  });

  it("starts a thread visit from its remembered position", () => {
    expect(initialTimelineFollow(true)).toBe(FOLLOWING);
    expect(initialTimelineFollow(false)).toEqual(releasedAtEnd);
  });

  it("waits while a fold is open, and only for a reader who stays there", () => {
    const fold = { rowId: "turn", top: 100, height: 40 };
    const press = (state: TimelineFollow, at = fold, opens = true) =>
      transitionTimelineFollow(state, { type: "foldPressed", fold: at, opens });
    const waiting = press(FOLLOWING);
    expect(waiting).toEqual({ mode: "released", atEnd: true, fold: { ...fold, resumes: true } });
    const away = transitionTimelineFollow(waiting, { type: "leftEnd" });
    expect(press(away, { ...fold, top: 104 }, false)).toEqual(away);
    expect(transitionTimelineFollow(press(away), { type: "reachedEnd" })).toEqual(waiting);
    for (const elsewhere of [
      { ...fold, top: 50 },
      { ...fold, rowId: "other" },
    ])
      expect(press(away, elsewhere)).toMatchObject({ fold: { ...elsewhere, resumes: false } });
    expect(transitionTimelineFollow(away, { type: "navigated" })).toEqual(releasedAtEnd);
    expect(transitionTimelineFollow(away, { type: "followEnd" })).toBe(FOLLOWING);
  });
});

describe("navigationReleasesFollow", () => {
  const viewport = (contentScrollsUp: boolean, awayFromEnd: boolean, behindEnd = awayFromEnd) => ({
    contentScrollsUp: () => contentScrollsUp,
    awayFromEnd: () => awayFromEnd,
    behindEnd: () => behindEnd,
  });

  it("releases on upward input only when the content can scroll up", () => {
    const up = { source: "wheel", direction: "up" } as const;
    expect(navigationReleasesFollow(up, viewport(true, false))).toBe(true);
    expect(navigationReleasesFollow(up, viewport(false, true))).toBe(false);
    expect(
      navigationReleasesFollow({ source: "wheel", direction: "down" }, viewport(true, true)),
    ).toBe(false);
  });

  it("releases on downward keys, touch and row clicks only away from the end", () => {
    const down = { source: "key", key: "PageDown", direction: "down" } as const;
    expect(navigationReleasesFollow(down, viewport(true, false))).toBe(false);
    expect(navigationReleasesFollow(down, viewport(false, true))).toBe(true);
    expect(navigationReleasesFollow({ source: "touch" }, viewport(true, false))).toBe(false);
    const upward = { source: "touch", direction: "up" } as const;
    expect(navigationReleasesFollow(upward, viewport(true, false))).toBe(true);
    expect(
      navigationReleasesFollow({ source: "pointer", onScrollbar: false }, viewport(true, false)),
    ).toBe(false);
    expect(
      navigationReleasesFollow({ source: "pointer", onScrollbar: true }, viewport(true, false)),
    ).toBe(true);
  });

  it("releases on a press of text away from the end, and never on a press of a control", () => {
    const press = { source: "pointer", onScrollbar: false } as const;
    expect(navigationReleasesFollow(press, viewport(true, true))).toBe(true);
    expect(navigationReleasesFollow(press, viewport(true, false, true))).toBe(true);
    expect(navigationReleasesFollow({ ...press, onControl: true }, viewport(true, true))).toBe(
      false,
    );
  });

  it("lets commands decide for themselves", () => {
    expect(
      navigationReleasesFollow({ source: "command", releasesFollow: false }, viewport(true, true)),
    ).toBe(false);
    expect(navigationReleasesFollow({ source: "scroll" }, viewport(false, false))).toBe(true);
    const down = { source: "scroll", direction: "down" } as const;
    expect(navigationReleasesFollow(down, viewport(true, true))).toBe(false);
  });
});
