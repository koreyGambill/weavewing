import "~/index.css";

import { NotebookTextIcon } from "lucide-react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { NoteImageGlyphs } from "./NoteImageGlyphs";

const middle = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return rect.top + rect.height / 2;
};

it("centres a chip's image glyph on the line beside its label and note glyph", async () => {
  await using screen = await render(
    // The composer's chip node view lines its children up on their baselines.
    <span className="inline-flex items-baseline text-sm">
      <ContextChip kind="question" render={<button type="button" />}>
        <ContextChipLabel>Q1 · Which checks should run</ContextChipLabel>
        <NotebookTextIcon data-testid="note-glyph" aria-hidden="true" />
      </ContextChip>
      <NoteImageGlyphs
        images={[{ id: "image-1", name: "Q1-image-1.png" }]}
        owner="Q1"
        kind="question"
        onOpen={() => {}}
      />
    </span>,
  );
  const note = screen.getByTestId("note-glyph").element();
  const image = screen.container.querySelector('[data-slot="note-image-glyphs"] svg')!;
  expect(Math.abs(middle(image) - middle(note))).toBeLessThan(0.5);
});
