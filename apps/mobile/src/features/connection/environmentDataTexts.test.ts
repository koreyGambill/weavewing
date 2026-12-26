import { expect, it } from "vite-plus/test";

import { deleteSavedDataText, removeEnvironmentText } from "./environmentDataTexts";

it.each([
  [{ drafts: 0, queued: 0, reviews: 0 }, null, null],
  [
    { drafts: 1, queued: 0, reviews: 0 },
    "deletes 1 unsent draft for Office",
    "Your 1 unsent draft stays unless you delete it too.",
  ],
  [
    { drafts: 0, queued: 2, reviews: 0 },
    "deletes 2 queued messages for Office",
    "Your 2 queued messages stay unless you delete them too.",
  ],
  [
    { drafts: 2, queued: 1, reviews: 1 },
    "deletes 2 unsent drafts, 1 queued message and 1 unsent review for Office",
    "Your 2 unsent drafts, 1 queued message and 1 unsent review stay unless you delete them too.",
  ],
  [
    null,
    "deletes any unsent drafts, queued messages and reviews for Office",
    "Any unsent drafts, queued messages and reviews stay unless you delete them too.",
  ],
])("says what %j costs before it goes", (unsent, lost, kept) => {
  const remove = removeEnvironmentText("Office", { threads: 3, unsent });
  const deleted = deleteSavedDataText({ threads: 1, unsent });
  expect(remove).toContain("saved copies of 3 threads");
  if (lost === null) expect(remove).not.toContain("permanently");
  else expect(remove).toContain(lost);
  expect(deleted).toContain("saved list of 1 thread,");
  if (kept === null) expect(deleted).not.toContain("unless");
  else expect(deleted).toContain(kept);
});

it("says so when the numbers went up while the dialog was open", () => {
  const counts = { threads: 1, unsent: null };
  expect(removeEnvironmentText("Office", counts, true)).toContain("These are the new numbers.");
  expect(deleteSavedDataText(counts, true)).toContain("These are the new numbers.");
});
