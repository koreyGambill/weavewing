import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../test/render";
import { ViewCount } from "./ViewCount";

it("keeps a warning count amber in the More menu as on the rail", async () => {
  await using screen = await render(
    <>
      <ViewCount mark="badge" warning>
        {2}
      </ViewCount>
      <ViewCount mark={undefined} warning>
        {3}
      </ViewCount>
      <ViewCount mark={undefined}>{4}</ViewCount>
    </>,
  );
  const color = (text: string) =>
    getComputedStyle(screen.getByText(text, { exact: true }).element()).color;
  expect(color("3")).not.toBe(color("4"));
  expect(screen.getByText("2", { exact: true }).element().className).toContain("bg-warning");
});
