import {
  EnvironmentId,
  GroupId,
  GroupTrackerLinkId,
  type Group,
  type GroupTrackerLink,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { InitiativeTrackerLinks } from "./InitiativeTrackerLinks";

const mutation = vi.hoisted(() => ({ allowed: true }));
vi.mock(import("./state"), async (original) => ({
  ...(await original()),
  useGoalMutation: () => ({
    allowed: mutation.allowed,
    pending: false,
    error: null,
    change: async () => true,
    clearError: vi.fn(),
  }),
}));

const timestamp = "2026-01-01T00:00:00.000Z";
const link = (id: string, key: string, url?: string): GroupTrackerLink => ({
  id: GroupTrackerLinkId.make(id),
  tracker: "bitwing",
  target: "ticket",
  key,
  ...(url ? { url } : {}),
  createdAt: timestamp,
  updatedAt: timestamp,
});

it.each([true, false])("names each link's tracker beside its key, editable %s", async (allowed) => {
  mutation.allowed = allowed;
  const initiative = {
    id: GroupId.make("7e55ef0d-0180-4ab8-a104-29d9aaf6db8e"),
    trackerLinks: [
      link("5a0f2c43-1b8e-4f6a-9d2c-7e1b3a4c5d60", "BW-4255"),
      link("6b1e3d54-2c9f-4a7b-8e3d-8f2c4b5d6e71", "BW-7", "https://example.com/BW-7"),
    ],
  } as Partial<Group> as Group;
  await using screen = await render(
    <InitiativeTrackerLinks environmentId={EnvironmentId.make("local")} initiative={initiative} />,
  );
  await expect.element(screen.getByRole("list")).toBeVisible();
  const remove = allowed ? "Remove" : "";
  expect(
    screen
      .getByRole("listitem")
      .elements()
      .map((item) => item.textContent),
  ).toEqual([`bitwingBW-4255${remove}`, `bitwingBW-7${remove}`]);
  await expect
    .element(screen.getByRole("link", { name: "BW-7" }))
    .toHaveAttribute("href", "https://example.com/BW-7");
});
