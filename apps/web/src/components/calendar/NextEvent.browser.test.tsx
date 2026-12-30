import type { UpcomingEvent } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { NextEvent } from "./NextEvent";

vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  useClientSettings: () => true,
}));
vi.mock("./useUpcomingEvents", () => ({
  useUpcomingEvents: (): ReadonlyArray<UpcomingEvent> => {
    const start = Math.floor(Date.now() / 60_000) * 60_000 + 30 * 60_000;
    return [
      {
        id: "office/standup/single",
        title: "Platform standup",
        start,
        end: start + 15 * 60_000,
        tentative: false,
        private: false,
        calendar: "Office",
        color: "#3b82f6",
        meetingUrl: "https://meet.google.com/abc-defg-hij",
      },
    ];
  },
}));

/** A title row of 600 pixels whose title takes `title` of them. */
const TitleRow = ({ title, indent = 0 }: { readonly title: number; readonly indent?: number }) => (
  <div data-tool-sidebar-layout style={{ position: "relative", width: 600, height: 40 }}>
    <div data-workspace-titlebar style={{ position: "absolute", inset: 0 }}>
      <header style={{ paddingLeft: indent }}>
        <div style={{ display: "flex" }}>
          <span style={{ width: title, flex: "none" }}>Title</span>
        </div>
      </header>
    </div>
    <div style={{ position: "absolute", right: 0 }}>
      <NextEvent />
      <button type="button" data-side-area-toggle>
        Side panel
      </button>
    </div>
  </div>
);

it("takes only the room the title leaves, and says less before it goes", async () => {
  await using screen = await render(<TitleRow title={200} />);
  const label = page.getByRole("button", { name: "Platform standup in 30m" });
  await expect.element(label).toHaveTextContent("Platform standupin 30m");

  // The title moves without changing its size.
  await screen.rerender(<TitleRow title={200} indent={290} />);
  await expect.element(label).not.toHaveTextContent("Platform");
  await expect.element(label).toHaveTextContent("30m");

  await screen.rerender(<TitleRow title={560} />);
  await expect.element(label).not.toBeInTheDocument();
});

it("opens a card that names where its button leads", async () => {
  await using _screen = await render(<TitleRow title={200} />);
  await userEvent.click(page.getByRole("button", { name: "Platform standup in 30m" }));
  await expect
    .element(page.getByRole("link", { name: "Join on meet.google.com" }))
    .toHaveAttribute("href", "https://meet.google.com/abc-defg-hij");
});

it("closes an open card that has lost its room, and passes the focus on", async () => {
  await using screen = await render(<TitleRow title={100} />);
  await userEvent.click(page.getByRole("button", { name: "Platform standup in 30m" }));
  const join = page.getByRole("link", { name: "Join on meet.google.com" });
  await expect.element(join).toHaveFocus();

  await screen.rerender(<TitleRow title={560} />);
  await expect.element(join).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Side panel" })).toHaveFocus();
});
