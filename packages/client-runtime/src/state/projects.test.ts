import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveEnvironmentHomeDirectory,
  deriveHomeRelativeProjectPath,
  isScratchProject,
  resolveFaviconPathForMember,
} from "./projects.ts";

describe("isScratchProject", () => {
  it.each([null, undefined])(
    "recognises a loaded scratch project when its environment offers no available root (%s)",
    (scratchWorkspaceRoot) => {
      const project = { workspaceRoot: "/remote/scratch", isScratch: true as const };

      expect(isScratchProject(project, scratchWorkspaceRoot)).toBe(true);
    },
  );

  it("treats ~/code as a normal project while keeping ~/.weave/scratch and unrenamed No project as scratch", () => {
    const config = {
      scratchWorkspaceRoot: "/Users/alex/code",
      legacyScratchWorkspaceRoot: "/Users/alex/.weave/scratch",
    };
    expect(
      isScratchProject(
        {
          workspaceRoot: "/Users/alex/code",
          title: "code",
          hasCustomTitle: false,
          repositoryIdentity: null,
        },
        config,
      ),
    ).toBe(false);
    expect(
      isScratchProject(
        {
          workspaceRoot: "/Users/alex/code",
          title: "No project",
          hasCustomTitle: false,
          repositoryIdentity: null,
        },
        config,
      ),
    ).toBe(true);
    expect(
      isScratchProject(
        {
          workspaceRoot: "/Users/alex/.weave/scratch",
          title: "No project",
          hasCustomTitle: false,
          repositoryIdentity: null,
        },
        config,
      ),
    ).toBe(true);
    expect(
      isScratchProject(
        {
          workspaceRoot: "/Users/alex/.weave/scratch",
          title: "Scratchpad",
          hasCustomTitle: true,
          repositoryIdentity: null,
        },
        config,
      ),
    ).toBe(true);
    // Ordinary projects outside the managed legacy root and current scratch root never become
    // scratch by title heuristic (including a Windows folder literally named "No project" or an
    // unrenamed project titled "No project" at another folder).
    expect(
      isScratchProject(
        {
          workspaceRoot: "C:\\Users\\alex\\No project",
          title: "No project",
          hasCustomTitle: false,
          repositoryIdentity: null,
        },
        config,
      ),
    ).toBe(false);
    expect(
      isScratchProject(
        {
          workspaceRoot: "/Users/alex/other-dir",
          title: "No project",
          hasCustomTitle: false,
          repositoryIdentity: null,
        },
        config,
      ),
    ).toBe(false);
  });
});

describe("home-relative non-repository matching", () => {
  it("uses explicit server-reported homeDirectory and never infers from base-dir or state paths", () => {
    expect(
      deriveEnvironmentHomeDirectory({
        homeDirectory: "/Users/alex",
        legacyScratchWorkspaceRoot: "/opt/worker-one/.weave/scratch",
      }),
    ).toBe("/Users/alex");
    expect(
      deriveEnvironmentHomeDirectory({
        homeDirectory: "/home/devbox",
      }),
    ).toBe("/home/devbox");
    expect(
      deriveEnvironmentHomeDirectory({
        legacyScratchWorkspaceRoot: "/opt/worker-one/.weave/scratch",
        keybindingsConfigPath: "/opt/worker-one/.weave/keybindings.json",
      }),
    ).toBeNull();
    expect(
      deriveEnvironmentHomeDirectory({
        scratchWorkspaceRoot: "/Users/alex/code",
        legacyScratchWorkspaceRoot: "/Users/alex/.weave/scratch",
        settings: { scratchStartDirectory: "~/code" },
      }),
    ).toBeNull();
    expect(
      deriveEnvironmentHomeDirectory({
        legacyScratchWorkspaceRoot: "/home/devbox/.weave/userdata/scratch",
      }),
    ).toBeNull();
    expect(
      deriveEnvironmentHomeDirectory({
        keybindingsConfigPath: "C:\\Users\\alex\\.weave\\keybindings.json",
      }),
    ).toBeNull();
  });

  it("normalizes home-relative paths across macOS, Linux/WSL, and Windows and leaves non-home paths per machine", () => {
    expect(deriveHomeRelativeProjectPath("/Users/alex/code", "/Users/alex")).toBe("code");
    expect(deriveHomeRelativeProjectPath("/home/devbox/Code/", "/home/devbox")).toBe("code");
    expect(deriveHomeRelativeProjectPath("C:\\Users\\Alex\\Code\\Notes", "C:\\Users\\alex")).toBe(
      "code/notes",
    );
    expect(deriveHomeRelativeProjectPath("/tmp/sw-codex-burst", "/home/devbox")).toBeNull();
    expect(deriveHomeRelativeProjectPath("/Users/other/code", "/Users/alex")).toBeNull();
    // Without a known environment home directory, never guess from path shape.
    expect(deriveHomeRelativeProjectPath("/Users/alex/code")).toBeNull();
    expect(deriveHomeRelativeProjectPath("/home/other/code", null)).toBeNull();
    expect(deriveHomeRelativeProjectPath("D:\\Users\\other\\code", undefined)).toBeNull();
    expect(deriveHomeRelativeProjectPath("/var/tmp/scratch")).toBeNull();
  });
});

describe("resolveFaviconPathForMember", () => {
  const mac = EnvironmentId.make("laptop-env");
  const linux = EnvironmentId.make("devbox-env");

  it("converts in-workspace absolute paths to portable relative POSIX paths for all machines", () => {
    expect(
      resolveFaviconPathForMember({
        faviconPath: "/Users/alex/code/weavewing/assets/weavewing/mark.svg",
        sourceEnvironmentId: mac,
        sourceWorkspaceRoot: "/Users/alex/code/weavewing",
        targetEnvironmentId: linux,
      }),
    ).toEqual({ include: true, faviconPath: "assets/weavewing/mark.svg" });
  });

  it("omits external absolute paths when updating other machines while keeping them on the source machine", () => {
    expect(
      resolveFaviconPathForMember({
        faviconPath: "/Users/alex/Pictures/logo.png",
        sourceEnvironmentId: mac,
        sourceWorkspaceRoot: "/Users/alex/code/weavewing",
        targetEnvironmentId: linux,
      }),
    ).toEqual({ include: false });
    expect(
      resolveFaviconPathForMember({
        faviconPath: "/Users/alex/Pictures/logo.png",
        sourceEnvironmentId: mac,
        sourceWorkspaceRoot: "/Users/alex/code/weavewing",
        targetEnvironmentId: mac,
      }),
    ).toEqual({ include: true, faviconPath: "/Users/alex/Pictures/logo.png" });
  });

  it("treats leading-backslash Windows root paths as non-portable absolute paths", () => {
    expect(
      resolveFaviconPathForMember({
        faviconPath: "\\Users\\alex\\Pictures\\logo.png",
        sourceEnvironmentId: linux,
        sourceWorkspaceRoot: "C:\\Users\\alex\\code\\weavewing",
        targetEnvironmentId: mac,
      }),
    ).toEqual({ include: false });
    expect(
      resolveFaviconPathForMember({
        faviconPath: "\\Users\\alex\\Pictures\\logo.png",
        sourceEnvironmentId: linux,
        sourceWorkspaceRoot: "C:\\Users\\alex\\code\\weavewing",
        targetEnvironmentId: linux,
      }),
    ).toEqual({ include: true, faviconPath: "\\Users\\alex\\Pictures\\logo.png" });
  });
});
