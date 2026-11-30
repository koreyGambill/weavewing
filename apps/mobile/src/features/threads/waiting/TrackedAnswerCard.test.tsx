import { EnvironmentId, MessageId, ThreadId, type TrackedAsk } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: () => null,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../../state/tracked-answers", () => ({
  threadUpdateAsk: { permissionAtom: () => "permission" },
}));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../PendingUserInputCard", () => ({
  QuestionText: ({ markdown }: { markdown: string }) => <p>{markdown}</p>,
}));

import { TrackedAnswerCard } from "./TrackedAnswerCard";

const artifactId = "3f2a6c1e-8b4d-4e5f-9a7b-1c2d3e4f5a6b";

const ask = (more: string): TrackedAsk => ({
  id: "A1",
  question: "Where is the plan?",
  askedInMessageId: MessageId.make("message-1"),
  state: "answered",
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answers: [
    {
      n: 1,
      text: "It is written up.",
      more,
      answeredAt: "2026-01-01T00:01:00.000Z",
      runId: null,
    },
  ],
  followUps: [],
});

it.each([
  { more: `artifact:${artifactId}`, opens: artifactId },
  { more: artifactId, opens: artifactId },
  { more: "See docs/plan.md.", opens: null },
])("routes More $more", async ({ more, opens }) => {
  const onOpenArtifact = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <TrackedAnswerCard
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
        ask={ask(more)}
        workspaceRoot={null}
        onChanged={() => {}}
        onOpenArtifact={onOpenArtifact}
      />,
    );
  });
  const open = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Open artifact",
  );
  expect(container.textContent).not.toContain("on web or desktop");
  if (opens === null) {
    expect(open).toBeUndefined();
    expect([...container.querySelectorAll("p")].map((node) => node.textContent)).toContain(more);
  } else {
    await act(async () => open?.click());
    expect(onOpenArtifact).toHaveBeenCalledWith(opens);
  }
  await act(async () => root.unmount());
});
