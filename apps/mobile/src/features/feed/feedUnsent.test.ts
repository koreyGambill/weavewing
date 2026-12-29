import { ChannelId, EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

vi.mock("../../state/use-composer-drafts", () => ({}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "id" }));

import { feedAnswerDraftKey, feedPostDraftKeys } from "./feedSending";
import { unsentFeedTexts } from "./feedUnsent";

it("finds the texts that wait in channels among all drafts", () => {
  // An environment's ID may hold colons itself.
  const environmentId = EnvironmentId.make("env:one");
  const channelId = ChannelId.make("ebfe481b-1075-488b-a572-4b88a8a15c22");
  const [title, body] = feedPostDraftKeys(environmentId, channelId);
  const answer = feedAnswerDraftKey(environmentId, channelId, 7);
  const place = { environmentId, channelId };
  expect(
    unsentFeedTexts({
      [body]: { text: "Red, if possible" },
      [title]: { text: "A new bike?" },
      [answer]: { text: "Gifts" },
      "env:one:thread-1": { text: "A message to a chat" },
    }),
  ).toEqual([
    { ...place, page: "new", text: "A new bike?\n\nRed, if possible" },
    { ...place, page: 7, text: "Gifts" },
  ]);
  expect(unsentFeedTexts({ [title]: { text: " " }, [answer]: { text: "" } })).toEqual([]);
});
