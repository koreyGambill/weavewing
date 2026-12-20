import { EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { randomUUID } from "../../lib/utils";
import { GoalCheckStarterCue, GoalCheckStarters } from "./GoalCheckStarters";

async function activate(control: ReturnType<typeof page.getByRole>) {
  await expect.element(control).toBeVisible();
  control.element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
}

it("keeps starter preferences scoped and applies only the saved ordered steps", async () => {
  const onApply = vi.fn();
  const environmentId = EnvironmentId.make(randomUUID());
  const controls = (projectId: string, environment = environmentId) => (
    <>
      <GoalCheckStarterCue environmentId={environment} projectId={projectId} remaining={48} />
      <GoalCheckStarterCue environmentId={environment} projectId={projectId} remaining={0} />
      <GoalCheckStarters
        environmentId={environment}
        projectId={projectId}
        remaining={48}
        busy={false}
        onApply={onApply}
      />
    </>
  );
  await using screen = await render(controls("project-a"));
  screen.getByRole("button", { name: "Customize starters" }).element().focus();
  await userEvent.keyboard("{Enter}");
  const dialog = page.getByRole("dialog", { name: "Checklist starters" });
  await dialog.getByRole("textbox", { name: "Step 1 name" }).fill("Build it");
  await activate(dialog.getByRole("button", { name: "Move step 1 down" }));
  await activate(dialog.getByRole("button", { name: "Remove step 1" }));
  await activate(dialog.getByRole("button", { name: "Add step" }));
  await dialog.getByRole("textbox", { name: "Step 6 name" }).fill("Final check");
  await activate(dialog.getByRole("combobox", { name: "Step 6 kind" }));
  await expect.element(page.getByRole("option", { name: "Testing" })).toBeVisible();
  await userEvent.keyboard("t");
  await expect
    .element(page.getByRole("option", { name: "Testing" }))
    .toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(dialog.getByRole("combobox", { name: "Step 6 kind" }))
    .toHaveTextContent("Testing");
  await activate(dialog.getByRole("button", { name: "Save starters" }));
  expect(onApply).not.toHaveBeenCalled();
  await activate(screen.getByRole("button", { name: "Start with code checks" }));
  expect(onApply).toHaveBeenCalledWith([
    { title: "Build it", kind: "implementation" },
    { title: "Code review", kind: "review" },
    { title: "Documentation", kind: "docs" },
    { title: "Landing", kind: "landing" },
    { title: "Verification", kind: "verification" },
    { title: "Final check", kind: "test" },
  ]);

  await activate(screen.getByRole("button", { name: "Customize starters" }));
  dialog.getByRole("checkbox", { name: "Enable code starter" }).element().focus();
  await userEvent.keyboard(" ");
  await activate(dialog.getByRole("button", { name: "Save starters" }));
  await activate(screen.getByRole("button", { name: "Customize starters" }));
  await activate(dialog.getByRole("button", { name: "Security checks", exact: true }));
  dialog.getByRole("checkbox", { name: "Enable security starter" }).element().focus();
  await userEvent.keyboard(" ");
  await activate(dialog.getByRole("button", { name: "Save starters" }));
  const cue = screen.getByText("Start checklist", { exact: true });
  await expect.element(cue).not.toBeInTheDocument();
  const starter = screen.getByRole("button", { name: "Start with code checks" });
  await expect.element(starter).not.toBeInTheDocument();
  await screen.rerender(controls("project-b"));
  await expect.element(cue).toBeVisible();
  await expect.element(starter).toBeEnabled();
  await screen.rerender(controls("project-a", EnvironmentId.make(randomUUID())));
  await expect.element(cue).toBeVisible();
  await expect.element(starter).toBeEnabled();
  await screen.rerender(controls("project-a"));
  await expect.element(starter).not.toBeInTheDocument();
  await activate(screen.getByRole("button", { name: "Customize starters" }));
  await activate(dialog.getByRole("button", { name: "Restore defaults" }));
  await activate(dialog.getByRole("button", { name: "Save starters" }));
  await expect.element(cue).toBeVisible();
  await activate(starter);
  expect(onApply).toHaveBeenLastCalledWith(
    expect.arrayContaining([{ title: "Implementation", kind: "implementation" }]),
  );
});
