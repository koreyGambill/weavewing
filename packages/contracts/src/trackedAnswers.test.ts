import { expect, it } from "vite-plus/test";

import { trackedAnswerArtifactId } from "./trackedAnswers.ts";

const id = "3f2a6c1e-8b4d-4e5f-9a7b-1c2d3e4f5a6b";

it.each([
  { more: `artifact:${id}`, expected: id },
  { more: ` artifact: ${id} `, expected: id },
  { more: id.toUpperCase(), expected: id.toUpperCase() },
  { more: "artifact:", expected: null },
  { more: "See docs/cache.md for the details.", expected: null },
  { more: `${id} explains it`, expected: null },
  { more: undefined, expected: null },
])("reads the artifact named by More $more", ({ more, expected }) => {
  expect(trackedAnswerArtifactId(more)).toBe(expected);
});
