import { expect, it } from "vite-plus/test";

import { compactionBlocksSteering, sendWaitsForProviderSwitch } from "./composerDispatch.ts";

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

it("waits for the active run when a send picks another provider, unless it restarts", () => {
  const codex = { instanceId: "codex" };
  const claude = { instanceId: "claude" };
  const waits = (
    selection: { readonly instanceId: string } | undefined,
    activeProviderInstanceId: string | null,
    dispatchMode?: "auto" | "queue" | "steer" | "restart",
  ) => sendWaitsForProviderSwitch({ activeProviderInstanceId, selection, dispatchMode });

  expect(waits(claude, "codex")).toBe(true);
  expect(waits(claude, "codex", "steer")).toBe(true);
  expect(waits(claude, "codex", "auto")).toBe(true);
  expect(waits(claude, "codex", "restart")).toBe(false);
  expect(waits(codex, "codex")).toBe(false);
  expect(waits(claude, null)).toBe(false);
  expect(waits(undefined, "codex")).toBe(false);
});
