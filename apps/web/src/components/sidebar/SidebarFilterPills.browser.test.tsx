import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";

import { SidebarFilterPills } from "./SidebarFilterPills";

it("keeps to one line, and counts the filters that do not fit", async () => {
  const onMore = vi.fn();
  const filters = ["first project", "second project", "third project"].map((name) => ({
    kind: "Project",
    name,
    onClear: vi.fn(),
  }));
  const pills = (width: number) => (
    <div style={{ width }}>
      <SidebarFilterPills filters={filters} onMore={onMore} focusRef={{ current: null }} />
    </div>
  );
  await using screen = await render(pills(200));
  const line = page.getByRole("group", { name: "Filters that are on" });
  const more = page.getByRole("button", { name: "2 more filters on, show all" });
  await userEvent.click(more);
  expect(onMore).toHaveBeenCalledOnce();
  const first = line.getByRole("button", { name: "Clear project filter first project" });
  expect(line.element().clientHeight).toBe(first.element().getBoundingClientRect().height);
  // Tab must not reach a pill that is out of sight.
  (first.element() as HTMLElement).focus();
  await userEvent.tab();
  await expect.element(more).toHaveFocus();

  await screen.rerender(
    <div style={{ width: 200 }}>
      <SidebarFilterPills
        filters={filters.slice(0, 2)}
        onMore={onMore}
        focusRef={{ current: null }}
      />
    </div>,
  );
  await expect
    .element(page.getByRole("button", { name: "1 more filter on, show all" }))
    .toBeVisible();

  await screen.rerender(pills(600));
  await expect.element(more).not.toBeInTheDocument();
  await userEvent.click(line.getByRole("button", { name: "Clear project filter third project" }));
  expect(filters[2]?.onClear).toHaveBeenCalledOnce();
});
