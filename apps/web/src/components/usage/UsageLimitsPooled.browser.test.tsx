import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@weave/contracts";
import { CHATGPT_USAGE_URL } from "@weave/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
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

describe("UsageLimitsPooled window card", () => {
  it("fits a weekly card and its legend inside a docked panel's width", async () => {
    // A wide window with a narrow panel: the card must follow the panel, not the viewport.
    await page.viewport(1440, 900);
    const provider: ServerProvider = {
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
