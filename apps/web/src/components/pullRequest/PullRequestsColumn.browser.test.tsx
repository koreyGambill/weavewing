import { createRef } from "react";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { PullRequestsColumn } from "./PullRequestsColumn";

it("keeps pull request search inside the host focus area", async () => {
  await using screen = await render(
    <section data-workspace-area="tools">
      <PullRequestsColumn
        refreshing={false}
        onRefresh={() => {}}
        searchInput={<input aria-label="Search" />}
        sortMenu={null}
        filtersMenu={null}
        maximizedAway={false}
        listBody={null}
        scrollRef={createRef<HTMLDivElement>()}
      />
    </section>,
    { router: false },
  );
  const input = screen.getByRole("textbox", { name: "Search" }).element();
  expect(input.closest("[data-workspace-area]")?.getAttribute("data-workspace-area")).toBe("tools");
});
