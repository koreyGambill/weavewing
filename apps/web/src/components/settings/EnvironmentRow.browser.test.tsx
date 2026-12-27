import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { Button } from "../ui/button";
import { EnvironmentRow } from "./EnvironmentRow";

it("puts a row's buttons below its text only where both do not fit", async () => {
  const Host = ({ width, buttons }: { width: number; buttons: readonly string[] }) => (
    <div style={{ width }}>
      <EnvironmentRow
        kind="linux"
        label="alex-desktop"
        subtitle="Offline"
        below={<p>This device's access to alex-desktop was removed</p>}
      >
        {buttons.map((name) => (
          <Button key={name} size="xs" variant="outline">
            {name}
          </Button>
        ))}
      </EnvironmentRow>
    </div>
  );
  const many = ["Pair again", "Update", "More"];
  await using screen = await render(<Host width={280} buttons={many} />);
  const text = page.getByText(/^This device's access/);
  const button = (name: string) => page.getByRole("button", { name }).element();
  await expect.element(text).toBeVisible();
  const box = (element: Element) => element.getBoundingClientRect();
  expect(box(text.element()).width).toBeGreaterThan(190);
  expect(box(button("Pair again")).top).toBeGreaterThanOrEqual(box(text.element()).bottom);

  await screen.rerender(<Host width={280} buttons={["On"]} />);
  expect(box(button("On")).left).toBeGreaterThanOrEqual(box(text.element()).right);
  await screen.rerender(<Host width={700} buttons={many} />);
  expect(box(button("Pair again")).left).toBeGreaterThanOrEqual(box(text.element()).right);
});
