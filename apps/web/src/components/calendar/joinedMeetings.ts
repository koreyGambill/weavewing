import { create } from "zustand";

/** Meetings joined from this window or the desktop app, by `meetingKey`, until the app restarts. */
const useJoined = create<{ readonly keys: ReadonlySet<string> }>(() => ({ keys: new Set() }));

export const useJoinedMeetings = () => useJoined(({ keys }) => keys);

export const markJoined = (key: string) =>
  useJoined.setState(({ keys }) => ({ keys: new Set([...keys, key]) }));
