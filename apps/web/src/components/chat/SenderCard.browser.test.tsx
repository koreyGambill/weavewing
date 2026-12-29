import "../../index.css";
import { OUTSIDE_PROGRAM_EVENT, UNKNOWN_SENDER_EVENT } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SenderCard } from "./SenderCard";

vi.mock("../../state/entities", () => ({ useServerConfigs: () => new Map() }));
vi.mock("../ThreadContextChip", () => ({
  ThreadContextChip: () => null,
  useMessageThreadMetadata: () => ({ shell: null, title: "", parent: null }),
}));

const outside = { kind: "system", event: OUTSIDE_PROGRAM_EVENT } as const;
const unknown = { kind: "system", event: UNKNOWN_SENDER_EVENT } as const;
const automation = { kind: "scheduled-task", title: "Tool reminder" } as const;

// A chat that shares the window, and a phone-sized one.
it.each([
  ["Program outside Weavewing", outside, 540],
  ["Program outside Weavewing", outside, 340],
  ["Unknown sender", unknown, 340],
  ["Tool reminder", automation, 540],
  ["Tool reminder", automation, 340],
])("names %s as the sender in a narrow chat", async (who, origin, width) => {
  await using _screen = await render(
    <div style={{ width }}>
      <SenderCard
        origin={origin}
        threadRef={null}
        onOpenThread={() => {}}
        text="Second timed job"
        createdAt="2026-01-01T12:00:00.000Z"
      >
        <p>Details</p>
      </SenderCard>
    </div>,
  );
  const sender = page.getByText(who, { exact: true });
  await expect.element(sender).toBeVisible();
  expect(sender.element().getBoundingClientRect().width).toBeGreaterThan(40);
  await expect.element(page.getByText("· Second timed job")).toBeVisible();
});
