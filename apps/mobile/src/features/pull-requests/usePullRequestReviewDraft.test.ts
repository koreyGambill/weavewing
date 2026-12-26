import { EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

const file = vi.hoisted(() => ({ text: "", exists: true }));
vi.mock("react-native", () => ({ AppState: { addEventListener: vi.fn() } }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "documents" },
  Directory: class {
    create() {}
  },
  File: class {
    exists = file.exists;
    text = async () => file.text;
  },
}));
vi.mock("../../lib/atomic-file", () => ({
  writeFileAtomically: async (_file: unknown, text: string) => {
    file.text = text;
  },
}));

import { pullRequestReviewKey } from "./pullRequestReviewDrafts";
import {
  clearPullRequestReviewDrafts,
  countPullRequestReviewDrafts,
} from "./usePullRequestReviewDraft";

const [office, home] = [EnvironmentId.make("office"), EnvironmentId.make("home")];
const key = (environmentId: EnvironmentId, number: number) =>
  pullRequestReviewKey({
    environmentId,
    projectId: "app",
    repository: "acme/app",
    number,
  } as never);

it("counts one server's unsent reviews and deletes them from the stored file", async () => {
  const review = (summary: string) => ({ summary, comment: "", comments: [] });
  file.text = JSON.stringify({
    version: 1,
    drafts: {
      [key(office, 1)]: review("office words"),
      [key(office, 2)]: review(""),
      [key(home, 1)]: review("home words"),
    },
  });
  expect(await countPullRequestReviewDrafts(office)).toBe(1);

  await clearPullRequestReviewDrafts(office);

  expect(file.text).not.toContain("office");
  expect(file.text).toContain("home words");
  expect(await countPullRequestReviewDrafts(office)).toBe(0);
  expect(await countPullRequestReviewDrafts(home)).toBe(1);
});
