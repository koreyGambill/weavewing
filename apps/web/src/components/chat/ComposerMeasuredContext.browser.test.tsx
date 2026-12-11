import type { ProviderTurnContextBreakdown } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { ComposerMeasuredContext } from "./ComposerMeasuredContext";

const breakdown = (
  overrides: Partial<ProviderTurnContextBreakdown> = {},
): ProviderTurnContextBreakdown => ({
  measuredAt: "2026-12-11T00:00:00.000Z",
  totalTokens: 98_400,
  windowTokens: 1_000_000,
  autoCompactThreshold: 967_000,
  categories: {
    systemPrompt: 6_200,
    tools: 13_800,
    mcp: 61_500,
    instructions: 11_900,
    skills: 4_100,
    agents: 900,
    conversation: 0,
    other: 0,
  },
  deferredTokens: 2_400,
  mcpServers: [
    {
      name: "claude.ai Metrics",
      connector: true,
      tokens: 54_800,
      deferredTokens: 0,
      tools: 112,
      loadedTools: 112,
    },
    {
      name: "tracker",
      connector: false,
      tokens: 3_100,
      deferredTokens: 0,
      tools: 14,
      loadedTools: 14,
    },
  ],
  ...overrides,
});

it("shows Claude's categories, each server's cost and connectors, labelled as measured", async () => {
  await using screen = await render(<ComposerMeasuredContext breakdown={breakdown()} />);
  await expect.element(screen.getByText("Measured by Claude")).toBeVisible();
  const legend = screen.container.querySelector("dl")?.textContent ?? "";
  expect(legend).toContain("MCP62k");
  expect(legend).toContain("Instructions12k");
  expect(legend).not.toContain("Conversation");
  const servers = screen.getByRole("list", { name: "MCP servers" }).element().textContent ?? "";
  expect(servers).toContain("claude.ai · 112 of 112 loaded");
  expect(servers).toContain("55k");
  expect(servers).toContain("tracker");
  expect(screen.container.textContent).not.toContain("Tool search is off");
});

it("says when Claude reports tool search is off and why, or that the cause is not known", async () => {
  await using screen = await render(
    <ComposerMeasuredContext
      breakdown={breakdown({
        toolSearch: {
          enabled: false,
          reason: "Tool search is off for this conversation: the endpoint refused it.",
        },
      })}
    />,
  );
  await expect
    .element(
      screen.getByText(
        "Claude reports tool search is off for this session, so every MCP tool's full definition loads at the start. Claude reported: Tool search is off for this conversation: the endpoint refused it.",
      ),
    )
    .toBeVisible();

  await screen.rerender(
    <ComposerMeasuredContext
      breakdown={breakdown({ toolSearch: { enabled: false, reason: "standard_mode" } })}
    />,
  );
  await expect
    .element(
      screen.getByText(
        "Claude reports tool search is off for this session (cause not known), so every MCP tool's full definition loads at the start.",
      ),
    )
    .toBeVisible();
});

/** The hue, in degrees, of a CSS colour as the browser paints it. */
function paintedHue(color: string) {
  const context = document.createElement("canvas").getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((value) => value / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return 0;
  const hue =
    max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return (hue * 60 + 360) % 360;
}

it("paints MCP and Instructions in clearly different hues", async () => {
  await using screen = await render(<ComposerMeasuredContext breakdown={breakdown()} />);
  await expect.element(screen.getByText("Measured by Claude")).toBeVisible();
  const swatch = (label: string) =>
    getComputedStyle(
      [...screen.container.querySelectorAll("dt")]
        .find((term) => term.textContent === label)!
        .parentElement!.querySelector("span")!,
    ).backgroundColor;
  const gap = Math.abs(paintedHue(swatch("MCP")) - paintedHue(swatch("Instructions")));
  expect(Math.min(gap, 360 - gap)).toBeGreaterThan(60);
});
