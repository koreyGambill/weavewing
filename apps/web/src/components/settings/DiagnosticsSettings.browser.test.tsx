import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { noteThreadOpening, readThreadOpeningNotes } from "../chat/timelineOpeningNotes";

vi.mock(import("@weave/client-runtime/state/usage-access"), async (original) => ({
  ...(await original()),
  resolveUsageAccess: (() => ({
    canReadDiagnostics: true,
    isPending: false,
    error: null,
  })) as never,
}));
// None of the page's tables has arrived.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    error: null,
    isPending: true,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: { kind: "environment" },
    environment: {
      environmentId: "env",
      label: "MAC1",
      connection: { phase: "connected" },
      serverConfig: { environment: { capabilities: {} } },
    },
  })) as never,
}));
vi.mock("./ResourceTelemetryDiagnostics", () => ({ ResourceTelemetryDiagnostics: () => null }));

import { DiagnosticsSettingsPanel } from "./DiagnosticsSettings";

it("offers the notes about thread openings before its tables have loaded", async () => {
  noteThreadOpening({
    outcome: "corrected",
    afterMs: 500,
    fromEnd: 2_000,
    fromEndNow: 0,
    scrollTop: 0,
    listScroll: 0,
    contentHeight: 3_000,
    viewHeight: 800,
    rows: 30,
    drawnRows: 9,
    listLoaded: true,
    remembered: "nothing",
    rememberedOffset: 0,
    rememberedRowFound: false,
    restoring: false,
    following: true,
    find: false,
    citation: false,
    working: false,
    moreHistory: false,
    input: "none",
  });
  expect(readThreadOpeningNotes()).toHaveLength(1);
  await using screen = await render(<DiagnosticsSettingsPanel />);
  await expect.element(screen.getByText("Loading span names...")).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Copy notes" })).toBeVisible();
});
