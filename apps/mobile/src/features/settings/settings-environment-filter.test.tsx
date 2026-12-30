import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import {
  SettingsEnvironmentFilterProvider,
  useSettingsEnvironmentFilter,
} from "./settings-environment-filter";

vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/environment-labels", () => ({ environmentLabelsAtom: {} }));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../state/project-grouping", () => ({
  DEFAULT_MOBILE_PROJECT_GROUPING_SETTINGS: { sidebarProjectGroupingMode: "repository" },
  useMobileProjectGroupingSettings: () => ({ sidebarProjectGroupingMode: "repository" }),
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: () => [] } }));
vi.mock("../../state/preferences", () => ({ mobilePreferencesAtom: {} }));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsAtom: {} },
}));
vi.mock("../../state/projects", () => ({ environmentProjects: { projectsAtom: {} } }));

it("reads the cleared project scope after closing and reopening Settings", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  function Filter() {
    const filter = useSettingsEnvironmentFilter();
    const [scope, setScope] = useState("");
    return (
      <>
        <button onClick={() => filter.selectProject("fixture")}>Select project</button>
        <button
          onClick={() => setScope(filter.readCurrentFilter().selectedProjectKey ?? "All projects")}
        >
          Read current scope
        </button>
        <output>{scope}</output>
      </>
    );
  }

  const render = (open: boolean) =>
    act(() =>
      root.render(
        <SettingsEnvironmentFilterProvider open={open}>
          {open ? <Filter /> : null}
        </SettingsEnvironmentFilterProvider>,
      ),
    );

  try {
    await render(true);
    await act(() => container.querySelector("button")?.click());
    await act(() => container.querySelectorAll("button")[1]?.click());
    expect(container.querySelector("output")?.textContent).toBe("fixture");

    await render(false);
    await render(true);
    await act(() => container.querySelectorAll("button")[1]?.click());
    expect(container.querySelector("output")?.textContent).toBe("All projects");
  } finally {
    await act(() => root.unmount());
  }
});
