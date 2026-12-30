import { PrimaryConnectionTarget } from "@weave/client-runtime/connection";
import { EnvironmentId, UsageDay } from "@weave/contracts";
import * as Option from "effect/Option";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const ids = ["one", "two"].map((id) => EnvironmentId.make(id));

vi.mock("../connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make(() => ({ isReady: true, entries: entries() })),
      networkStatusValueAtom: Atom.make("online"),
    },
  };
});
vi.mock("./presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentPresentations: {
      presentationsAtom: Atom.make(
        () =>
          new Map(
            [...entries()].map(([id, entry]) => [
              id,
              {
                entry,
                connection: { phase: "available", error: null, traceId: null },
                serverConfig: null,
              },
            ]),
          ),
      ),
    },
  };
});
vi.mock("./server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { serverEnvironment: { configValueAtom: Atom.family(() => Atom.make(null)) } };
});
vi.mock("./session", () => ({ environmentSession: {} }));
vi.mock("./atom-registry", () => ({ appAtomRegistry: {} }));

import { useEnvironments, useMentionableEnvironments } from "./environments";
import { useUsage } from "./usage";

/** Two servers that share a name, such as an installed and a test version on one computer. */
function entries() {
  return new Map(
    ids.map((environmentId) => [
      environmentId,
      {
        target: new PrimaryConnectionTarget({
          environmentId,
          label: "Workstation",
          httpBaseUrl: `https://${environmentId}.example.test`,
          wsBaseUrl: `wss://${environmentId}.example.test`,
        }),
        profile: Option.none(),
        enabled: true,
      },
    ]),
  );
}

it("tells two servers of one name apart in Settings and Usage, and mentions them by name", async () => {
  const seen: Record<string, ReadonlyArray<string>> = {};
  function Names() {
    seen.settings = useEnvironments().environments.map(({ label }) => label);
    seen.usage = useUsage(
      {
        sinceDay: UsageDay.make("2026-12-01"),
        untilDay: UsageDay.make("2026-12-02"),
        timeZone: "UTC",
      },
      null,
      false,
    ).environments.map(({ label }) => label);
    seen.mentions = useMentionableEnvironments().map(({ label }) => label);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Names />));
  const distinct = ["one.example.test · Workstation", "two.example.test · Workstation"];
  expect(seen).toEqual({
    settings: distinct,
    usage: distinct,
    mentions: ["Workstation", "Workstation"],
  });
  await act(async () => root.unmount());
});
