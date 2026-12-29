import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  PROMPT_SECTION_MAX_BYTES,
  type PromptSectionEdits,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  edits: {} as object,
  update: vi.fn(),
  lockedSettings: [] as string[],
}));

vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: (_id: unknown, select: (settings: unknown) => unknown) =>
    select({ ...DEFAULT_SERVER_SETTINGS, promptSectionEdits: state.edits }),
  useUpdateEnvironmentSettings: () => state.update,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

vi.mock(import("../../state/managedPolicy"), async (original) => ({
  ...(await original()),
  useManagedPolicy: () => ({ organization: "Example Corp", lockedSettings: state.lockedSettings }),
}));

import { PromptSectionRows } from "./PromptSectionRows";

const setup = (edits: PromptSectionEdits, computer = "laptop", locked: string[] = []) => {
  state.lockedSettings = locked;
  state.edits = edits;
  state.update.mockReset();
  return render(
    <PromptSectionRows
      environmentId={EnvironmentId.make(computer)}
      sections={[
        { id: "questions", suggestion: "- Ask each decision once.", revision: "r2" },
        { id: "trackedAnswers", suggestion: "- Answer once you know.", revision: "a1" },
      ]}
      onSaved={() => {}}
    />,
  );
};
const row = (name: string) => page.getByRole("listitem", { name });

it("keeps the draft until the save arrives and refuses one over the limit", async () => {
  await using _screen = await setup({});
  const questions = row("Questions");
  await userEvent.click(questions.getByRole("button", { name: "Edit" }));
  const text = questions.getByRole("textbox", { name: "Your text for Questions" });
  await expect.element(text).toHaveValue("- Ask each decision once.");

  await text.fill("x".repeat(PROMPT_SECTION_MAX_BYTES + 1));
  await expect.element(questions.getByRole("button", { name: "Save" })).toBeDisabled();

  await text.fill("- Ask me twice.");
  await userEvent.click(questions.getByRole("button", { name: "Save" }));
  const [patch, options] = state.update.mock.lastCall!;
  expect(patch).toEqual({
    promptSectionEdits: {
      questions: { text: "- Ask me twice.", basedOn: "- Ask each decision once." },
    },
  });
  await expect.element(text).toHaveValue("- Ask me twice.");
  options.onSaved();
  await expect.element(text).not.toBeInTheDocument();
});

it("compares both ways and keeps mine over today's suggestion only", async () => {
  const edit = { text: "- Ask me twice.", basedOn: "- Ask every decision once." };
  await using _screen = await setup({ questions: edit });
  const questions = row("Questions");
  await expect.element(questions.getByText("The suggestion has changed")).toBeVisible();
  await expect
    .element(row("Tracked answers").getByText("The suggestion has changed"))
    .not.toBeInTheDocument();

  await userEvent.click(questions.getByRole("button", { name: "Compare" }));
  await expect.element(questions.getByText("- Ask me twice.")).toBeVisible();
  await userEvent.click(questions.getByRole("button", { name: "What changed since you edited" }));
  await expect.element(questions.getByText("- Ask every decision once.")).toBeVisible();
  await expect.element(questions.getByText("- Ask me twice.")).not.toBeInTheDocument();

  await userEvent.click(questions.getByRole("button", { name: "Keep mine" }));
  expect(state.update.mock.lastCall![0]).toEqual({
    promptSectionEdits: { questions: { ...edit, keptOver: "r2" } },
  });
});

it("says what an emptied section loses and offers the way back beside it", async () => {
  await using _screen = await setup({ questions: { text: "" } });
  const questions = row("Questions");
  await expect.element(questions.getByText(/ask the same thing twice/)).toBeVisible();
  await userEvent.click(questions.getByRole("button", { name: "Back to the suggestion" }));
  expect(state.update.mock.lastCall![0]).toEqual({ promptSectionEdits: { questions: null } });
});

it("keeps what was typed while saving, and an unsaved draft per computer after leaving", async () => {
  const open = async (computer: string) => {
    const screen = await setup({}, computer);
    return { screen, questions: row("Questions") };
  };
  const draftOf = (questions: ReturnType<typeof row>) =>
    questions.getByRole("textbox", { name: "Your text for Questions" });
  {
    const { screen, questions } = await open("desk");
    await using _screen = screen;
    await userEvent.click(questions.getByRole("button", { name: "Edit" }));
    await draftOf(questions).fill("- First.");
    await userEvent.click(questions.getByRole("button", { name: "Save" }));
    await draftOf(questions).fill("- First, and more.");
    state.update.mock.lastCall![1].onSaved();
    await expect.element(draftOf(questions)).toHaveValue("- First, and more.");
  }
  {
    const { screen, questions } = await open("server");
    await using _screen = screen;
    await expect.element(questions.getByRole("button", { name: "Edit" })).toBeVisible();
  }
  const { screen, questions } = await open("desk");
  await using _screen = screen;
  await expect.element(draftOf(questions)).toHaveValue("- First, and more.");
  await userEvent.click(questions.getByRole("button", { name: "Cancel" }));
  await expect.element(draftOf(questions)).not.toBeInTheDocument();
});

it("is read-only and says why when a policy locks the section", async () => {
  await using _screen = await setup({ questions: { text: "" } }, "laptop", [
    "promptSectionEdits.questions",
  ]);
  const questions = row("Questions");
  await expect.element(questions.getByText("Managed by Example Corp.")).toBeVisible();
  await expect.element(questions.getByRole("button", { name: "Edit" })).toBeDisabled();
  await expect
    .element(questions.getByRole("button", { name: "Back to the suggestion" }))
    .toBeDisabled();
  await expect.element(row("Tracked answers").getByRole("button", { name: "Edit" })).toBeEnabled();
});
