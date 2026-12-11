import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

vi.mock(import("../../hooks/useTheme"), async (original) => ({
  ...(await original()),
  useRenderedAppearance: (() => "dark") as never,
}));

import { buildFileDiffEntries, getRenderablePatch } from "../../lib/diffRendering";
import { StyledDiffCodeView } from "./StyledDiffCodeView";

const shadow = () => document.querySelector("diffs-container")?.shadowRoot ?? null;

it("keeps a hovered line's number readable beside its add-comment button", async () => {
  const parsed = getRenderablePatch(
    [
      "diff --git a/checks.yml b/checks.yml",
      "--- a/checks.yml",
      "+++ b/checks.yml",
      "@@ -1,4 +1,5 @@",
      " one",
      " two",
      " three",
      " four",
      "+five",
      "",
    ].join("\n"),
  );
  if (parsed?.kind !== "files") throw new Error("Expected file diffs");
  const [entry] = buildFileDiffEntries(parsed.files);
  await using _screen = await render(
    <StyledDiffCodeView
      className="h-[400px] w-[700px]"
      items={[{ type: "diff", id: entry!.fileKey, fileDiff: entry!.fileDiff, version: 0 }]}
      options={{
        theme: "pierre-dark",
        diffStyle: "unified",
        enableLineSelection: true,
        enableGutterUtility: true,
        onGutterUtilityClick: () => {},
      }}
    />,
    { router: false },
  );
  await expect
    .poll(() => shadow()?.querySelector('[data-line][data-line-type="change-addition"]') ?? null, {
      timeout: 10_000,
    })
    .not.toBeNull();
  const line = shadow()!.querySelector<HTMLElement>(
    '[data-line-type="change-addition"][data-line]',
  )!;
  await userEvent.hover(line);
  await expect.poll(() => shadow()?.querySelector("[data-utility-button]") ?? null).not.toBeNull();
  const button = shadow()!.querySelector("[data-utility-button]")!.getBoundingClientRect();
  const number = shadow()!
    .querySelector(
      '[data-column-number][data-line-type="change-addition"] [data-line-number-content]',
    )!
    .getBoundingClientRect();
  expect(button.left - number.right).toBeGreaterThan(1.5);
});
