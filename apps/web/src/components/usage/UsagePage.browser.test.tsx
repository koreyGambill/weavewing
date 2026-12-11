import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { UsageTool } from "./UsagePage";

it("keeps the header pickers' labels whole at a docked panel's width", async () => {
  await page.viewport(1440, 900);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <div style={{ width: 360, height: 600, display: "flex" }}>
        <UsageTool />
      </div>
    </AppAtomRegistryProvider>,
  );
  for (const label of ["All environments", "All providers"]) {
    const text = screen.getByText(label, { exact: true });
    await expect.element(text).toBeVisible();
    // Not cut to an ellipsis: the label's full text fits in its box.
    expect(text.element().scrollWidth, label).toBeLessThanOrEqual(text.element().clientWidth);
  }
});
