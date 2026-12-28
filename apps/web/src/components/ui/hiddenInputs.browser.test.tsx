import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { Checkbox } from "./checkbox";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "./number-field";
import { Radio, RadioGroup } from "./radio-group";
import { Select, SelectTrigger, SelectValue } from "./select";
import { Switch } from "./switch";

const Choice = () => (
  <Select items={[{ value: "one", label: "One" }]} defaultValue="one">
    <SelectTrigger aria-label="Choice">
      <SelectValue />
    </SelectTrigger>
  </Select>
);
const Amount = () => (
  <NumberField defaultValue={1}>
    <NumberFieldGroup>
      <NumberFieldInput aria-label="Amount" />
    </NumberFieldGroup>
  </NumberField>
);

const ROWS = Array.from({ length: 80 }, (_, index) => index);
const LAST = ROWS.length - 1;

/** A list that scrolls by itself, as in a side panel, with nothing positioned around its rows. */
const renderList = (control: (row: number) => ReactNode, radios = false) => {
  const rows = ROWS.map((row) => (
    <label key={row} className="flex h-8 items-center gap-2">
      {control(row)}
      Option {row}
    </label>
  ));
  return render(
    <div data-testid="list" className="h-64 overflow-y-auto">
      {radios ? (
        <RadioGroup defaultValue="0" density="compact">
          {rows}
        </RadioGroup>
      ) : (
        rows
      )}
    </div>,
  );
};

const pageScroll = () => {
  const { scrollTop, scrollHeight, clientHeight } = document.scrollingElement!;
  return { scrollTop, beyondWindow: scrollHeight - clientHeight };
};

it.each(
  (
    [
      { name: "radio", control: (row: number) => <Radio value={`${row}`} /> },
      { name: "checkbox", control: () => <Checkbox /> },
      { name: "switch", control: () => <Switch /> },
    ] as const
  ).flatMap((each) => (["click", "keyboard"] as const).map((by) => ({ ...each, by }))),
)("choosing a $name at the end of a long list by $by leaves the page alone", async (c) => {
  await using screen = await renderList(c.control, c.name === "radio");
  // The page can slip and be pulled back by the control's own focus, so its last place is no proof.
  const slips = vi.fn();
  using listening = new DisposableStack();
  const onScroll = (event: Event) => event.target === document && slips();
  document.addEventListener("scroll", onScroll);
  listening.defer(() => document.removeEventListener("scroll", onScroll));
  const last = screen.getByRole(c.name, { name: `Option ${LAST}`, exact: true });
  if (c.by === "click") {
    await userEvent.click(screen.getByText(`Option ${LAST}`, { exact: true }));
  } else if (c.name === "radio") {
    screen.getByRole("radio", { name: "Option 0", exact: true }).element().focus();
    // Wraps from the first option to the last.
    await userEvent.keyboard("{ArrowUp}");
  } else {
    last.element().focus();
    await userEvent.keyboard(" ");
  }
  await expect.element(last).toBeChecked();
  expect(pageScroll().scrollTop).toBe(0);
  expect(slips).not.toHaveBeenCalled();
  const list = screen.getByTestId("list").element();
  expect(list.scrollTop).toBeGreaterThan(2_000);
});

it.each<{ name: string; control: (row: number) => ReactNode }>([
  { name: "radio", control: (row) => <Radio value={`${row}`} /> },
  { name: "checkbox", control: () => <Checkbox /> },
  { name: "named checkbox", control: () => <Checkbox name="field" /> },
  { name: "switch", control: () => <Switch /> },
  { name: "select", control: () => <Choice /> },
  { name: "number field", control: () => <Amount /> },
  { name: "file input", control: () => <input type="file" className="hidden" /> },
])("a $name at the end of a long list does not make the page taller", async (c) => {
  await using _screen = await renderList(c.control, c.name === "radio");
  expect(pageScroll()).toEqual({ scrollTop: 0, beyondWindow: 0 });
});
