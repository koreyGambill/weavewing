import { describe, expect, it } from "vite-plus/test";

import { editedHostFileData, hostEditState } from "./OutsideEditAccess.logic";

const grant = { kind: "file" as const, path: "/home/user/notes.md" };
const read = {
  relativePath: "~/notes.md",
  contents: "old",
  byteLength: 3,
  truncated: false,
  writable: true,
  editGrant: grant,
};

describe("hostEditState", () => {
  it("drops edit access as soon as another client revokes the grant", () => {
    expect(hostEditState(read, [grant])).toEqual({ writable: true, editGrant: grant });
    expect(hostEditState(read, [])).toEqual({ writable: false, editGrant: undefined });
    // Before settings arrive, the read decides.
    expect(hostEditState(read, undefined)).toEqual({ writable: true, editGrant: grant });
    // The instruction file allowlist needs no grant.
    expect(hostEditState({ ...read, editGrant: undefined }, [])).toEqual({
      writable: true,
      editGrant: undefined,
    });
  });
});

describe("hostEditState with a grant target", () => {
  it("becomes editable as soon as another client adds a matching grant", () => {
    const readOnly = {
      relativePath: "~/notes.md",
      contents: "old",
      byteLength: 3,
      truncated: false,
      canGrantEdit: true,
      grantTarget: { path: grant.path, workspaceRoot: "/home/user/repo" },
    };
    expect(hostEditState(readOnly, [])).toEqual({ writable: false, editGrant: undefined });
    expect(hostEditState(readOnly, [grant])).toEqual({ writable: true, editGrant: grant });
    const workspace = { kind: "workspace" as const, path: "/home/user/repo" };
    expect(hostEditState(readOnly, [workspace])).toEqual({ writable: true, editGrant: workspace });
    // A file grant wins over a workspace grant, as on the server.
    expect(hostEditState(readOnly, [workspace, grant])).toEqual({
      writable: true,
      editGrant: grant,
    });
    expect(
      hostEditState(readOnly, [{ kind: "workspace" as const, path: "/home/user/other" }]),
    ).toEqual({ writable: false, editGrant: undefined });
  });
});

it("leaves out a workspace's grant where only the file's own counts", () => {
  const workspace = { kind: "workspace" as const, path: "/home/user/repo" };
  const byWorkspace = {
    ...read,
    editGrant: workspace,
    grantTarget: { path: grant.path, workspaceRoot: workspace.path },
  };
  const readOnly = { writable: false, editGrant: undefined };
  expect(hostEditState(byWorkspace, [workspace], true)).toEqual(readOnly);
  expect(hostEditState(byWorkspace, undefined, true)).toEqual(readOnly);
  expect(hostEditState(byWorkspace, [workspace, grant], true)).toEqual({
    writable: true,
    editGrant: grant,
  });
});

describe("editedHostFileData", () => {
  it("keeps the grant on unsaved edits so the badge can still revoke it", () => {
    expect(editedHostFileData("~/notes.md", "new", read)).toEqual({
      relativePath: "~/notes.md",
      contents: "new",
      byteLength: 3,
      truncated: false,
      writable: true,
      editGrant: grant,
    });
    expect(editedHostFileData("~/notes.md", "new", undefined)).toEqual({
      relativePath: "~/notes.md",
      contents: "new",
      byteLength: 3,
      truncated: false,
    });
  });
});
