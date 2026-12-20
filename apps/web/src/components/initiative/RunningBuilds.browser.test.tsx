import { EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { EnvironmentPresentation } from "../../state/environments";
import { AnchoredToastProvider } from "../ui/toast";
import { RunningBuilds } from "./RunningBuilds";

const servers = vi.hoisted(() => ({ useEnvironments: vi.fn() }));
vi.mock("../../state/environments", () => servers);
vi.mock("../../state/session", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentSession: {
      initialConfigValueAtom: (id: string) =>
        Atom.make(
          id === "pending"
            ? null
            : {
                environment: { serverVersion: "1.4.0" },
                sourceCommit: id === "home" ? commit : other,
              },
        ),
    },
  };
});

const commit = "0123456789abcdef0123456789abcdef01234567";
const other = "fedcba9876543210fedcba9876543210fedcba98";

function server(
  id: string,
  label: string,
  phase: EnvironmentPresentation["connection"]["phase"],
  sourceCommit: string,
): EnvironmentPresentation {
  return {
    environmentId: EnvironmentId.make(id),
    label,
    displayUrl: `https://${id}.example`,
    entry: { enabled: true } as EnvironmentPresentation["entry"],
    connection: { phase, error: null, traceId: null },
    serverConfig: {
      environment: { serverVersion: "1.4.0" },
      sourceCommit,
    } as EnvironmentPresentation["serverConfig"],
  };
}

function setup() {
  servers.useEnvironments.mockReset().mockReturnValue({
    environments: [
      server("cached", "Laptop", "reconnecting", commit),
      server("home", "Laptop", "connected", other),
      server("pending", "Restarting", "connected", commit),
      server("work", "Laptop", "connected", other),
    ],
  });
}

const reports = [
  {
    sequence: 12,
    correctedBySequence: 14,
    occurredAt: "2026-12-01T00:00:00.000Z",
    revision: commit,
  },
  { sequence: 13, occurredAt: "2026-12-02T00:00:00.000Z", revision: "build-27" },
  { sequence: 14, occurredAt: "2026-12-03T00:00:00.000Z", revision: commit.slice(0, 9) },
];

async function compare(sequence: number) {
  await page.getByRole("combobox", { name: "Compare a reported revision" }).click();
  await page.getByRole("option", { name: new RegExp(`^Entry #${sequence} `) }).click();
}

it("reads live builds only while open and compares a chosen report without guessing", async () => {
  setup();
  await using screen = await render(
    <AnchoredToastProvider>
      <RunningBuilds reports={reports} />
    </AnchoredToastProvider>,
  );
  await expect.element(screen.getByRole("button", { name: "Running builds" })).toBeVisible();
  expect(servers.useEnvironments).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Running builds" }).click();
  const list = screen.getByRole("region", { name: "Running builds" });
  const home = list.getByRole("button", {
    name: `Copy Laptop (https://home.example) revision ${commit}`,
  });
  await expect.element(home).toHaveTextContent(commit.slice(0, 12));
  await expect
    .element(
      list.getByRole("button", { name: `Copy Laptop (https://work.example) revision ${other}` }),
    )
    .toBeVisible();
  await expect.element(list.getByText("Build unknown").first()).toBeVisible();
  const restarting = list.getByRole("listitem").filter({ hasText: "Restarting" });
  await expect.element(restarting.getByText("Build unknown")).toBeVisible();
  expect(restarting.element().textContent).not.toContain("1.4.0");
  expect(list.getByRole("button", { name: /cached\.example/ }).elements()).toHaveLength(0);

  await compare(12);
  await expect.element(list.getByText("Entry #14 corrected this report.")).toBeVisible();
  await expect.element(list.getByText("Same commit as entry #12")).toBeVisible();
  await expect.element(list.getByText("Different commit from entry #12")).toBeVisible();
  await expect
    .element(list.getByText("A different commit may still include the change."))
    .toBeVisible();

  await compare(14);
  await expect.element(list.getByText("Starts with entry #14's prefix")).toBeVisible();
  await expect.element(list.getByText(/a commit prefix\.$/)).toBeVisible();
  await expect.element(list.getByText(/^Same commit/)).not.toBeInTheDocument();

  await compare(13);
  await expect.element(list.getByText(/which cannot be compared/)).toBeVisible();
  await expect.element(list.getByRole("list").getByText(/entry #13$/)).not.toBeInTheDocument();

  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await home.click();
  expect(write).toHaveBeenCalledWith(commit);
});
