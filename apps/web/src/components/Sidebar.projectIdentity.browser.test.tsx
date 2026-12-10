import appCss from "../index.css?inline";
import markSvg from "../../../../assets/weavewing/mark.svg?raw";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
} from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../state/entities";
import {
  useEnvironmentIdentities,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { projectFaviconUrlAtom } from "../state/assets";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { Sidebar as SidebarFrame, SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../state/assets", { spy: true });
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const LAPTOP = EnvironmentId.make("laptop-env");
const LINUX = EnvironmentId.make("linux-env");
const MARK_DATA_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markSvg)}`;

const projects: Project[] = [
  {
    id: ProjectId.make("proj-weavewing-laptop"),
    environmentId: LAPTOP,
    title: "weavewing",
    workspaceRoot: "/Users/alex/code/weavewing",
    repositoryIdentity: {
      canonicalKey: "github.com/alexdev/weavewing",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "git@github.com:alexDev/weavewing.git",
      },
      rootPath: "/Users/alex/code/weavewing",
      displayName: "alexDev/weavewing",
      provider: SourceControlProviderKind.make("github"),
      owner: "alexDev",
      name: "weavewing",
    },
    faviconPath: "assets/weavewing/mark.svg",
    projectIcon: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-11-26T15:03:07.744Z",
    updatedAt: "2026-12-01T20:08:09.515Z",
  },
  {
    id: ProjectId.make("proj-weavewing-linux"),
    environmentId: LINUX,
    title: "weavewing",
    workspaceRoot: "/home/devbox/code/weavewing",
    repositoryIdentity: {
      canonicalKey: "github.com/alexdev/weavewing",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/alexDev/weavewing.git",
      },
      rootPath: "/home/devbox/code/weavewing",
      displayName: "alexDev/weavewing",
      provider: SourceControlProviderKind.make("github"),
      owner: "alexDev",
      name: "weavewing",
    },
    faviconPath: null,
    projectIcon: { kind: "lucide", name: "globe-2", color: "green" },
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: "2026-11-17T13:57:08.446Z",
    archivedAt: null,
    createdAt: "2026-11-06T17:56:35.558Z",
    updatedAt: "2026-11-19T16:41:44.818Z",
  },
  {
    id: ProjectId.make("proj-xwing-laptop"),
    environmentId: LAPTOP,
    title: "xwing",
    workspaceRoot: "/Users/alex/code/xwing",
    repositoryIdentity: {
      canonicalKey: "github.com/alexdev/xwing",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "git@github.com:alexDev/xwing.git",
      },
      rootPath: "/Users/alex/code/xwing",
      displayName: "alexDev/xwing",
      provider: SourceControlProviderKind.make("github"),
      owner: "alexDev",
      name: "xwing",
    },
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-11-03T20:04:16.000Z",
    updatedAt: "2026-11-03T20:04:16.000Z",
  },
  {
    id: ProjectId.make("proj-xwing-linux"),
    environmentId: LINUX,
    title: "xwing",
    workspaceRoot: "/home/devbox/code/xwing",
    repositoryIdentity: {
      canonicalKey: "github.com/alexdev/xwing",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "git@github.com:alexdev/xwing",
      },
      rootPath: "/home/devbox/code/xwing",
      displayName: "alexdev/xwing",
      provider: SourceControlProviderKind.make("github"),
      owner: "alexdev",
      name: "xwing",
    },
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-11-05T22:28:26.991Z",
    updatedAt: "2026-11-05T22:28:26.991Z",
  },
  {
    id: ProjectId.make("proj-scratch-linux"),
    environmentId: LINUX,
    title: "No project",
    workspaceRoot: "/home/devbox/.weave/scratch",
    repositoryIdentity: null,
    faviconPath: null,
    projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    isScratch: true,
    createdAt: "2026-11-06T03:25:30.012Z",
    updatedAt: "2026-11-06T03:25:30.086Z",
  },
  {
    id: ProjectId.make("proj-code-linux"),
    environmentId: LINUX,
    title: "code",
    workspaceRoot: "/home/devbox/code",
    repositoryIdentity: null,
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-11-05T22:28:17.728Z",
    updatedAt: "2026-11-05T22:28:17.728Z",
  },
  {
    id: ProjectId.make("proj-code-laptop"),
    environmentId: LAPTOP,
    title: "code",
    workspaceRoot: "/Users/alex/code",
    repositoryIdentity: null,
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-11-03T20:04:16.763Z",
    updatedAt: "2026-11-03T20:04:16.763Z",
  },
];

const threads = [
  makeThreadFixture({
    environmentId: LAPTOP,
    id: ThreadId.make("thread-ww-laptop"),
    projectId: ProjectId.make("proj-weavewing-laptop"),
    title: "Fix project icons (Laptop)",
    updatedAt: "2026-12-02T13:30:00.000Z",
    createdAt: "2026-12-02T13:30:00.000Z",
  }),
  makeThreadFixture({
    environmentId: LINUX,
    id: ThreadId.make("thread-ww-linux"),
    projectId: ProjectId.make("proj-weavewing-linux"),
    title: "Linux build pipeline (LinuxBox)",
    updatedAt: "2026-12-02T13:29:00.000Z",
    createdAt: "2026-12-02T13:29:00.000Z",
  }),
  makeThreadFixture({
    environmentId: LAPTOP,
    id: ThreadId.make("thread-xwing-laptop"),
    projectId: ProjectId.make("proj-xwing-laptop"),
    title: "Sync worktree env paths (Laptop)",
    updatedAt: "2026-12-02T13:28:00.000Z",
    createdAt: "2026-12-02T13:28:00.000Z",
  }),
  makeThreadFixture({
    environmentId: LINUX,
    id: ThreadId.make("thread-xwing-linux"),
    projectId: ProjectId.make("proj-xwing-linux"),
    title: "Linux container port check (LinuxBox)",
    updatedAt: "2026-12-02T13:27:00.000Z",
    createdAt: "2026-12-02T13:27:00.000Z",
  }),
  makeThreadFixture({
    environmentId: LAPTOP,
    id: ThreadId.make("thread-code-laptop"),
    projectId: ProjectId.make("proj-code-laptop"),
    title: "Release coordination workspace (Laptop code)",
    updatedAt: "2026-12-02T13:26:00.000Z",
    createdAt: "2026-12-02T13:26:00.000Z",
  }),
  makeThreadFixture({
    environmentId: LINUX,
    id: ThreadId.make("thread-code-linux"),
    projectId: ProjectId.make("proj-code-linux"),
    title: "Cross-repo status check (LinuxBox code)",
    updatedAt: "2026-12-02T13:25:00.000Z",
    createdAt: "2026-12-02T13:25:00.000Z",
  }),
  makeThreadFixture({
    environmentId: LINUX,
    id: ThreadId.make("thread-scratch-linux"),
    projectId: ProjectId.make("proj-scratch-linux"),
    title: "Quick scratchpad note (LinuxBox scratch)",
    updatedAt: "2026-12-02T13:24:00.000Z",
    createdAt: "2026-12-02T13:24:00.000Z",
  }),
];

function setupMocks(primaryEnvironmentId: EnvironmentId) {
  vi.mocked(useProjects).mockReturnValue(projects);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(primaryEnvironmentId);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: LAPTOP, label: "Laptop" },
    { environmentId: LINUX, label: "LinuxBox" },
  ] as never);
  vi.mocked(useEnvironmentMachines).mockReturnValue(
    new Map([
      [LAPTOP, "laptop"],
      [LINUX, "linux"],
    ]) as never,
  );
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        LAPTOP,
        {
          homeDirectory: "/Users/alex",
          scratchWorkspaceRoot: "/Users/alex/code",
          legacyScratchWorkspaceRoot: "/Users/alex/.weave/scratch",
          settings: { scratchStartDirectory: "~/code" },
          environment: { capabilities: { projectOrganization: true } },
        },
      ],
      [
        LINUX,
        {
          homeDirectory: "/home/devbox",
          scratchWorkspaceRoot: "/home/devbox/code",
          legacyScratchWorkspaceRoot: "/home/devbox/.weave/scratch",
          settings: { scratchStartDirectory: "~/code" },
          environment: { capabilities: { projectOrganization: true } },
        },
      ],
    ]) as never,
  );
  vi.mocked(projectFaviconUrlAtom).mockImplementation((target) =>
    Atom.make(target.faviconPath === "assets/weavewing/mark.svg" ? MARK_DATA_URL : null),
  );
}

describe("sidebar cross-machine project identity", () => {
  it("renders the same icon and short label on thread rows across machines", async () => {
    await page.viewport(380, 620);
    const previousSettings = getClientSettings();
    localStorage.setItem("weave:sidebar:group-by:v1", JSON.stringify("named"));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
    setupMocks(LINUX);
    try {
      await using screen = await render(
        <>
          <style>{appCss}</style>
          <SidebarProvider>
            <SidebarFrame collapsible="none" className="h-[620px] w-[340px]">
              <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
            </SidebarFrame>
          </SidebarProvider>
        </>,
      );
      await expect.element(screen.getByText("Fix project icons (Laptop)")).toBeVisible();
      await expect.element(screen.getByText("Linux build pipeline (LinuxBox)")).toBeVisible();

      const laptopRow = document.querySelector<HTMLElement>(
        `li[data-thread-item="${CSS.escape("laptop-env:thread-ww-laptop")}"]`,
      );
      const linuxRow = document.querySelector<HTMLElement>(
        `li[data-thread-item="${CSS.escape("linux-env:thread-ww-linux")}"]`,
      );
      expect(laptopRow?.querySelector("img")?.getAttribute("src")).toBe(MARK_DATA_URL);
      expect(linuxRow?.querySelector("img")?.getAttribute("src")).toBe(MARK_DATA_URL);
      expect(laptopRow?.textContent).toContain("weavewing");
      expect(laptopRow?.textContent).not.toContain("alexDev/weavewing");
      expect(linuxRow?.textContent).toContain("weavewing");

      const codeLaptopRow = document.querySelector<HTMLElement>(
        `li[data-thread-item="${CSS.escape("laptop-env:thread-code-laptop")}"]`,
      );
      expect(codeLaptopRow?.textContent).toContain("code");
      expect(codeLaptopRow?.textContent).not.toContain("No project");
    } finally {
      localStorage.removeItem("weave:sidebar:group-by:v1");
      __setClientSettingsForTests(previousSettings);
    }
  });

  it.each([
    { label: "Linux primary", primary: LINUX },
    { label: "Laptop primary", primary: LAPTOP },
  ])(
    "renders identical project folders and keeps ~/code separate from No project ($label)",
    async ({ primary }) => {
      await page.viewport(380, 620);
      const previousSettings = getClientSettings();
      localStorage.setItem("weave:sidebar:group-by:v1", JSON.stringify("project"));
      // This test asserts the activity order; the default is the fixed one.
      localStorage.setItem("weave:sidebar:thread-order", JSON.stringify("recency"));
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
      setupMocks(primary);
      try {
        await using screen = await render(
          <>
            <style>{appCss}</style>
            <SidebarProvider>
              <SidebarFrame collapsible="none" className="h-[620px] w-[340px]">
                <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
              </SidebarFrame>
            </SidebarProvider>
          </>,
        );
        await expect
          .element(screen.getByText("Release coordination workspace (Laptop code)"))
          .toBeVisible();

        const folderHeaders = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid="sidebar-project-folder"]'),
        );
        const folderNames = folderHeaders.map(
          (header) => header.querySelector("span.truncate")?.textContent?.trim() ?? "",
        );
        expect(folderNames).toEqual(["weavewing", "xwing", "code", "No project"]);

        // Both Mac primary and WSL primary show mark.svg for weavewing.
        const weavewingFolder = folderHeaders.find(
          (header) => header.querySelector("span.truncate")?.textContent?.trim() === "weavewing",
        );
        expect(weavewingFolder?.querySelector("img")?.getAttribute("src")).toBe(MARK_DATA_URL);
      } finally {
        localStorage.removeItem("weave:sidebar:group-by:v1");
        localStorage.removeItem("weave:sidebar:thread-order");
        __setClientSettingsForTests(previousSettings);
      }
    },
  );
});
