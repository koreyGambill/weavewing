import {
  EnvironmentId,
  Group,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopBridge,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { GroupDocuments } from "./GroupDocuments";

vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => localId,
}));
vi.mock("./state", () => ({
  useGoalMutation: () => ({ allowed: true, pending: false }),
}));

const localId = EnvironmentId.make(PRIMARY_LOCAL_ENVIRONMENT_ID);
const group = Schema.decodeSync(Group)({
  id: "44c73848-f3c6-45fa-b906-43ccbc6cba32",
  name: "Design",
  parentId: null,
  homeProject: { environmentId: PRIMARY_LOCAL_ENVIRONMENT_ID, projectId: "project" },
  kind: "group",
  order: 0,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  documentLinks: [
    {
      id: "0a80d634-86f7-4e2e-8c1b-95458ed886a0",
      source: {
        kind: "project",
        environmentId: PRIMARY_LOCAL_ENVIRONMENT_ID,
        projectId: "project",
        path: "docs/design.md",
      },
      choice: "reference",
      revision: 1,
      userPinned: true,
    },
  ],
});

it.each([
  ["a bridge stub", {}],
  [
    "a restarting backend",
    {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => {
        throw new Error("Backend restarting");
      },
    },
  ],
  [
    "an incomplete bootstrap",
    {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [
        { id: PRIMARY_LOCAL_ENVIRONMENT_ID, httpBaseUrl: "http://localhost:3774" },
      ],
    },
  ],
])("keeps document actions and pin labels with %s", async (_scenario, bootstrap) => {
  using _platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  vi.stubGlobal("desktopBridge", { ...bootstrap, saveDesignDocument: vi.fn() });
  try {
    await using screen = await render(<GroupDocuments environmentId={localId} group={group} />);
    await expect
      .element(screen.getByRole("button", { name: "New design document" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Add document" })).toBeVisible();
    await expect
      .element(
        screen.getByText("Project file · Full text pinned · Reference only when unpinned", {
          exact: true,
        }),
      )
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Manage docs/design.md" }));
    await expect
      .element(page.getByRole("menuitem", { name: "Unpin full text for docs/design.md" }))
      .toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("offers Save for the local group and clears the pending state after cancel, error, and success", async () => {
  using _platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  const saveDesignDocument = vi
    .fn<DesktopBridge["saveDesignDocument"]>()
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'desktop:save-design-document': SaveDesignDocumentError: Choose a different name.",
      ),
    )
    .mockResolvedValueOnce("/tmp/Design.md");
  vi.stubGlobal("desktopBridge", {
    saveDesignDocument,
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [
      {
        id: PRIMARY_LOCAL_ENVIRONMENT_ID,
        httpBaseUrl: "http://localhost:3774",
        wsBaseUrl: "ws://localhost:3774",
      },
    ],
  });
  try {
    await using screen = await render(<GroupDocuments environmentId={localId} group={group} />);
    const remoteId = EnvironmentId.make("remote");
    await screen.rerender(
      <GroupDocuments
        environmentId={remoteId}
        group={{
          ...group,
          homeProject: { ...group.homeProject, environmentId: remoteId },
        }}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "New design document" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Add document" })).toBeVisible();
    await screen.rerender(<GroupDocuments environmentId={localId} group={group} />);
    const save = screen.getByRole("button", { name: "New design document" });
    await userEvent.click(save);
    await expect.element(save).toBeEnabled();
    await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
    await userEvent.click(save);
    await expect
      .element(screen.getByText("Choose a different name.", { exact: true }))
      .toBeVisible();
    await expect.element(save).toBeEnabled();
    await userEvent.click(save);
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(
        "Saved to /tmp/Design.md. To link it here, attach it separately using a project-relative path.",
      );
    await expect.element(save).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});
