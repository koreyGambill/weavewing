import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { TimelineMinimap } from "./TimelineMinimap";

function turn(index: number) {
  return {
    id: `turn-${index}`,
    rowIndex: index,
    userText: `Question ${index}`,
    assistantText: `Answer ${index}`,
  };
}

async function renderMinimap(count: number) {
  return render(
    <div style={{ position: "relative", height: 400 }}>
      <TimelineMinimap
        hasPersistentGutter
        hitStripWidth={24}
        currentIndex={0}
        atEnd={false}
        items={Array.from({ length: count }, (_, index) => turn(index))}
        stripMap={new Map()}
        onWheel={() => {}}
        onSelect={() => {}}
      />
    </div>,
  );
}

it("draws nothing in the margin for a single turn", async () => {
  await using screen = await renderMinimap(1);
  expect(screen.container.querySelector("[data-minimap-strip]")).toBeNull();
});

it("draws a strip per turn once there is a turn to move between", async () => {
  await using screen = await renderMinimap(2);
  expect(screen.container.querySelectorAll("[data-minimap-strip]")).toHaveLength(2);
});
