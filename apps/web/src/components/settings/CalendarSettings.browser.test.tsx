import { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { CalendarSettings } from "./CalendarSettings";

const environmentId = EnvironmentId.make("local");

vi.mock("./SettingsScopeContext", async (original) => ({
  ...(await original<typeof import("./SettingsScopeContext")>()),
  useSettingsScope: () => ({
    scope: { kind: "environment", environmentId },
    environment: {
      environmentId,
      label: "Local",
      connection: { phase: "connected" },
      serverConfig: { environment: { capabilities: { calendarSubscriptions: true } } },
    },
  }),
}));
vi.mock("./SecretSourceInput", () => ({
  SecretSourceInput: () => null,
  useSecretSources: () => [],
}));
vi.mock("../../state/calendar", () => {
  const allowed = Atom.make(true);
  const command = { permissionAtom: () => allowed };
  return {
    calendarDelete: command,
    calendarRefresh: command,
    calendarUpsert: command,
    calendarSubscriptions: () => null,
  };
});
vi.mock("../../state/query", async (original) => ({
  ...(await original<typeof import("../../state/query")>()),
  useEnvironmentQuery: () => ({ data: [], error: null, isPending: false }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => async () => undefined }));

it("names each calendar color in words and says which one is chosen", async () => {
  await using _screen = await render(<CalendarSettings adding onAddingChange={() => undefined} />);
  const colors = page.getByRole("group", { name: "Color" });
  const names = colors
    .getByRole("button")
    .elements()
    .map((button) => button.getAttribute("aria-label"));
  expect(names).toEqual(["Blue", "Green", "Amber", "Red", "Violet", "Pink", "Teal", "Gray"]);

  const teal = colors.getByRole("button", { name: "Teal" });
  await expect.element(colors.getByRole("button", { pressed: true })).toHaveAccessibleName("Blue");
  await teal.click();
  await expect.element(colors.getByRole("button", { pressed: true })).toHaveAccessibleName("Teal");
});
