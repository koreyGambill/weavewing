import { EnvironmentId, Group, GroupError, GroupId } from "@weave/contracts";
import { Cause, Schema } from "effect";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { GoalChecks } from "./GoalChecks";

const rpc = vi.hoisted(() => ({ dispatch: vi.fn(), allowed: true, connected: true }));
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
vi.mock(import("../../state/presentation"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const reachable = Atom.make(["local" as EnvironmentId]);
  const unreachable = Atom.make<EnvironmentId[]>([]);
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      get connectedEnvironmentIdsAtom() {
        return rpc.connected ? reachable : unreachable;
      },
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: () => rpc.dispatch,
}));

async function activate(control: ReturnType<typeof page.getByRole>) {
  await expect.element(control).toBeVisible();
  await expect.element(control).toBeEnabled();
  control.element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
}

const environmentId = EnvironmentId.make("local");
const initiativeId = GroupId.make("9d39480c-7749-4f82-8f58-1f19552ead43");
const timestamp = "2026-01-01T00:00:00.000Z";
const decodeGroup = Schema.decodeSync(Group);
const goal = decodeGroup({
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
  await using screen = await render(
    <GoalChecks initiativeId={initiativeId} environmentId={environmentId} goal={goal} />,
  );
  screen.getByRole("button", { name: "Review access changes Failed" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByText("Retries lose document access.", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("b91c02", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open evidence" }))
    .toHaveAttribute("href", "https://example.com/review");
  await expect.element(screen.getByText(/Recorded by a user/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "History and token usage" }))
    .toHaveAttribute("aria-expanded", "false");

  screen.getByRole("button", { name: "Edit details" }).element().focus();
  await userEvent.keyboard("{Enter}");
  screen.getByRole("combobox", { name: "Outcome" }).element().focus();
  await userEvent.keyboard("{Enter}");
  const waived = page.getByRole("option", { name: "Waived" });
  await expect.element(waived).toBeVisible();
  waived.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("combobox", { name: "Outcome" }))
    .toHaveTextContent("Waived");
  screen.getByRole("button", { name: "Save check" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Enter a reason for the waiver.");
  expect(rpc.dispatch).not.toHaveBeenCalled();

  await screen
    .getByRole("textbox", { name: "Waiver reason (required)" })
    .fill("Scope moved to the follow-up.");
  screen
    .getByRole("checkbox", { name: /Keep checks advisory/ })
    .element()
    .focus();
  await userEvent.keyboard(" ");
  screen.getByRole("button", { name: "Save check" }).element().focus();
  await userEvent.keyboard("{Enter}");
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
  await using screen = await render(
    <GoalChecks initiativeId={initiativeId} environmentId={environmentId} goal={goal} />,
  );
  screen.getByRole("button", { name: "Verify the install Pending" }).element().focus();
  await userEvent.keyboard("{Enter}");
  screen.getByRole("button", { name: "Mark passed" }).element().focus();
  await userEvent.keyboard("{Enter}");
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

it.each([
  { when: "with read-only permission", allowed: false, connected: true },
  { when: "while its computer is offline", allowed: true, connected: false },
])("allows only inspection $when", async ({ allowed, connected }) => {
  setup(allowed);
  rpc.connected = connected;
  onTestFinished(() => void (rpc.connected = true));
  await using screen = await render(
    <GoalChecks
      initiativeId={initiativeId}
      environmentId={environmentId}
      goal={{ ...goal, checks: [{ ...review!, status: "pending" }] }}
    />,
  );
  screen.getByRole("button", { name: "Review access changes Pending" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("Retry behavior needs another pass.")).toBeVisible();
  await expect
    .element(
      screen.getByRole("button", {
        name: /Add check|Edit details|Withdraw check|Record inconclusive attempt/,
      }),
    )
    .not.toBeInTheDocument();
  expect(rpc.dispatch).not.toHaveBeenCalled();
});

it("reopens a passed check and withdraws the next recorded version", async () => {
  setup();
  const passed = { ...verification!, status: "passed" as const, version: 2 };
  const projected = { ...goal, checks: [passed] };
  await using screen = await render(
    <GoalChecks initiativeId={initiativeId} environmentId={environmentId} goal={projected} />,
  );
  screen.getByRole("button", { name: "Verify the install Passed" }).element().focus();
  await userEvent.keyboard("{Enter}");
  screen.getByRole("button", { name: "Reopen check" }).element().focus();
  await userEvent.keyboard("{Enter}");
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
      initiativeId={initiativeId}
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
  screen.getByRole("button", { name: "Withdraw check" }).element().focus();
  await userEvent.keyboard("{Enter}");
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
  const withdrawn = { ...passed, version: 4, withdrawn: true, status: "pending" as const };
  await screen.rerender(
    <GoalChecks
      initiativeId={initiativeId}
      environmentId={environmentId}
      goal={{ ...goal, checks: [withdrawn] }}
    />,
  );
  const restore = screen.getByRole("button", { name: "Restore Verify the install" });
  screen.getByText("Withdrawn checks (1)").element().focus();
  await userEvent.keyboard("{Enter}");
  const inspect = screen.getByRole("button", { name: "History of Verify the install" });
  await expect.element(inspect).toHaveAttribute("aria-expanded", "false");
  await expect.element(restore).toBeVisible();
  restore.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(rpc.dispatch).toHaveBeenNthCalledWith(3, {
    environmentId,
    input: {
      commandId: expect.any(String),
      commands: [
        {
          type: "group.record-check",
          groupId: goal.id,
          checkId: passed.id,
          expectedVersion: 4,
          check: { kind: "verification", status: "pending", title: "Verify the install" },
        },
      ],
    },
  });
});

it("records the security starter as one batch of pending checks", async () => {
  setup();
  await using screen = await render(
    <GoalChecks
      initiativeId={initiativeId}
      environmentId={environmentId}
      goal={{ ...goal, checks: [] }}
    />,
  );
  await expect.element(screen.getByText("No checks yet")).toBeVisible();
  screen.getByRole("button", { name: "Start with security checks" }).element().focus();
  await userEvent.keyboard("{Enter}");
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

it("attaches and replaces reported test evidence while preserving the check outcome", async () => {
  setup();
  const check = { ...verification!, revision: "1234567890" };
  const view = (current: typeof check) => (
    <GoalChecks
      initiativeId={initiativeId}
      environmentId={environmentId}
      goal={{ ...goal, checks: [current] }}
    />
  );
  await using screen = await render(view(check));
  await activate(screen.getByRole("button", { name: "Verify the install Pending" }));
  await activate(screen.getByRole("button", { name: "Attach test report" }));
  await expect.element(screen.getByRole("button", { name: "Add check" })).toBeDisabled();
  await activate(screen.getByRole("combobox", { name: "Selection" }));
  await activate(page.getByRole("option", { name: "Selected", exact: true }));
  await screen
    .getByRole("textbox", { name: /Executed test names/ })
    .fill("Restores document access");
  await screen.getByRole("textbox", { name: /Tested commit/ }).fill("abcdef1234");
  await screen
    .getByRole("textbox", { name: /Why the tests relate/ })
    .fill("The test opens a document after installation.");
  await activate(screen.getByRole("button", { name: "Save test report" }));
  await expect.element(screen.getByRole("button", { name: "Attach test report" })).toBeVisible();

  const first = rpc.dispatch.mock.calls[0]?.[0].input.commands[0];
  expect(first).toMatchObject({
    type: "group.record-check",
    checkId: check.id,
    expectedVersion: 1,
    check: {
      status: "pending",
      testReport: {
        attachmentVersion: 2,
        selection: "selected",
        executed: ["Restores document access"],
        testedRevision: "abcdef1234",
        criterion: check.title,
      },
    },
  });
  const saved = decodeGroup({
    ...goal,
    checks: [{ ...check, ...first.check, version: 2 }],
  }).checks?.[0];
  await screen.rerender(view({ ...saved!, revision: check.revision }));
  await expect.element(screen.getByText(/Stale for check revision/)).toBeVisible();
  await expect.element(screen.getByText("Restores document access")).toBeVisible();

  await activate(screen.getByRole("button", { name: "Replace test report" }));
  await screen.getByRole("textbox", { name: /Tested commit/ }).fill(check.revision);
  await activate(screen.getByRole("button", { name: "Save replacement report" }));
  await expect.element(screen.getByRole("button", { name: "Replace test report" })).toBeVisible();
  const replacement = rpc.dispatch.mock.calls[1]?.[0].input.commands[0];
  expect(replacement).toMatchObject({
    expectedVersion: 2,
    check: {
      status: "pending",
      testReport: { attachmentVersion: 3, supersedesVersion: 2, testedRevision: check.revision },
    },
  });
});

it("records an inconclusive review against the current revision and keeps it pending", async () => {
  setup();
  const pending = { ...review!, status: "pending" as const };
  const view = (check: NonNullable<Group["checks"]>[number]) => (
    <GoalChecks
      initiativeId={initiativeId}
      environmentId={environmentId}
      goal={{ ...goal, checks: [check] }}
    />
  );
  await using screen = await render(view(pending));
  await activate(screen.getByRole("button", { name: "Review access changes Pending" }));
  await activate(screen.getByRole("button", { name: "Record inconclusive attempt" }));
  await activate(screen.getByRole("button", { name: "Save attempt" }));
  expect(rpc.dispatch).not.toHaveBeenCalled();
  await screen.getByRole("textbox", { name: "Attempt reason" }).fill("Fixture unavailable");
  await expect.element(screen.getByRole("button", { name: "Add check" })).toBeDisabled();
  await activate(screen.getByRole("button", { name: "Save attempt" }));
  expect(rpc.dispatch).toHaveBeenCalledTimes(1);
  expect(rpc.dispatch.mock.calls[0]?.[0].input.commands).toEqual([
    {
      type: "group.record-check",
      groupId: goal.id,
      checkId: pending.id,
      expectedVersion: pending.version,
      check: {
        title: pending.title,
        kind: "review",
        status: "pending",
        revision: pending.revision,
        attemptOutcome: "inconclusive",
        reason: "Fixture unavailable",
      },
    },
  ]);
  await screen.rerender(
    view({
      ...pending,
      version: 3,
      attemptOutcome: "inconclusive",
      attemptReason: "Fixture unavailable",
    }),
  );
  await expect.element(screen.getByText("Last attempt · Inconclusive")).toBeVisible();
  await expect.element(screen.getByText("Fixture unavailable")).toBeVisible();
  await expect.element(screen.getByText(/Requirement recorded by a user/)).toBeVisible();
  await activate(screen.getByRole("button", { name: "Edit details" }));
  await activate(screen.getByRole("combobox", { name: "Outcome" }));
  await activate(page.getByRole("option", { name: "Passed", exact: true }));
  await activate(screen.getByRole("button", { name: "Save check" }));
  expect(rpc.dispatch.mock.calls[1]?.[0].input.commands[0]).toMatchObject({
    expectedVersion: 3,
    check: { status: "passed", summary: pending.summary, revision: pending.revision },
  });
  expect(rpc.dispatch.mock.calls[1]?.[0].input.commands[0].check).not.toHaveProperty(
    "attemptOutcome",
  );
});

it("requires a revision and prevents saving a stale attempt draft", async () => {
  setup();
  const pending = { ...review!, status: "pending" as const };
  const { revision: _revision, ...missingRevision } = pending;
  const view = (check: NonNullable<Group["checks"]>[number]) => (
    <GoalChecks
      initiativeId={initiativeId}
      environmentId={environmentId}
      goal={{ ...goal, checks: [check] }}
    />
  );
  await using screen = await render(view(missingRevision));
  await activate(screen.getByRole("button", { name: "Review access changes Pending" }));
  await expect.element(screen.getByText(/Add a revision in Edit details/)).toBeVisible();
  await activate(screen.getByRole("button", { name: "Edit details" }));
  await screen.getByRole("textbox", { name: "Revision", exact: true }).fill("b91c02");
  await activate(screen.getByRole("button", { name: "Save check" }));
  await screen.rerender(view({ ...pending, version: 3 }));
  await activate(screen.getByRole("button", { name: "Record inconclusive attempt" }));
  await screen.getByRole("textbox", { name: "Attempt reason" }).fill("Fixture unavailable");
  await screen.rerender(view({ ...pending, revision: "c91c03", version: 4 }));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This check changed. Reopen the attempt form to use the latest version.");
  await expect.element(screen.getByRole("button", { name: "Save attempt" })).toBeDisabled();
  await screen.rerender(view({ ...pending, withdrawn: true, version: 5 }));
  await expect
    .element(screen.getByRole("textbox", { name: "Attempt reason" }))
    .toHaveValue("Fixture unavailable");
  await activate(screen.getByRole("button", { name: "Cancel" }));
  await expect.element(screen.getByRole("button", { name: "Add check" })).toBeEnabled();
  expect(rpc.dispatch).toHaveBeenCalledTimes(1);
});

it("keeps a report draft available to copy or discard after another client withdraws the check", async () => {
  setup();
  const view = (withdrawn: boolean) => (
    <GoalChecks
      initiativeId={initiativeId}
      environmentId={environmentId}
      goal={{ ...goal, checks: [{ ...verification!, withdrawn, version: withdrawn ? 2 : 1 }] }}
    />
  );
  await using screen = await render(view(false));
  await activate(screen.getByRole("button", { name: "Verify the install Pending" }));
  await activate(screen.getByRole("button", { name: "Attach test report" }));
  const names = screen.getByRole("textbox", { name: /Executed test names/ });
  await names.fill("Reopens the project");
  await screen.rerender(view(true));
  await expect.element(names).toHaveValue("Reopens the project");
  await expect.element(screen.getByRole("button", { name: "Save test report" })).toBeDisabled();
  await activate(screen.getByRole("button", { name: "Cancel" }));
  await expect.element(screen.getByRole("button", { name: "Add check" })).toBeEnabled();
  expect(rpc.dispatch).not.toHaveBeenCalled();
});

it("opens source checks by keyboard and edits the local check with the same ID", async () => {
  setup();
  const sourceLabel = "Source".repeat(25);
  const sourceGoal = decodeGroup({
    ...goal,
    checks: [],
    sourceCheckSnapshots: [
      {
        sourceEnvironmentId: "first",
        relayedBy: { environmentId: "relay", label: "Relay" },
        sourceLabel,
        sourceGoalId: goal.id,
        capturedAt: timestamp,
        checks: [
          {
            ...review!,
            status: "waived",
            reason: "Source accepted this risk.",
            withdrawn: true,
            version: 9,
            recordedBy: { kind: "thread", environmentId: "first", threadId: "source-thread" },
          },
        ],
      },
      {
        sourceEnvironmentId: "relay",
        sourceLabel: "Relay",
        sourceGoalId: goal.id,
        capturedAt: timestamp,
        checks: [
          {
            ...review!,
            title: "Relay review",
            status: "pending",
            attemptOutcome: "inconclusive",
            attemptReason: "The review environment was unavailable.",
            attemptVersion: 2,
            testReport: {
              attachmentVersion: 3,
              selection: "selected",
              outcome: "passed",
              executed: ["Access regression"],
              testedRevision: "b91c020",
              criterion: "Preserve document access",
              relevance: "partial",
              rationale: "Only one access path was exercised.",
            },
            version: 3,
          },
        ],
      },
    ],
  });
  const view = (withLocal: boolean) => (
    <div className="w-64">
      <GoalChecks
        initiativeId={initiativeId}
        environmentId={environmentId}
        goal={withLocal ? { ...sourceGoal, checks: goal.checks ?? [] } : sourceGoal}
        allowCheckStarters={false}
      />
    </div>
  );
  await using screen = await render(view(false));
  await expect.element(screen.getByText("No local checks yet")).toBeVisible();
  const relay = screen.getByText(/^Checks from Relay/);
  await expect.element(relay).toBeVisible();
  const source = screen.getByText("Checks from " + sourceLabel, { exact: false });
  await expect.element(source).toBeVisible();
  await expect.element(screen.getByText("Relayed by Relay")).toBeVisible();
  source.element().focus();
  await userEvent.keyboard("{Enter}");
  const sourceCheck = screen.getByText(/Withdrawn$/);
  await expect.element(sourceCheck).toBeVisible();
  sourceCheck.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText(/Source accepted this risk/)).toBeVisible();
  await expect.element(screen.getByText("source-thread")).toBeVisible();
  await expect.element(screen.getByText("Review access changes", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /restore|edit details/i }))
    .not.toBeInTheDocument();
  relay.element().focus();
  await userEvent.keyboard("{Enter}");
  const relayCheck = screen.getByText(/Relay review.*Pending/);
  await expect.element(relayCheck).toBeVisible();
  relayCheck.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("The review environment was unavailable.")).toBeVisible();
  await expect.element(screen.getByText("Access regression")).toBeVisible();
  const section = screen.getByRole("region", { name: "Goal checks" }).element();
  expect(section.scrollWidth).toBeLessThanOrEqual(section.clientWidth);
  expect(rpc.dispatch).not.toHaveBeenCalled();

  await screen.rerender(view(true));
  await activate(screen.getByRole("button", { name: "Review access changes Failed" }));
  await activate(screen.getByRole("button", { name: "Edit details" }));
  await screen.getByRole("textbox", { name: "Check name" }).fill("Local review");
  await activate(screen.getByRole("button", { name: "Save check" }));
  expect(rpc.dispatch).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      commandId: expect.any(String),
      commands: [
        expect.objectContaining({
          type: "group.record-check",
          groupId: goal.id,
          checkId: review?.id,
          expectedVersion: 2,
          check: expect.objectContaining({ title: "Local review", status: "failed" }),
        }),
      ],
    },
  });
  await expect.element(screen.getByText(/Source accepted this risk/)).toBeVisible();
});
