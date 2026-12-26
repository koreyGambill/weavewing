import { expect, it } from "vite-plus/test";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { findAppBarMenuItem } from "../../components/ui/menuActionItems";
import { labelHeadingMenu } from "./labelHeadingMenu";

/** Chooses one item after another, as the menu is opened anew each time. */
function choose(headings: readonly string[], ...ids: string[]) {
  let current = headings;
  const items = (): AppBarMenuItem[] =>
    labelHeadingMenu(current, ["bug", "idea", "payments"], (change) => {
      current = change(current);
    });
  for (const id of ids) {
    const item = findAppBarMenuItem(items(), id);
    if (item === undefined || item.disabled) throw new Error(`Cannot choose ${id}`);
    item.onPress();
  }
  return current;
}

it("moves a heading that no thread stands under", () => {
  // "gone" is a label no thread has any more, so the list shows no heading to hold.
  expect(choose(["bug", "gone", "payments"], "label-headings:up:gone")).toEqual([
    "gone",
    "bug",
    "payments",
  ]);
  expect(choose(["gone", "bug"], "label-headings:down:gone")).toEqual(["bug", "gone"]);
});

it("stays while saved headings are left, also once no thread has a label", () => {
  const shown = (headings: readonly string[], labels: readonly string[]) =>
    labelHeadingMenu(headings, labels, () => {}).map(({ id }) => id);
  expect(shown(["gone"], [])).toEqual(["label-headings"]);
  expect(shown([], ["bug"])).toEqual(["label-headings"]);
  expect(shown([], [])).toEqual([]);
});

it("adds and removes headings, and offers no move past either end", () => {
  expect(choose([], "label-headings:add:payments", "label-headings:add:bug")).toEqual([
    "payments",
    "bug",
  ]);
  expect(choose(["payments", "bug"], "label-headings:remove:payments")).toEqual(["bug"]);
  expect(choose(["payments"], "label-headings:all")).toEqual([]);
  expect(() => choose(["bug", "idea"], "label-headings:up:bug")).toThrow("Cannot choose");
  expect(() => choose(["bug", "idea"], "label-headings:down:idea")).toThrow("Cannot choose");
});
