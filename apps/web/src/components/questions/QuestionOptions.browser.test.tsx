import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { QuestionOptions } from "./QuestionOptions";

const question = {
  prompt: "Which database?",
  options: [
    { id: "pg", label: "Postgres", description: "" },
    { id: "lite", label: "SQLite", description: "" },
  ],
  recommendedOptionIds: [],
  multiSelect: false,
};

it("clears a single choice when its chosen option is clicked again", async () => {
  const onChoose = vi.fn();
  // router: false because the options never navigate.
  await using screen = await render(
    <QuestionOptions
      question={question}
      chosenOptionIds={["pg"]}
      disabled={false}
      onChoose={onChoose}
    />,
    { router: false },
  );
  await userEvent.click(screen.getByText("Postgres"));
  expect(onChoose).toHaveBeenLastCalledWith([]);
  await userEvent.click(screen.getByText("SQLite"));
  expect(onChoose).toHaveBeenLastCalledWith(["lite"]);
  expect(onChoose).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  "keeps a transformed scroller still when an option or its control is clicked (multiSelect: %s)",
  async (multiSelect) => {
    // The chat timeline virtualises its rows in a transformed container, so this mirrors it.
    await using screen = await render(
      <div data-testid="scroller" style={{ height: 200, overflowY: "auto" }}>
        <div style={{ transform: "translateY(0)", paddingTop: 800, paddingBottom: 800 }}>
          <QuestionOptions
            question={{ ...question, multiSelect }}
            chosenOptionIds={[]}
            disabled={false}
            onChoose={() => {}}
          />
        </div>
      </div>,
      { router: false },
    );
    const scroller = screen.getByTestId("scroller").element();
    scroller.scrollTop = 750;
    await userEvent.click(screen.getByText("SQLite"));
    expect(scroller.scrollTop).toBe(750);
    await userEvent.click(
      screen.getByRole(multiSelect ? "checkbox" : "radio", { name: "Postgres" }),
    );
    expect(scroller.scrollTop).toBe(750);
  },
);

describe("selecting an option's text", () => {
  const spoken = {
    ...question,
    options: [
      { id: "pg", label: "Postgres", description: "keeps history and scales" },
      { id: "lite", label: "SQLite", description: "needs no server at all" },
      { id: "duck", label: "DuckDB", description: "reads files quickly" },
    ],
  };
  const setup = async (multiSelect: boolean, initial: ReadonlyArray<string>) => {
    const picks: { now: ReadonlyArray<string> } = { now: initial };
    function Card() {
      const [chosen, setChosen] = useState(initial);
      return (
        <QuestionOptions
          question={{ ...spoken, multiSelect }}
          chosenOptionIds={chosen}
          disabled={false}
          onChoose={(next) => {
            picks.now = next;
            setChosen(next);
          }}
        />
      );
    }
    const screen = await render(<Card />, { router: false });
    return { screen, picks };
  };
  const selected = () => window.getSelection()?.toString() ?? "";
  const left = { sourcePosition: { x: 2, y: 8 } };

  it.each([
    [false, []],
    [false, ["duck"]],
    [true, ["duck"]],
    // The option that is dragged over is the picked one, which a click would clear.
    [false, ["pg"]],
    [true, ["pg"]],
  ])(
    "picks nothing when a drag ends in it (multiSelect: %s, picked: %j)",
    async (multi, picked) => {
      const { screen, picks } = await setup(multi, picked);
      await using _screen = screen;
      const text = screen.getByText("keeps history and scales");
      await userEvent.dragAndDrop(text, text, { ...left, targetPosition: { x: 90, y: 8 } });
      expect(selected().trim().length).toBeGreaterThan(3);
      expect(picks.now).toEqual(picked);
    },
  );

  it.each([false, true])(
    "picks nothing when a drag goes from one option into another (multiSelect: %s)",
    async (multi) => {
      const { screen, picks } = await setup(multi, ["duck"]);
      await using _screen = screen;
      await userEvent.dragAndDrop(
        screen.getByText("keeps history and scales"),
        screen.getByText("needs no server at all"),
        { ...left, targetPosition: { x: 90, y: 8 } },
      );
      expect(selected()).toContain("SQLite");
      expect(picks.now).toEqual(["duck"]);
    },
  );

  it.each([
    [false, []],
    [false, ["duck"]],
    [false, ["pg"]],
    [true, ["duck"]],
    [true, ["pg", "duck"]],
  ])(
    "leaves the choice as it was after a double or triple click (multiSelect: %s, picked: %j)",
    async (multi, picked) => {
      const { screen, picks } = await setup(multi, picked);
      await using _screen = screen;
      const text = screen.getByText("keeps history and scales");
      await userEvent.dblClick(text);
      expect(selected().trim()).not.toBe("");
      expect(picks.now).toEqual(picked);
      await userEvent.tripleClick(text);
      expect(picks.now).toEqual(picked);
      // A plain click afterwards still picks.
      await userEvent.click(screen.getByText("SQLite"));
      expect(picks.now).toContain("lite");
    },
  );

  it("leaves the choice as it was after a double click between two words", async () => {
    const { screen, picks } = await setup(false, ["duck"]);
    await using _screen = screen;
    const text = screen.getByText("keeps history and scales");
    const node = text.element().firstChild!;
    const space = document.createRange();
    space.setStart(node, 5);
    space.setEnd(node, 6);
    const gap = space.getBoundingClientRect();
    const box = text.element().getBoundingClientRect();
    await userEvent.dblClick(text, {
      position: { x: gap.x + gap.width / 2 - box.x, y: gap.y + gap.height / 2 - box.y },
    });
    expect(selected()).toBe(" ");
    expect(picks.now).toEqual(["duck"]);
  });

  it("clears the chosen option when its text is clicked again", async () => {
    const { screen, picks } = await setup(false, []);
    await using _screen = screen;
    await userEvent.click(screen.getByText("Postgres"));
    expect(picks.now).toEqual(["pg"]);
    await userEvent.click(screen.getByText("Postgres"));
    expect(picks.now).toEqual([]);
    expect(screen.getByRole("radio", { checked: true }).query()).toBeNull();
  });
});
