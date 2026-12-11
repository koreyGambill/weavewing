import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { CARD_ID_HELP, type CardIdFacts } from "./CardIdLabel";
import { ThreadCardClosedLine, ThreadCardHeading } from "./ThreadCardShell";

const ASKED_AT = "2026-12-09T08:00:00.000Z";

it.each([
  { refLabel: "Q91", facts: { kind: "question", state: "Open" }, shows: "State: Open" },
  {
    refLabel: "G2",
    facts: { kind: "design", questionIds: ["Q4", "Q5"] },
    shows: "Questions Q4, Q5",
  },
  { refLabel: "D-1", facts: { kind: "decision", state: "Awaiting" }, shows: "State: Awaiting" },
  { refLabel: "A1", facts: { kind: "answer", state: "Answered" }, shows: "State: Answered" },
] satisfies ReadonlyArray<{ refLabel: string; facts: CardIdFacts; shows: string }>)(
  "hovering $refLabel explains its kind and shows its facts",
  async ({ refLabel, facts, shows }) => {
    await using screen = await render(
      <ThreadCardHeading
        refLabel={refLabel}
        idFacts={{ ...facts, askedAt: ASKED_AT }}
        title="A card"
        editable
      />,
    );
    await userEvent.hover(screen.getByText(refLabel, { exact: true }));
    const help = CARD_ID_HELP[facts.kind];
    await expect.element(page.getByText(help.what)).toBeVisible();
    await expect.element(page.getByText(help.answering)).toBeVisible();
    await expect
      .element(page.getByText(`${shows} · ${help.asked} `, { exact: false }))
      .toBeVisible();
  },
);

it("focusing a settled card's id explains it without expanding the card", async () => {
  const onExpand = vi.fn();
  await using screen = await render(
    <ThreadCardClosedLine
      id={undefined}
      label="Q3: Which backoff?"
      refLabel="Q3"
      idFacts={{ kind: "question", state: "Received by the agent" }}
      title="Which backoff?"
      outcome="Exponential"
      onExpand={onExpand}
    />,
  );
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByText("Q3", { exact: true })).toHaveFocus();
  await expect.element(page.getByText(CARD_ID_HELP.question.what)).toBeVisible();
  expect(onExpand).not.toHaveBeenCalled();
});

it("says how long ago a card was recorded, as the rest of the app does, not its full date", async () => {
  // Three hours after the card was recorded.
  vi.setSystemTime("2026-12-09T11:00:00.000Z");
  using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
  const recordedAt = ASKED_AT;
  await using screen = await render(
    <ThreadCardHeading
      refLabel="D-67"
      idFacts={{ kind: "decision", state: "Awaiting", askedAt: recordedAt }}
      title="A decision"
      editable
    />,
  );
  await userEvent.hover(screen.getByText("D-67", { exact: true }));
  const facts = page.getByText(/^State: Awaiting · Recorded /);
  await expect.element(facts).toBeVisible();
  expect(facts.element().textContent).toMatch(/Recorded \S+ ago$/);
  expect(facts.element().textContent).not.toContain("2026");
});
