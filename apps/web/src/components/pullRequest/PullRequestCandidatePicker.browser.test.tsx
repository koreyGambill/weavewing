import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PullRequestCandidatePicker } from "./PullRequestCandidatePicker";

function LabelPicker() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  return (
    <PullRequestCandidatePicker
      icon={null}
      label="Add label"
      allowed
      disabledReason=""
      open={open}
      onOpenChange={setOpen}
      query={query}
      onQueryChange={setQuery}
      searchLabel="Search labels"
      isPending={false}
      error={null}
      candidates={["bug", "docs"].filter((name) => name.includes(query))}
      emptyLabel="No labels"
      noMatchLabel="No match"
      errorLabel="Failed"
      truncated={false}
      truncatedLabel=""
      candidateKey={(name) => name}
      disabled={false}
      onSelect={() => {}}
    >
      {(name) => name}
    </PullRequestCandidatePicker>
  );
}

it("starts an empty search each time it opens", async () => {
  await using screen = await render(<LabelPicker />);
  const trigger = screen.getByRole("combobox", { name: "Add label" });
  const search = page.getByPlaceholder("Search labels");
  await trigger.click();
  await search.fill("bug");
  await expect.element(page.getByRole("option", { name: "docs" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();

  await trigger.click();

  await expect.element(search).toHaveValue("");
  await expect.element(page.getByRole("option", { name: "docs" })).toBeVisible();
});
