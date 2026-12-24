import {
  CreateDesignDocumentError,
  EnvironmentId,
  Group,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopBridge,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { GroupDocuments } from "./GroupDocuments";

vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => localId,
}));
const { change, documents } = vi.hoisted(() => ({
  change: vi.fn(),
  documents: { missing: [] as string[], readable: true },
}));
vi.mock("./state", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    useGoalMutation: () => ({ allowed: true, pending: false, change }),
    groupMissingDocuments: Object.assign(() => Atom.make(AsyncResult.success(documents.missing)), {
      permissionAtom: () => Atom.make(documents.readable),
    }),
  };
});

const server = vi.hoisted(() => ({
  capabilities: {} as { designDocumentCreation?: boolean },
  writeAllowed: false,
  readAllowed: false,
  create: vi.fn(),
  attach: vi.fn(),
}));

vi.mock(import("../../state/groups"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { groupEnvironment } = await original();
  return {
    groupEnvironment: {
      ...groupEnvironment,
      createDesignDocument: {
        ...groupEnvironment.createDesignDocument,
        permissionAtom: () => Atom.make(server.writeAllowed),
      },
      attachExternalDocument: {
        ...groupEnvironment.attachExternalDocument,
        permissionAtom: () => Atom.make(server.readAllowed),
      },
    },
  };
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => Atom.make(server.capabilities)) as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => {
  const { groupEnvironment } = await import("../../state/groups");
  return {
    ...(await original()),
    useAtomCommand: ((command: unknown) =>
      command === groupEnvironment.createDesignDocument ? server.create : server.attach) as never,
  };
});

function setupDocuments(capabilities: typeof server.capabilities, writeAllowed: boolean) {
  server.capabilities = capabilities;
  server.writeAllowed = writeAllowed;
  server.readAllowed = true;
  server.create.mockReset();
  server.attach.mockReset();
  change.mockReset();
  documents.missing = [];
  documents.readable = true;
}

const localId = EnvironmentId.make(PRIMARY_LOCAL_ENVIRONMENT_ID);
const decodeGroup = Schema.decodeUnknownSync(Group);
const group = decodeGroup({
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
  setupDocuments({}, false);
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
    const manage = screen.getByRole("button", { name: "Manage docs/design.md" });
    await expect.element(manage).toBeEnabled();
    manage.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("menuitem", { name: "Unpin full text for docs/design.md" }))
      .toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("offers Save for the local group and clears the pending state after cancel, error, and success", async () => {
  setupDocuments({ designDocumentCreation: false }, true);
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
    save.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(save).toBeEnabled();
    await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
    save.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByText("Choose a different name.", { exact: true }))
      .toBeVisible();
    await expect.element(save).toBeEnabled();
    save.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(
        "Saved to /tmp/Design.md. To link it here, choose Add document and enter the saved path.",
      );
    await expect.element(save).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("says on a document's row that its file is missing, to a client that may read files", async () => {
  setupDocuments({}, false);
  documents.missing = [group.documentLinks![0]!.id];
  await using screen = await render(<GroupDocuments environmentId={localId} group={group} />);
  await expect.element(screen.getByRole("listitem").getByText(/File missing/)).toBeVisible();

  documents.readable = false;
  await using reader = await render(<GroupDocuments environmentId={localId} group={group} />);
  await expect.element(reader.getByRole("listitem")).toBeVisible();
  await expect.element(reader.getByText(/File missing/)).not.toBeInTheDocument();
});

it("manages a legacy external document without showing its opaque identifier", async () => {
  setupDocuments({}, false);
  const id = "0a80d634-86f7-4e2e-8c1b-95458ed886a0";
  const externalId = "50d9fc67-844d-40b5-8517-4a17e471a806";
  const link = {
    id,
    source: { ...group.homeProject, kind: "external-reference", id: externalId },
    choice: "reference",
    revision: 3,
  };
  const externalGroup = decodeGroup({ ...group, documentLinks: [link] });
  await using screen = await render(
    <GroupDocuments environmentId={localId} group={externalGroup} />,
  );
  const manage = screen.getByRole("button", { name: "Manage External Markdown file" });
  await expect.element(screen.getByText(externalId)).not.toBeInTheDocument();
  manage.element().focus();
  await userEvent.keyboard("{Enter}");
  const pin = page.getByRole("menuitem", { name: "Pin full text for External Markdown file" });
  await expect.element(pin).toBeVisible();
  pin.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(change).toHaveBeenLastCalledWith({
    type: "group.set-document-loading",
    groupId: group.id,
    linkId: id,
    expectedRevision: 3,
    choice: "reference",
    userPinned: true,
  });
  manage.element().focus();
  await userEvent.keyboard("{Enter}");
  const detach = page.getByRole("menuitem", { name: "Detach External Markdown file" });
  await expect.element(detach).toBeVisible();
  detach.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(change).toHaveBeenLastCalledWith({
    type: "group.detach-document",
    groupId: group.id,
    linkId: id,
    expectedRevision: 3,
  });
  const namedGroup = decodeGroup({
    ...group,
    documentLinks: [{ ...link, source: { ...link.source, label: "design.md" } }],
  });
  await screen.rerender(<GroupDocuments environmentId={localId} group={namedGroup} />);
  await expect.element(screen.getByRole("button", { name: "Manage design.md" })).toBeVisible();
  await expect
    .element(screen.getByText("External file · Agent choice · Reference only"))
    .toBeVisible();
});

const remoteId = EnvironmentId.make("remote");
const remoteGroup = {
  ...group,
  homeProject: { ...group.homeProject, environmentId: remoteId },
};

it.each([
  { scenario: "unsupported Linux", capability: { designDocumentCreation: false }, write: true },
  { scenario: "older Linux", capability: {}, write: true },
  {
    scenario: "Linux without filesystem write access",
    capability: { designDocumentCreation: true },
    write: false,
  },
])("hides creation for $scenario", async ({ capability, write }) => {
  setupDocuments(capability, write);
  using _platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using screen = await render(
    <GroupDocuments environmentId={remoteId} group={remoteGroup} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "New design document" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Add document" })).toBeVisible();
});

it("creates a Linux design document and attaches it only on a separate action", async () => {
  setupDocuments({ designDocumentCreation: true }, true);
  using _platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const message = "A file with that name already exists in the design documents directory.";
  const path = "/home/test/.weave/documents/Proposal.md";
  server.create
    .mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new CreateDesignDocumentError({ message })),
    })
    .mockResolvedValueOnce({ _tag: "Success", value: { path } });
  server.attach.mockResolvedValue({ _tag: "Success", value: undefined });

  await using screen = await render(
    <GroupDocuments environmentId={remoteId} group={remoteGroup} />,
  );
  const create = screen.getByRole("button", { name: "New design document" });
  const filename = screen.getByRole("textbox", { name: "Markdown filename" });
  const submit = screen.getByRole("button", { name: "Create", exact: true });

  await userEvent.click(create);
  await expect.element(filename).toHaveValue("Design.md");
  await userEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
  await expect.element(filename).not.toBeInTheDocument();
  expect(server.create).not.toHaveBeenCalled();

  await userEvent.click(create);
  await userEvent.click(submit);
  await expect.element(screen.getByRole("alert")).toHaveTextContent(message);
  await expect.element(filename).toHaveValue("Design.md");
  expect(server.create).toHaveBeenNthCalledWith(1, {
    environmentId: remoteId,
    input: { filename: "Design.md" },
  });

  await filename.fill("Proposal.md");
  await userEvent.click(submit);
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      `Saved to ${path}. To link it here, choose Add document and enter the saved path.`,
    );
  await expect.element(filename).not.toBeInTheDocument();
  expect(server.create).toHaveBeenNthCalledWith(2, {
    environmentId: remoteId,
    input: { filename: "Proposal.md" },
  });
  expect(server.attach).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Add document" }));
  const markdownPath = screen.getByRole("textbox", { name: "Markdown path" });
  await markdownPath.fill(path);
  await userEvent.click(screen.getByRole("button", { name: "Attach", exact: true }));
  await expect.element(markdownPath).not.toBeInTheDocument();
  expect(server.attach).toHaveBeenCalledExactlyOnceWith({
    environmentId: remoteId,
    input: {
      commandId: expect.any(String),
      groupId: remoteGroup.id,
      linkId: expect.any(String),
      path,
    },
  });
  expect(change).not.toHaveBeenCalled();
});
