import { ProviderDriverKind } from "@weave/contracts";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { providerClients } from "./providerDriverMeta";
import { ProviderSettingsForm } from "./ProviderSettingsForm";

function ClaudeForm() {
  const [value, setValue] = useState<Record<string, unknown> | undefined>(undefined);
  return (
    <ProviderSettingsForm
      definition={providerClients.get(ProviderDriverKind.make("claudeAgent"))!}
      value={value}
      idPrefix="claude"
      variant="dialog"
      onChange={setValue}
    />
  );
}

it("starts with every built-in tool unticked and keeps focus on the actions after using them", async () => {
  await using screen = await render(<ClaudeForm />);
  const recommended = screen.getByRole("button", { name: "Recommended" });
  const artifactsOnly = screen.getByRole("button", { name: "Artifact tools only" });
  const allTools = screen.getByRole("button", { name: "All tools" });
  const task = screen.getByRole("checkbox", { name: "Task (Agent)" });
  const artifact = screen.getByRole("checkbox", { name: "Artifact" });

  await expect
    .element(task)
    .toHaveAccessibleDescription("Run Claude's own subagents About 3,300 tokens, an estimate");
  await expect.element(task).not.toBeChecked();
  await expect.element(artifact).not.toBeChecked();
  await expect.element(recommended).toHaveAttribute("aria-disabled", "true");

  (artifactsOnly.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(artifact).toBeChecked();
  await expect.element(task).not.toBeChecked();
  await expect.element(artifactsOnly).toHaveAttribute("aria-disabled", "true");
  expect(document.activeElement).toBe(artifactsOnly.element());

  (allTools.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(task).toBeChecked();
  await expect.element(allTools).toHaveAttribute("aria-disabled", "true");
  expect(document.activeElement).toBe(allTools.element());

  await userEvent.click(recommended);
  await expect.element(task).not.toBeChecked();
  await expect.element(artifact).not.toBeChecked();
  await expect.element(recommended).toHaveAttribute("aria-disabled", "true");
});

it("explains an applied preset on hover", async () => {
  await using screen = await render(<ClaudeForm />);
  const recommended = screen.getByRole("button", { name: "Recommended" });

  await expect.element(recommended).toHaveAttribute("aria-disabled", "true");
  await userEvent.hover(recommended);
  await expect.element(page.getByText("Already applied")).toBeVisible();
});

it("saves a ticked tool as kept and an unticked one as left out", async () => {
  const saved: Array<unknown> = [];
  function RecordingForm() {
    const [value, setValue] = useState<Record<string, unknown> | undefined>(undefined);
    return (
      <ProviderSettingsForm
        definition={providerClients.get(ProviderDriverKind.make("claudeAgent"))!}
        value={value}
        idPrefix="claude"
        variant="dialog"
        onChange={(next) => {
          saved.push(next);
          setValue(next);
        }}
      />
    );
  }
  await using screen = await render(<RecordingForm />);
  const task = screen.getByRole("checkbox", { name: "Task (Agent)" });
  (task.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(task).toBeChecked();
  expect(saved.at(-1)).toEqual({
    omittedBuiltinTools: [
      "Artifact",
      "ArtifactData",
      "ArtifactComments",
      "Workflow",
      "ScheduleWakeup",
      "ReportFindings",
      "AskUserQuestion",
      "PushNotification",
      "CronCreate",
      "CronDelete",
      "CronList",
      "RemoteTrigger",
      "EnterWorktree",
      "ExitWorktree",
      "SendMessage",
      "ListAgents",
    ],
  });
  await userEvent.keyboard(" ");
  await expect.element(task).not.toBeChecked();
  expect(saved.at(-1)).toEqual({
    omittedBuiltinTools: [
      "Artifact",
      "ArtifactData",
      "ArtifactComments",
      "Task",
      "Workflow",
      "ScheduleWakeup",
      "ReportFindings",
      "AskUserQuestion",
      "PushNotification",
      "CronCreate",
      "CronDelete",
      "CronList",
      "RemoteTrigger",
      "EnterWorktree",
      "ExitWorktree",
      "SendMessage",
      "ListAgents",
    ],
  });
});

it("shows the claude.ai connectors default, Off, for a value an older version saved", async () => {
  function SavedForm() {
    const [value, setValue] = useState<Record<string, unknown> | undefined>({
      claudeAiConnectors: "inherit",
    });
    return (
      <ProviderSettingsForm
        definition={providerClients.get(ProviderDriverKind.make("claudeAgent"))!}
        value={value}
        idPrefix="claude"
        variant="dialog"
        onChange={setValue}
      />
    );
  }
  await using screen = await render(<SavedForm />);
  await expect
    .element(screen.getByRole("combobox", { name: "claude.ai connectors in new threads" }))
    .toHaveTextContent("Off");
});

it("shows a select's unsupported stored value unless its schema reads it as the default", async () => {
  function AntigravityForm() {
    const [value, setValue] = useState<Record<string, unknown> | undefined>({
      authMethod: "fixture-unsupported",
    });
    return (
      <ProviderSettingsForm
        definition={providerClients.get(ProviderDriverKind.make("antigravity"))!}
        value={value}
        idPrefix="antigravity"
        variant="dialog"
        onChange={setValue}
      />
    );
  }
  await using screen = await render(<AntigravityForm />);
  await expect
    .element(screen.getByRole("combobox", { name: "Sign-in method" }))
    .toHaveTextContent("fixture-unsupported");
});

function SettingsPageForm({ driver }: { readonly driver: string }) {
  const [value, setValue] = useState<Record<string, unknown> | undefined>(undefined);
  return (
    <ProviderSettingsForm
      definition={providerClients.get(ProviderDriverKind.make(driver))!}
      value={value}
      idPrefix={driver}
      variant="settings"
      onChange={setValue}
    />
  );
}

it.each([
  {
    driver: "codex",
    role: "switch",
    name: "Let Codex run its own subagents",
    explains: "On lets Codex start its own subagents inside a turn.",
    recommended: "Recommended: Off",
    why: "Delegated agents are separate threads",
  },
  {
    driver: "claudeAgent",
    role: "combobox",
    name: "claude.ai connectors in new threads",
    explains: "Whether new threads load the connectors on your Claude account.",
    recommended: "Recommended: Off",
    why: "about 3,200 tokens",
  },
] as const)(
  "explains the $name setting, recommends a value and opens its tradeoffs under Why",
  async ({ driver, role, name, explains, recommended, why }) => {
    await page.viewport(1280, 800);
    await using screen = await render(<SettingsPageForm driver={driver} />);
    const field = screen.getByRole(role, { name });
    await expect.element(field).toHaveAccessibleDescription(expect.stringContaining(explains));
    await expect.element(field).toHaveAccessibleDescription(expect.stringContaining(recommended));

    const descriptionId = (field.element() as HTMLElement).getAttribute("aria-describedby")!;
    const help = document.getElementById(descriptionId)!;
    const whyButton = help.querySelector("button")!;
    expect(whyButton.textContent).toBe("Why");
    expect(whyButton.getAttribute("aria-expanded")).toBe("false");
    expect(help.textContent).not.toContain(why);
    // A disclosure, not plain text: it carries a chevron before it is hovered.
    expect(whyButton.querySelector("svg")).not.toBeNull();
    const row = field.element().closest<HTMLElement>('[data-slot="settings-row"]')!;
    const controlOffset = () =>
      field.element().getBoundingClientRect().top - row.getBoundingClientRect().top;
    const controlTop = controlOffset();

    await userEvent.click(whyButton);
    await expect.element(whyButton).toHaveAttribute("aria-expanded", "true");
    // The control stays where it was, rather than recentring on the taller row.
    expect(controlOffset()).toBe(controlTop);
    expect(
      document.getElementById(whyButton.getAttribute("aria-controls")!)?.textContent,
    ).toContain(why);
  },
);
