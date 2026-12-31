import { DEFAULT_SERVER_SETTINGS, ProjectId, type ServerSettings } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { explainsFullAccess, fullAccessNoticeText } from "./fullAccessNotice.ts";

const projectId = ProjectId.make("project");
const computer = (settings: Partial<ServerSettings> = {}, config: object = {}) => ({
  awaitsFirstMessage: true,
  settings: { ...DEFAULT_SERVER_SETTINGS, ...settings },
  ...config,
});
const newcomer = {
  configs: [computer()],
  projectId,
  runtimeMode: "full-access",
  provider: {},
  isRetry: false,
} as const;

describe("explainsFullAccess", () => {
  it("explains before the very first message", () => {
    expect(explainsFullAccess(newcomer)).toBe(true);
  });

  it("never reaches somebody who has threads, or may have some", () => {
    const { awaitsFirstMessage: _absent, ...older } = computer();
    expect(explainsFullAccess({ ...newcomer, configs: [older] })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, configs: [computer(), older] })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, configs: null })).toBe(false);
    expect(explainsFullAccess({ ...newcomer, configs: [] })).toBe(false);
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

  it("stays away from an agent that runs such a thread in Supervised", () => {
    const provider = { supportedRuntimeModes: ["approval-required", "auto"] as const };
    expect(explainsFullAccess({ ...newcomer, provider })).toBe(false);
  });

  it("comes back while an answer reached only some threads", () => {
    const configs = [computer({ defaultRuntimeMode: "approval-required" })];
    const answered = { ...newcomer, configs, runtimeMode: "approval-required" } as const;
    expect(explainsFullAccess(answered)).toBe(false);
    expect(explainsFullAccess({ ...answered, isRetry: true })).toBe(true);
  });
});

describe("fullAccessNoticeText", () => {
  it("names a computer that is not in front of the user", () => {
    expect(fullAccessNoticeText({}, null).body).toContain("on this computer.");
    expect(fullAccessNoticeText({}, "Studio").body).toContain("on Studio.");
  });

  it("offers to ask only for an agent that can", () => {
    expect(fullAccessNoticeText({}, null).ask).toBe("Ask me first");
    for (const agent of [
      { displayName: "Cursor", asksForApproval: false },
      { displayName: "Cursor", supportedRuntimeModes: ["auto", "full-access"] as const },
    ])
      expect(fullAccessNoticeText(agent, null)).toMatchObject({
        title: "The agent might not ask first.",
        body: expect.stringContaining("Cursor decides by itself when to ask."),
        ask: null,
      });
  });
});
