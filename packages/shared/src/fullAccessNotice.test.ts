import { DEFAULT_SERVER_SETTINGS, ProjectId, type ServerSettings } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { explainsFullAccess } from "./fullAccessNotice.ts";

const projectId = ProjectId.make("project");
const computer = (settings: Partial<ServerSettings> = {}, config: object = {}) => ({
  awaitsFirstMessage: true,
  settings: { ...DEFAULT_SERVER_SETTINGS, ...settings },
  ...config,
});
const newcomer = {
  configs: [computer()],
  hasStartedThread: false,
  projectId,
  runtimeMode: "full-access",
  provider: {},
  canSave: true,
} as const;

describe("explainsFullAccess", () => {
  it("explains before the very first message", () => {
    expect(explainsFullAccess(newcomer)).toBe(true);
  });

  it("never reaches somebody who has threads, or may have some", () => {
    const { awaitsFirstMessage: _absent, ...older } = computer();
    expect(explainsFullAccess({ ...newcomer, configs: [older] })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, configs: [computer(), older] })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, configs: [computer(), null] })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, configs: [] })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, hasStartedThread: true })).toBe(false);
  });

  it("stays away once it is answered", () => {
    const answered = computer({ fullAccessExplained: true });
    expect(explainsFullAccess({ ...newcomer, configs: [answered] })).toBe(false);
  });

  it("stays away where full access is not the user's own default", () => {
    const asking = computer({ defaultRuntimeMode: "approval-required" });
    const override = computer({
      projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: "full-access" } },
    });
    const policy = { organization: "Example", lockedSettings: [], limits: {} };
    const locked = { ...policy, lockedSettings: ["defaultRuntimeMode"] };
    const capped = { ...policy, limits: { maxRuntimeMode: "full-access" } };
    for (const config of [
      asking,
      override,
      computer({}, { managedPolicy: locked }),
      computer({}, { managedPolicy: capped }),
    ])
      expect(explainsFullAccess({ ...newcomer, configs: [config] })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, runtimeMode: "auto" })).toBe(false);
  });

  it("offers nothing that cannot be done", () => {
    expect(explainsFullAccess({ ...newcomer, canSave: false })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, provider: null })).toBe(false);
    expect(
      explainsFullAccess({ ...newcomer, provider: { supportedRuntimeModes: ["full-access"] } }),
    ).toBe(false);
  });
});
