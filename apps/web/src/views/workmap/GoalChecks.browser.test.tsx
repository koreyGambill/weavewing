import { EnvironmentId, Group, GroupError } from "@weave/contracts";
import { Cause, Schema } from "effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { GoalChecks } from "./GoalChecks";

const rpc = vi.hoisted(() => ({ dispatch: vi.fn(), allowed: true }));
vi.mock(import("../../state/groups"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    groupEnvironment: {
      ...actual.groupEnvironment,
      dispatch: {
        ...actual.groupEnvironment.dispatch,
        permissionAtom: () => Atom.make(rpc.allowed),
      },
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: () => rpc.dispatch,
}));

const environmentId = EnvironmentId.make("local");
const timestamp = "2026-01-01T00:00:00.000Z";
const goal = Schema.decodeSync(Group)({
  id: "44c73848-f3c6-45fa-b906-43ccbc6cba32",
  name: "Preserve document access",
  parentId: null,
  homeProject: { environmentId, projectId: "project" },
  kind: "goal",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: timestamp,
  updatedAt: timestamp,
  decisions: [
    {
      id: "136453ce-db75-48fb-8d26-3e9c5df0afdb",
      kind: "engineering",
      choice: "Keep checks advisory",
      rationale: "Reviews can be recorded in parallel.",
      decidedBy: "user",
      version: 1,
      recordedBy: { kind: "user" },
      recordedAt: timestamp,
      withdrawn: false,
    },
  ],
  checks: [
    {
      id: "5873062c-b8c1-4329-9dec-c67abc9ab847",
      kind: "review",
      status: "failed",
      title: "Review access changes",
      summary: "Retry behavior needs another pass.",
      revision: "b91c02",
      url: "https://example.com/review",
      findings: ["Retries lose document access."],
      version: 2,
      recordedBy: { kind: "user" },
      recordedAt: timestamp,
      withdrawn: false,
    },
    {
      id: "d7d0015e-d656-4f23-8bf1-93d355275e3f",
      kind: "verification",
      status: "pending",
      title: "Verify the install",
      version: 1,
      recordedBy: { kind: "user" },
      recordedAt: timestamp,
      withdrawn: false,
    },
  ],
});
const [review, verification] = goal.checks ?? [];

function setup(allowed = true) {
  rpc.allowed = allowed;
  rpc.dispatch.mockReset().mockResolvedValue({ _tag: "Success" });
}

it("shows a persisted review and records a linked waiver with its current version", async () => {
  setup();
  await using screen = await render(<GoalChecks environmentId={environmentId} goal={goal} />);
  await screen.getByRole("button", { name: "Review access changes Failed" }).click();
  await expect
    .element(screen.getByText("Retries lose document access.", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("b91c02", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open evidence" }))
    .toHaveAttribute("href", "https://example.com/review");
  await expect.element(screen.getByText(/Recorded by a user/)).toBeVisible();

  await screen.getByRole("button", { name: "Edit details" }).click();
  await screen.getByRole("combobox", { name: "Outcome" }).click();
  await page.getByRole("option", { name: "Waived" }).click();
  await screen.getByRole("button", { name: "Save check" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Enter a reason for the waiver.");
  expect(rpc.dispatch).not.toHaveBeenCalled();

  await screen
    .getByRole("textbox", { name: "Waiver reason (required)" })
    .fill("Scope moved to the follow-up.");
  await screen.getByRole("checkbox", { name: /Keep checks advisory/ }).click();
  await screen.getByRole("button", { name: "Save check" }).click();
  expect(rpc.dispatch).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      commandId: expect.any(String),
      commands: [
        {
          type: "group.record-check",
          groupId: goal.id,
          checkId: review?.id,
          expectedVersion: 2,
          check: {
            kind: "review",
            title: "Review access changes",
            status: "waived",
            reason: "Scope moved to the follow-up.",
            summary: "Retry behavior needs another pass.",
            revision: "b91c02",
            url: "https://example.com/review",
            findings: ["Retries lose document access."],
            decisionIds: [goal.decisions?.[0]?.id],
          },
        },
      ],
    },
  });
});

it("keeps the last recorded outcome visible when a quick check fails", async () => {
  setup();
  rpc.dispatch.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new GroupError({ reason: "command-id-conflict" })),
  });
  await using screen = await render(<GoalChecks environmentId={environmentId} goal={goal} />);
  await screen.getByRole("button", { name: "Verify the install Pending" }).click();
  await screen.getByRole("button", { name: "Mark passed" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(new GroupError({ reason: "command-id-conflict" }).message);
  await expect
    .element(screen.getByRole("button", { name: "Verify the install Pending" }))
    .toBeVisible();
  expect(rpc.dispatch).toHaveBeenCalledWith({
    environmentId,
    input: {
      commandId: expect.any(String),
      commands: [
        {
          type: "group.record-check",
          groupId: goal.id,
          checkId: verification?.id,
          expectedVersion: 1,
          check: { kind: "verification", status: "passed", title: "Verify the install" },
        },
      ],
    },
  });
});

it("allows inspection with read-only permission", async () => {
  setup(false);
  await using screen = await render(<GoalChecks environmentId={environmentId} goal={goal} />);
  await screen.getByRole("button", { name: "Review access changes Failed" }).click();
  await expect.element(screen.getByText("Retry behavior needs another pass.")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Add check|Edit details|Withdraw check/ }))
    .not.toBeInTheDocument();
  expect(rpc.dispatch).not.toHaveBeenCalled();
});

it("reopens a passed check and withdraws the next recorded version", async () => {
  setup();
  const passed = { ...verification!, status: "passed" as const, version: 2 };
  const projected = { ...goal, checks: [passed] };
  await using screen = await render(<GoalChecks environmentId={environmentId} goal={projected} />);
  await screen.getByRole("button", { name: "Verify the install Passed" }).click();
  await screen.getByRole("button", { name: "Reopen check" }).click();
  expect(rpc.dispatch).toHaveBeenNthCalledWith(1, {
    environmentId,
    input: {
      commandId: expect.any(String),
      commands: [
        {
          type: "group.record-check",
          groupId: goal.id,
          checkId: passed.id,
          expectedVersion: 2,
          check: { kind: "verification", status: "pending", title: "Verify the install" },
        },
      ],
    },
  });
  await screen.rerender(
    <GoalChecks
      environmentId={environmentId}
      goal={{
        ...goal,
        checks: [{ ...passed, status: "pending", version: 3 }],
      }}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Verify the install Pending" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Withdraw check" }).click();
  expect(rpc.dispatch).toHaveBeenNthCalledWith(2, {
    environmentId,
    input: {
      commandId: expect.any(String),
      commands: [
        {
          type: "group.withdraw-check",
          groupId: goal.id,
          checkId: passed.id,
          expectedVersion: 3,
        },
      ],
    },
  });
});

it("records the security starter as one batch of pending checks", async () => {
  setup();
  await using screen = await render(
    <GoalChecks environmentId={environmentId} goal={{ ...goal, checks: [] }} />,
  );
  await expect.element(screen.getByText("No checks yet")).toBeVisible();
  await screen.getByRole("button", { name: "Start with security checks" }).click();
  expect(rpc.dispatch).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      commandId: expect.any(String),
      commands: [
        "implementation",
        "test",
        "review",
        "security",
        "docs",
        "landing",
        "verification",
      ].map((kind) => ({
        type: "group.record-check",
        groupId: goal.id,
        checkId: expect.any(String),
        expectedVersion: 0,
        check: { kind, status: "pending", title: expect.any(String) },
      })),
    },
  });
});
