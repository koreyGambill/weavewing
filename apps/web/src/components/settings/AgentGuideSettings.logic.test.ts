import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@weave/contracts";
import { applyServerSettingsPatch } from "@weave/shared/serverSettings";
import { describe, expect, it, vi } from "vite-plus/test";

import { guideTopicState, planGuideTopicSwitch } from "./AgentGuideSettings.logic";
import { createScopedSettingsWriter } from "./scopedSettings";
import { resolveSettingsScope } from "./settingsScope";

const environment = (id: string, disabledGuideTopics: readonly string[]) => ({
  environmentId: EnvironmentId.make(id),
  label: id,
  connection: { phase: "connected" as const },
  serverConfig: { settings: { ...DEFAULT_SERVER_SETTINGS, disabledGuideTopics } },
});

describe("planGuideTopicSwitch", () => {
  it("changes only the switched topic in each environment's own list", () => {
    const laptop = environment("Laptop", ["design-choices"]);
    const server = environment("Server", []);
    const all = resolveSettingsScope({}, [], [laptop, server]);
    const writes = planGuideTopicSwitch(all, [laptop, server], "pages", false).serverWrites;
    expect(writes.map(({ label, patch }) => [label, patch])).toEqual([
      ["Laptop", { disabledGuideTopics: ["design-choices", "pages"] }],
      ["Server", { disabledGuideTopics: ["pages"] }],
    ]);
    const back = planGuideTopicSwitch(all, [laptop, server], "design-choices", true).serverWrites;
    expect(back.map(({ patch }) => patch)).toEqual([
      { disabledGuideTopics: [] },
      { disabledGuideTopics: [] },
    ]);
  });

  it("keeps both of two quick switches made before the copy catches up", async () => {
    let stored: ServerSettings = DEFAULT_SERVER_SETTINGS;
    const persistServer = vi.fn(async ({ input }: { input: { patch: ServerSettingsPatch } }) => {
      stored = applyServerSettingsPatch(stored, input.patch);
      return { _tag: "Success" as const, value: stored };
    });
    const copy = DEFAULT_SERVER_SETTINGS;
    const server = environment("Server", copy.disabledGuideTopics);
    const scope = resolveSettingsScope({}, [], [server]);
    const write = createScopedSettingsWriter(() => copy);
    await Promise.all(
      ["pages", "design-choices"].map((topic) =>
        write(
          [server],
          (current) => planGuideTopicSwitch(scope, current, topic, false),
          persistServer,
          vi.fn(),
        ),
      ),
    );
    expect(stored.disabledGuideTopics).toEqual(["pages", "design-choices"]);
  });
});

it("reports a topic off in some environments as mixed and on only when on everywhere", () => {
  const targets = [
    { settings: { disabledGuideTopics: ["pages"] } },
    { settings: { disabledGuideTopics: [] } },
  ];
  expect(guideTopicState(targets, "pages")).toEqual({ on: false, mixed: true });
  expect(guideTopicState(targets, "design-choices")).toEqual({ on: true, mixed: false });
  expect(guideTopicState([targets[0]!], "pages")).toEqual({ on: false, mixed: false });
});
