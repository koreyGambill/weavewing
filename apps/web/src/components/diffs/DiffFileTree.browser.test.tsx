import { FileTree } from "@pierre/trees";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { TileAppearanceContext } from "~/hooks/tileAppearance";
import { getStandardThemeColors } from "~/themePalette";
import { render } from "../../../test/render";
import { DiffFileTree, type DiffFileTreeEntry } from "./DiffFileTree";

const FOLDERS = 300;

it("expands every folder without asking the tree about all folders for each one", async () => {
  // Two levels, so flattening empty folders cannot merge them into one.
  const entries: DiffFileTreeEntry[] = Array.from({ length: FOLDERS }, (_, index) => [
    { path: `package-${index}/a.ts`, status: "modified" as const },
    { path: `package-${index}/lib/b.ts`, status: "modified" as const },
  ]).flat();
  using getItem = vi.spyOn(FileTree.prototype, "getItem");
  await using _screen = await render(
    <div className="flex h-[600px] flex-col">
      <DiffFileTree entries={entries} onSelectFile={() => {}} ariaLabel="Changed files" />
    </div>,
  );
  const collapseAll = page.getByRole("button", { name: "Collapse all folders" });
  await expect.element(collapseAll).toBeVisible();
  await userEvent.click(collapseAll);
  const expandAll = page.getByRole("button", { name: "Expand all folders" });
  await expect.element(expandAll).toBeVisible();
  getItem.mockClear();
  await userEvent.click(expandAll);
  await expect.element(page.getByRole("button", { name: "Collapse all folders" })).toBeVisible();
  // Each of the expansions used to look up the folders again from the first one, so the lookups
  // grew with the square of the folder count (hundreds of thousands at 600 folders).
  expect(getItem.mock.calls.length).toBeLessThan(FOLDERS * 2 * 20);
});

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

function rightClick(row: HTMLElement) {
  row.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, button: 2 }),
  );
}

it("opens the entry menu for folder rows as well as file rows", async () => {
  const entries: DiffFileTreeEntry[] = [
    { path: "src/a.ts", status: "modified" },
    { path: "src/b.ts", status: "added" },
  ];
  const onEntryContextMenu = vi.fn();
  await using _screen = await render(
    <div className="flex h-[600px] flex-col">
      <DiffFileTree
        entries={entries}
        onSelectFile={() => {}}
        onEntryContextMenu={onEntryContextMenu}
        ariaLabel="Changed files"
      />
    </div>,
  );
  await vi.waitFor(() => expect(findTreeRow("src/")).not.toBeNull());
  rightClick(findTreeRow("src/")!);
  await vi.waitFor(() =>
    expect(onEntryContextMenu).toHaveBeenLastCalledWith("src", expect.any(Object)),
  );
  rightClick(findTreeRow("src/a.ts")!);
  await vi.waitFor(() =>
    expect(onEntryContextMenu).toHaveBeenLastCalledWith("src/a.ts", expect.any(Object)),
  );
});

it("takes the colors of the tile it is in, not the window's", async () => {
  await using _screen = await render(
    <TileAppearanceContext value={{ scheme: "dark", colors: getStandardThemeColors("dark") }}>
      <div className="flex h-[600px] flex-col">
        <DiffFileTree
          entries={[{ path: "a.ts", status: "added" }]}
          onSelectFile={() => {}}
          ariaLabel="Changed files"
        />
      </div>
    </TileAppearanceContext>,
  );
  await vi.waitFor(() => expect(findTreeRow("a.ts")).not.toBeNull());
  expect(getComputedStyle(findTreeRow("a.ts")!).colorScheme).toBe("dark");
});
