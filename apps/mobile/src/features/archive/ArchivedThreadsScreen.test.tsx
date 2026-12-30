import { EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { ArchivedThreadGroup } from "./archivedThreadList";

const passThrough = vi.hoisted(() => (props: { children?: ReactNode }) => props.children);

vi.mock("react-native", () => ({
  Pressable: passThrough,
  View: passThrough,
  useWindowDimensions: () => ({ width: 390 }),
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: passThrough,
  useNativeGesture: () => ({}),
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: (props: {
    data: ReadonlyArray<{ key: string }>;
    renderItem: (row: { item: { key: string } }) => ReactNode;
  }) =>
    props.data.map((item) => (
      <section key={item.key} data-key={item.key}>
        {props.renderItem({ item })}
      </section>
    )),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: () => {} }) }));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: passThrough }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { name: string }) => <i data-icon={props.name} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
}));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));
vi.mock("../../state/project-grouping", () => ({
  useMobileProjectGroupingSettings: () => ({ sidebarProjectGroupingMode: "repository" }),
}));
vi.mock("../home/homeThreadList", () => ({
  buildHomeProjectScopes: () => [],
  buildPresentedProjectByKey: () => new Map(),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => false }));
vi.mock("../../state/presentation", () => ({ useEnvironmentPresentation: () => ({}) }));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThread: () => () => {} }));
vi.mock("../home/thread-swipe-actions", () => ({ ThreadSwipeable: passThrough }));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreenContent: passThrough }));

import { ArchivedThreadsScreen } from "./ArchivedThreadsScreen";

it("shows the branch icon only beside a branch, and names the computer once per project", async () => {
  const environmentId = EnvironmentId.make("test-env");
  const thread = (id: string, branch: string | null) => ({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    branch,
    archivedAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  const group = {
    key: "project",
    project: {
      environmentId,
      id: ProjectId.make("project"),
      title: "Example",
      workspaceRoot: "/repo",
    },
    threads: [thread("plain", null), thread("branched", "feature/one")],
  } as unknown as ArchivedThreadGroup;
  const container = document.createElement("div");
  const root = createRoot(container);
  const ignore = () => {};
  await act(async () =>
    root.render(
      <ArchivedThreadsScreen
        environments={[{ environmentId, label: "Workstation" }]}
        error={null}
        groups={[group]}
        isLoading={false}
        searchQuery=""
        selectedEnvironmentId={null}
        sortOrder="newest"
        onDeleteThread={ignore}
        onEnvironmentChange={ignore}
        onRefresh={ignore}
        onSearchQueryChange={ignore}
        onSortOrderChange={ignore}
        onUnarchiveThread={ignore}
      />,
    ),
  );
  const row = (id: string) => container.querySelector(`[data-key="${environmentId}:${id}"]`)!;
  const branchIcon = '[data-icon="arrow.triangle.branch"]';
  expect(row("plain").querySelector(branchIcon)).toBeNull();
  expect(row("branched").querySelector(branchIcon)).not.toBeNull();
  expect(row("branched").textContent).toBe("branchedfeature/one");
  expect(container.textContent?.match(/Workstation/g)).toHaveLength(1);
  await act(async () => root.unmount());
});
