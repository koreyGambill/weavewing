import { ProviderInstanceId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  collectFollowUpProviders,
  compactionBlocksSteering,
  resolveFollowUpBehavior,
} from "./composerDispatch.ts";

it("resolves follow-up behavior from per-provider overrides and active steering support", () => {
  expect(
    resolveFollowUpBehavior({
      defaultBehavior: "auto",
      providerInstanceId: "claudeAgent",
      supportsActiveSteering: true,
    }),
  ).toBe("steer");
  expect(
    resolveFollowUpBehavior({
      defaultBehavior: "auto",
      providerInstanceId: "antigravity",
      supportsActiveSteering: false,
    }),
  ).toBe("queue");
  expect(
    resolveFollowUpBehavior({
      defaultBehavior: "auto",
      byProvider: { antigravity: "steer", claudeAgent: "queue" },
      providerInstanceId: "antigravity",
      supportsActiveSteering: false,
    }),
  ).toBe("steer");
  expect(
    resolveFollowUpBehavior({
      defaultBehavior: "auto",
      byProvider: { antigravity: "steer", claudeAgent: "queue" },
      providerInstanceId: "claudeAgent",
      supportsActiveSteering: true,
    }),
  ).toBe("queue");
  expect(
    resolveFollowUpBehavior({
      defaultBehavior: "queue",
      providerInstanceId: "claudeAgent",
      supportsActiveSteering: true,
    }),
  ).toBe("queue");
  expect(
    resolveFollowUpBehavior({
      defaultBehavior: "steer",
      providerInstanceId: "antigravity",
      supportsActiveSteering: false,
    }),
  ).toBe("steer");
});

it("deduplicates enabled providers and retains saved overrides for Follow-up Settings", () => {
  const claude = ProviderInstanceId.make("claudeAgent");
  const agy = ProviderInstanceId.make("antigravity");
  const disabled = ProviderInstanceId.make("cursor");
  const offline = ProviderInstanceId.make("offline-provider");

  expect(
    collectFollowUpProviders({
      providers: [
        { instanceId: claude, displayName: "Claude", enabled: true, supportsActiveSteering: true },
        { instanceId: claude, displayName: "Claude", enabled: false, supportsActiveSteering: true },
        {
          instanceId: agy,
          displayName: "Antigravity",
          enabled: false,
          supportsActiveSteering: false,
        },
        {
          instanceId: disabled,
          displayName: "Cursor",
          enabled: false,
          supportsActiveSteering: true,
        },
      ],
      overrides: { [agy]: "steer", [offline]: "queue" },
    }),
  ).toEqual([
    { instanceId: claude, displayName: "Claude", supportsActiveSteering: true },
    { instanceId: agy, displayName: "Antigravity", supportsActiveSteering: false },
    { instanceId: offline, displayName: "offline-provider", supportsActiveSteering: undefined },
  ]);
});

it("blocks steering for explicit compaction, and for automatic compaction unless the provider takes steers then", () => {
  const during = (
    text: string | undefined,
    attachments: ReadonlyArray<unknown> = [],
    steersDuringCompaction = true,
  ) =>
    compactionBlocksSteering({
      compactCommandIsActive: false,
      compactionRunning: true,
      steersDuringCompaction,
      run: { userMessageId: "user" },
      messages: [
        ...(text === undefined ? [] : [{ id: "user", text, attachments }]),
        { id: "later", text: "/compact" },
      ],
    });

  for (const text of ["/compact", "  /COMPACT  ", "/compact keep the debugging notes"]) {
    expect(during(text)).toBe(true);
  }
  for (const text of ["Read the code", "/compactify", "please /compact", undefined]) {
    expect(during(text)).toBe(false);
  }
  expect(during("/compact", [{}])).toBe(false);
  expect(during("Read the code", [], false)).toBe(true);

  expect(
    compactionBlocksSteering({
      compactCommandIsActive: true,
      compactionRunning: false,
      steersDuringCompaction: true,
      run: undefined,
      messages: undefined,
    }),
  ).toBe(true);
  expect(
    compactionBlocksSteering({
      compactCommandIsActive: false,
      compactionRunning: false,
      steersDuringCompaction: false,
      run: { userMessageId: "user" },
      messages: [{ id: "user", text: "/compact" }],
    }),
  ).toBe(false);
});
