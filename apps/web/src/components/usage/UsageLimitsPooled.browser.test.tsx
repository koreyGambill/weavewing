import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@weave/contracts";
import { CHATGPT_USAGE_URL } from "@weave/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { fakeTimers, render } from "../../../test/render";
import { SIDEBAR_USAGE_PINS_KEY } from "./sidebarUsagePins";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(screen.getByText("View usage in ChatGPT with your connected account."))
      .toBeVisible();
  });
});

function weeklyAt86(): ServerProvider {
  return {
    ...managedChatGpt("codex_kg", "Codex (KG)"),
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 86,
          resetsAt: "2026-10-28T17:00:00.000Z",
          windowDurationMins: 7 * 24 * 60,
        },
      ],
      resetCredits: { availableCount: 1 },
    },
  };
}

describe("UsageLimitsPooled window card", () => {
  it("shows the share left by default, the share used on request, and the projected run-out", async () => {
    localStorage.removeItem(SIDEBAR_USAGE_PINS_KEY);
    using _timers = fakeTimers();
    vi.setSystemTime(Date.parse(checkedAt));
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        { entry: { target: { label: "Desk" } }, serverConfig: { providers: [weeklyAt86()] } },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("14%", { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText("left", { exact: true })).toBeVisible();
    // 86% in 95 hours leaves 14%, which lasts about 15.5 hours, before the reset in 73.
    await expect
      .element(screen.getByText("Runs out in 15h 27m at this pace", { exact: true }))
      .toBeVisible();

    // Left open past the projected time, the card stops claiming it is still to come.
    vi.advanceTimersByTime(16 * 60 * 60 * 1_000);
    await expect.element(screen.getByText(/^Runs out in/)).not.toBeInTheDocument();

    localStorage.setItem(SIDEBAR_USAGE_PINS_KEY, JSON.stringify({ measure: "used" }));
    window.dispatchEvent(new StorageEvent("storage", { key: SIDEBAR_USAGE_PINS_KEY }));
    await expect.element(screen.getByText("86%", { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText("used", { exact: true })).toBeVisible();
    localStorage.removeItem(SIDEBAR_USAGE_PINS_KEY);
  });

  it("stops saying a spent limit is out once its reset passes on an open panel", async () => {
    using _timers = fakeTimers();
    vi.setSystemTime(Date.parse(checkedAt));
    const spent = weeklyAt86();
    const usageLimits = spent.usageLimits!;
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              {
                ...spent,
                usageLimits: {
                  ...usageLimits,
                  windows: usageLimits.windows.map((w) => ({ ...w, usedPercent: 100 })),
                },
              },
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("Out until it resets")).toBeVisible();
    // The weekly window resets 3 days and an hour later.
    vi.advanceTimersByTime(74 * 60 * 60 * 1_000);
    await expect.element(screen.getByText("Out until it resets")).not.toBeInTheDocument();
  });

  it("fits a weekly card and its legend inside a docked panel's width", async () => {
    // A wide window with a narrow panel: the card must follow the panel, not the viewport.
    await page.viewport(1440, 900);
    const provider = weeklyAt86();
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        { entry: { target: { label: "Desk" } }, serverConfig: { providers: [provider] } },
      ],
    ]);
    await using screen = await render(
      <div style={{ width: 300 }}>
        <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />
      </div>,
    );

    await expect.element(screen.getByText("Weekly", { exact: true })).toBeVisible();
    const card = screen
      .getByText("Weekly", { exact: true })
      .element()
      .closest<HTMLElement>(".rounded-lg")!;
    const edge = card.getBoundingClientRect().right;
    for (const element of card.querySelectorAll<HTMLElement>("*")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0) continue;
      expect
        .soft(box.right, `${element.tagName} ${element.textContent}`)
        .toBeLessThanOrEqual(edge + 0.5);
    }
  });
});
