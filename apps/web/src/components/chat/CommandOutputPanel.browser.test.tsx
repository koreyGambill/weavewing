import type { CommandOutputView } from "@weave/client-runtime/state/command-output";
import { EnvironmentId, ThreadId, TurnItemId } from "@weave/contracts";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@weave/shared/terminalOutput";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { TileAppearanceContext } from "../../hooks/tileAppearance";
import { getStandardThemeColors, type ThemeAppearance } from "../../themePalette";
import { CommandOutputPanel } from "./CommandOutputPanel";

const text = "\u001b[32mpassed\u001b[0m";
const output = Atom.make(
  AsyncResult.success({ output: { text }, running: false } as unknown as CommandOutputView),
);

it.each(["light", "dark"] as const)("colors its text for a %s tile", async (scheme) => {
  const colorIn = (appearance: ThemeAppearance) => {
    const probe = document.createElement("span");
    Object.assign(probe.style, terminalOutputSpans(text, TERMINAL_PALETTES[appearance])[0]!.style);
    return probe.style.color;
  };
  expect(colorIn("light")).not.toBe(colorIn("dark"));
  await using screen = await render(
    <TileAppearanceContext value={{ scheme, colors: getStandardThemeColors(scheme) }}>
      <CommandOutputPanel
        environmentId={EnvironmentId.make("local")}
        threadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        source={() => output as never}
      />
    </TileAppearanceContext>,
  );
  const passed = screen.getByText("passed");
  await expect.element(passed).toBeVisible();
  expect((passed.element() as HTMLElement).style.color).toBe(colorIn(scheme));
});
