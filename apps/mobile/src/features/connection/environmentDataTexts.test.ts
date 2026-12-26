import { expect, it } from "vite-plus/test";

import { deleteSavedDataText, removeEnvironmentText } from "./environmentDataTexts";

it.each([
  [{ drafts: 0, queued: 0 }, null, null],
  [
    { drafts: 1, queued: 0 },
    "deletes 1 unsent draft for",
    "Your 1 unsent draft stays unless you delete it too.",
  ],
  [
    { drafts: 0, queued: 2 },
    "deletes 2 queued messages for",
    "Your 2 queued messages stay unless you delete them too.",
  ],
  [
    { drafts: 2, queued: 1 },
    "deletes 2 unsent drafts and 1 queued message for",
    "Your 2 unsent drafts and 1 queued message stay unless you delete them too.",
  ],
  [
    null,
    "deletes any unsent drafts and queued messages for",
    "Your unsent drafts and queued messages stay unless you delete them too.",
  ],
] as const)("says what %j costs before it goes", (unsent, lost, kept) => {
  const remove = removeEnvironmentText("Office", unsent);
  const deleted = deleteSavedDataText(1, unsent);
  if (lost === null) expect(remove).not.toContain("permanently");
  else expect(remove).toContain(lost);
  expect(deleted).toContain("saved list of 1 thread,");
  if (kept === null) expect(deleted).not.toContain("Your");
  else expect(deleted).toContain(kept);
});
