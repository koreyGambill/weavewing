import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type { ClientSettings, DesktopNextEvents } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { NextEventHost } from "./NextEventHost";

vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  useClientSettings: (select: (settings: ClientSettings) => unknown) =>
    select({ ...DEFAULT_CLIENT_SETTINGS, remindMeetingStart: true }),
}));
const events = vi.hoisted(() => []);
vi.mock("./useUpcomingEvents", () => ({ useUpcomingEvents: () => events }));

it("hands over the list also when the sound cannot be read", async () => {
  using _fetch = vi.spyOn(window, "fetch").mockRejectedValue(new Error("offline"));
  const sent: Array<DesktopNextEvents | null> = [];
  window.desktopBridge = {
    getClientPlatform: () => "win32",
    setNextEvents: async (input: DesktopNextEvents | null) => {
      sent.push(input);
      return false;
    },
  } as unknown as NonNullable<typeof window.desktopBridge>;
  try {
    await using _screen = await render(<NextEventHost />);
    await vi.waitFor(() => expect(sent).toMatchObject([{ events, reminder: { sound: null } }]));
  } finally {
    delete window.desktopBridge;
  }
});
