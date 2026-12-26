import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import SideChatPane from "./SideChatPane";

const ENV = "env-1" as EnvironmentId;
const PARENT = ThreadId.make("parent");
const SIDE = ThreadId.make("side");

vi.mock(import("../ChatView"), () => ({ default: () => null }));
vi.mock(import("./useSideChatSource"), () => ({
  useSideChatSource: () => ({ label: "Jump to source", open: () => {} }),
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: ((ref: { threadId: string } | null) =>
    ref === null
      ? null
      : ref.threadId === "side"
        ? {
            title: "Late billing hold: close the mid-heartbeat gap",
            source: {
              lineage: { sideChat: true, parentThreadId: "parent" },
              latestUserMessageAt: "2026-12-09T10:00:00.000Z",
            },
          }
        : { title: "Late billing hold", source: { lineage: {} } }) as never,
  useQuietThreadProjection: ((ref: { threadId: string } | null) =>
    ref?.threadId === "side"
      ? {
          projection: {
            runs: [],
            contextTransfers: [
              {
                type: "fork",
                targetThreadId: "side",
                forkHistoryPolicy: "automatic",
                status: "pending",
              },
            ],
          },
        }
      : null) as never,
}));

it("keeps every side chat bar control inside a 320 px pane", async () => {
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(
    <SideChatPane
      hostRef={scopeThreadRef(ENV, PARENT)}
      threadId={SIDE}
      parentPanel={{ hostRef: scopeThreadRef(ENV, PARENT) } as never}
      onClose={() => {}}
    />,
    { container },
  );
  const bringBack = screen.getByRole("button", { name: /^Bring back/ });
  await expect.element(bringBack).toBeVisible();
  await expect.element(screen.getByText("Context selected on first message")).toBeVisible();
  const pane = container.getBoundingClientRect();
  for (const control of [
    bringBack,
    screen.getByRole("button", { name: "Jump to source" }),
    screen.getByRole("button", { name: "Delete side chat" }),
    screen.getByRole("button", { name: "Close side chat" }),
    screen.getByText("Context selected on first message"),
  ]) {
    const box = control.element().getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(pane.left);
    expect(box.right).toBeLessThanOrEqual(pane.right);
  }
  // Whatever wraps, delete and close stay side by side.
  const top = (name: string) =>
    screen.getByRole("button", { name }).element().getBoundingClientRect().top;
  for (let width = 260; width <= 520; width += 4) {
    container.style.width = `${width}px`;
    expect(top("Close side chat"), `${width}px`).toBe(top("Delete side chat"));
  }
  container.style.width = "320px";
  // The title keeps room to read rather than shrinking to nothing.
  expect(screen.getByText(/^Late billing hold: close/).element().clientWidth).toBeGreaterThan(80);
});
