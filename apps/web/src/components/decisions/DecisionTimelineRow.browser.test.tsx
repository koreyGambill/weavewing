import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type Decision,
  type DecisionList,
  type EnvironmentId,
  ProjectId,
  ThreadId,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { DecisionTimelineRow } from "./DecisionTimelineRow";

const server = vi.hoisted(() => ({
  list: null as DecisionList | null,
  sent: [] as Array<{ readonly command: string; readonly input: unknown }>,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: server.list,
    error: null,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) =>
    async ({ input }: { input: unknown }) => {
      server.sent.push({ command: command.label, input });
      return { _tag: "Success", value: undefined };
    }) as never,
}));
vi.mock(import("./decisionState"), async () => {
  const { Atom } = await import("effect/reactivity");
  const command = (label: string) => ({ label, permissionAtom: () => Atom.make(true) });
  return {
    decisionsList: (() => null) as never,
    decisionsConfirm: command("confirm") as never,
    decisionsCorrect: command("correct") as never,
    decisionsDiscard: command("discard") as never,
    decisionsWithdraw: command("withdraw") as never,
  };
});

const threadId = ThreadId.make("thread-1");
const threadRef = scopeThreadRef("env-1" as EnvironmentId, threadId);
const now = "2026-12-09T12:00:00.000Z";
const decision = (fields: Partial<Decision> & Pick<Decision, "id" | "text">): Decision => ({
  scope: { kind: "thread" },
  expiry: { kind: "replaced" },
  source: { threadId },
  state: "awaiting",
  createdAt: now,
  updatedAt: now,
  ...fields,
});
const projectScope = {
  kind: "project" as const,
  projectId: ProjectId.make("project-1"),
  label: "app",
};
const scopes = [
  { scope: { kind: "thread" as const }, threadCount: 1 },
  { scope: projectScope, threadCount: 6 },
];

it("shows what an awaiting decision replaces, with that decision's text", async () => {
  server.list = {
    decisions: [decision({ id: "D-4", text: "Snapshots run weekly.", replaces: "D-2" })],
    scopes,
    replaced: [
      decision({
        id: "D-2",
        text: "Snapshots run nightly.",
        state: "confirmed",
        scope: projectScope,
        source: { threadId: ThreadId.make("thread-elsewhere") },
      }),
    ],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-4" />,
    { router: false },
  );
  await expect.element(screen.getByText("Replaces")).toBeVisible();
  await expect.element(screen.getByText("D-2: Snapshots run nightly.")).toBeVisible();
});

it("withdraws a confirmed decision from its settled line", async () => {
  server.sent.length = 0;
  server.list = {
    decisions: [
      decision({ id: "D-5", text: "Benchmarks run on the shared runner.", state: "confirmed" }),
    ],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-5" />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Withdraw" }).click();
  await expect.poll(() => server.sent).toEqual([{ command: "withdraw", input: { id: "D-5" } }]);
});
