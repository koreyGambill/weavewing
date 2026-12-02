import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  runAction: vi.fn(async () => ({ _tag: "Success", value: null })),
  presentationLabel: "weavewing",
  capturedHeaderProps: null as null | {
    readonly projectName?: string | undefined;
    readonly onOpenFilesInspector: () => void;
    readonly gitControls: {
      readonly onRunAction: (input: { readonly action: "commit" }) => Promise<unknown>;
    };
  },
}));

vi.mock("../../lib/uuid", () => ({ uuidv4: () => "action-uuid-1" }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.runAction }));
vi.mock("../../state/vcs", () => ({
  vcsActionManager: { runStackedAction: () => ({}) },
  vcsEnvironment: { status: () => null, pull: {} },
}));
vi.mock("../../state/use-vcs-action-state", () => ({
  useVcsActionState: () => ({ currentLabel: null }),
}));
vi.mock("../../state/entities", () => ({
  useProjectPresentation: () => ({
    label: mocks.presentationLabel,
  }),
}));
vi.mock("./ThreadHeader", () => ({
  ThreadHeader: (props: NonNullable<typeof mocks.capturedHeaderProps>) => {
    mocks.capturedHeaderProps = props;
    return null;
  },
}));

import { DraftThreadHeader } from "./DraftThreadHeader";

describe("DraftThreadHeader", () => {
  it("passes the shared project label to NewTaskFiles while keeping the checkout id and cwd for actions", async () => {
    mocks.navigate.mockClear();
    mocks.runAction.mockClear();
    mocks.capturedHeaderProps = null;

    const environmentId = EnvironmentId.make("env-linux");
    const projectId = ProjectId.make("project-linux-checkout");
    const project: EnvironmentProject = {
      id: projectId,
      environmentId,
      title: "old-checkout-dir",
      workspaceRoot: "/home/dev/old-checkout-dir",
      repositoryIdentity: {
        canonicalKey: "github.com/example/weavewing",
        displayName: "example/weavewing",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/example/weavewing.git",
        },
      },
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const thread: EnvironmentThreadShell = makeThreadShellFixture({
      id: ThreadId.make("thread-draft"),
      environmentId,
      projectId,
      title: "New thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      archivedAt: null,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    });

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(() => {
        root.render(
          <DraftThreadHeader thread={thread} project={project} cwd="/home/dev/old-checkout-dir" />,
        );
      });
      expect(mocks.capturedHeaderProps).not.toBeNull();
      expect(mocks.capturedHeaderProps!.projectName).toBe("weavewing");
      mocks.capturedHeaderProps!.onOpenFilesInspector();
      expect(mocks.navigate).toHaveBeenCalledWith("NewTaskFiles", {
        environmentId,
        cwd: "/home/dev/old-checkout-dir",
        projectName: "weavewing",
      });

      await mocks.capturedHeaderProps!.gitControls.onRunAction({ action: "commit" });
      expect(mocks.runAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "commit",
          projectId,
        }),
      );
    } finally {
      await act(() => root.unmount());
    }
  });
});
