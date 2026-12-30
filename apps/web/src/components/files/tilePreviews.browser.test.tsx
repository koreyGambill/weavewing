import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { TileAppearanceContext } from "~/hooks/tileAppearance";
import { getStandardThemeColors, type ThemeAppearance } from "~/themePalette";
import { render, stubGlobal } from "../../../test/render";
import DocumentPages from "./DocumentPages";
import FontViewer from "./FontViewer";

const inTile = (scheme: ThemeAppearance, preview: React.ReactNode) => (
  <TileAppearanceContext value={{ scheme, colors: getStandardThemeColors(scheme) }}>
    {preview}
  </TileAppearanceContext>
);
const pageOf = (container: Element) => container.querySelector("iframe")?.srcdoc ?? "";
const OTHER = { light: "dark", dark: "light" } as const;

async function expectTileColors(preview: React.ReactNode) {
  await using screen = await render(inTile("dark", preview));
  for (const scheme of ["dark", "light"] as const) {
    await screen.rerender(inTile(scheme, preview));
    const { canvas, text } = getStandardThemeColors(scheme);
    await vi.waitFor(() => {
      const page = pageOf(screen.container);
      expect(page).toContain(`background:${canvas}`);
      expect(page).toContain(`color:${text}`);
      expect(page).toContain(`color-scheme:${scheme}`);
      expect(page).not.toContain(`color-scheme:${OTHER[scheme]}`);
    });
  }
}

it("draws a document in the colors of its tile, also when they change", () =>
  expectTileColors(<DocumentPages name="notes.rtf" html="<p>Notes</p>" />));

it("draws a font preview in the colors of its tile, also when they change", async () => {
  using _font = stubGlobal(
    "FontFace",
    class {
      load = () => Promise.resolve(this);
    },
  );
  using _fetch = stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
  await expectTileColors(<FontViewer name="Sample.ttf" src="/Sample.ttf" />);
});
