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
  saved: true,
  drafts: 0,
}));

// Whole replacements: the originals import each other, so loading them from a mock never settles.
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => state.deleteSavedData }));
vi.mock("~/connection/catalog", () => ({ environmentCatalog: { deleteSavedData: null } }));
vi.mock("~/composerDraftStore", () => ({ countUnsentDrafts: () => state.drafts }));
vi.mock("~/state/shell", () => {
  // One atom for every render, as the real family returns.
  const none = Atom.make({ snapshot: Option.none() });
  const saved = Atom.make({ snapshot: Option.some({ threads: [{}, {}] }) });
  return { environmentShell: { stateValueAtom: () => (state.saved ? saved : none) } };
});
// As in the desktop app, which has a built-in browser.
vi.mock("../../preview/previewBridge", () => ({ previewBridge: {} }));
vi.mock("../../ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: state.toast },
}));

function setup({ saved = true, drafts = 0 } = {}) {
  state.deleteSavedData.mockReset().mockResolvedValue({ _tag: "Success" });
  Object.assign(state, { saved, drafts });
  return render(<DeleteSavedDataAction environmentId={OFFICE} label="Office" />);
}
const openDialog = () =>
  userEvent.click(page.getByRole("button", { name: "Delete this computer’s data" }));
const confirm = () => userEvent.click(page.getByRole("button", { name: "Delete", exact: true }));

it("says what goes, and keeps drafts and sign-ins unless they are ticked", async () => {
  await using _screen = await setup({ drafts: 1 });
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
  await using _screen = await setup({ drafts: 1 });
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
      expect.objectContaining({ title: "Could not delete it", description: "Disk is full." }),
    ),
  );
});

it("offers nothing when nothing is saved", async () => {
  await using _screen = await setup({ saved: false });
  await expect.element(page.getByRole("button")).not.toBeInTheDocument();
});
