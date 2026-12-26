import { EnvironmentId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../../test/render";
import { DeleteSavedDataAction } from "./DeleteSavedDataAction";

const OFFICE = EnvironmentId.make("office");
const state = vi.hoisted(() => ({
  deleteSavedData: vi.fn(),
  toast: vi.fn(),
  // As in the desktop app, which has a built-in browser.
  previewBridge: {},
  saved: { threads: 2, unsent: { drafts: 0, queued: 0, reviews: 0 }, any: true },
}));

// Whole replacements: the originals import each other, so loading them from a mock never settles.
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => state.deleteSavedData }));
vi.mock("~/connection/catalog", () => ({ environmentCatalog: { deleteSavedData: null } }));
vi.mock("~/environments/useSavedServerData", () => ({
  useSavedServerData: () => ({
    readSaved: async () => state.saved,
    reviewsToClear: () => () => undefined,
  }),
}));
vi.mock("~/state/shell", () => {
  // One atom for every render, as the real family returns.
  const none = Atom.make({ snapshot: Option.none() });
  return { environmentShell: { stateValueAtom: () => none } };
});
vi.mock("../../preview/previewBridge", () => state);
vi.mock("../../ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: state.toast },
}));

const keep = (drafts: number, threads = 2, reviews = 0) => {
  state.saved = { threads, unsent: { drafts, queued: 0, reviews }, any: true };
};
function setup(drafts = 0) {
  state.deleteSavedData.mockReset().mockResolvedValue({ _tag: "Success", value: [] });
  state.toast.mockReset();
  keep(drafts);
  return render(<DeleteSavedDataAction environmentId={OFFICE} label="Office" />);
}
const openDialog = () => userEvent.click(page.getByRole("button", { name: "Delete saved data" }));
const confirm = () => userEvent.click(page.getByRole("button", { name: "Delete", exact: true }));

it("says what goes, and keeps drafts and sign-ins unless they are ticked", async () => {
  await using _screen = await setup(1);
  await openDialog();
  await expect
    .element(page.getByText("the saved list of 2 threads", { exact: false }))
    .toBeVisible();
  expect(state.deleteSavedData).not.toHaveBeenCalled();
  await confirm();
  expect(state.deleteSavedData).toHaveBeenLastCalledWith({
    environmentId: OFFICE,
    kept: { unsent: true, browserSignIns: true },
  });

  await openDialog();
  await userEvent.click(page.getByText("Also delete 1 unsent draft"));
  await userEvent.click(page.getByText("Also delete its sign-ins in the built-in browser"));
  await confirm();
  expect(state.deleteSavedData).toHaveBeenLastCalledWith({
    environmentId: OFFICE,
    kept: { unsent: false, browserSignIns: false },
  });
});

it("forgets a tick when the dialog is cancelled", async () => {
  await using _screen = await setup(1);
  await openDialog();
  await userEvent.click(page.getByText("Also delete 1 unsent draft"));
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));
  await openDialog();
  await expect
    .element(page.getByRole("checkbox", { name: "Also delete 1 unsent draft" }))
    .not.toBeChecked();
  expect(state.deleteSavedData).not.toHaveBeenCalled();
});

it("reports a failure", async () => {
  await using _screen = await setup();
  state.deleteSavedData.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new Error("Disk is full.")),
  });
  await openDialog();
  await confirm();
  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not delete everything",
        description: "Disk is full.",
      }),
    ),
  );
});

it("says what could not be deleted", async () => {
  await using _screen = await setup();
  state.deleteSavedData.mockResolvedValue({
    _tag: "Success",
    value: ["saved threads", "sign-ins in the built-in browser"],
  });
  await openDialog();
  await confirm();
  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not delete everything",
        description:
          "Still on this device: saved threads and sign-ins in the built-in browser. Try again.",
      }),
    ),
  );
});

it("shows new numbers instead of deleting when they went up", async () => {
  await using _screen = await setup(1);
  await openDialog();
  await expect.element(page.getByText("Also delete 1 unsent draft")).toBeVisible();
  keep(2, 3, 1);
  await confirm();
  await expect.element(page.getByText("These are the new numbers", { exact: false })).toBeVisible();
  await expect
    .element(page.getByText("Also delete 2 unsent drafts and 1 unsent review"))
    .toBeVisible();
  expect(state.deleteSavedData).not.toHaveBeenCalled();
  await confirm();
  expect(state.deleteSavedData).toHaveBeenCalledTimes(1);
});
