import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { ScriptState } from "./scripts/ScriptRow";

const AT = "2026-12-01T21:05:00";

it.each([
  ["24-hour", /21:05:00$/],
  ["12-hour", /9:05:00\sPM$/],
] as const)(
  "gives an exact time on the %s clock chosen in Settings",
  async (timestampFormat, time) => {
    const previous = getClientSettings();
    using _settings = { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
    __setClientSettingsForTests({ ...previous, timestampFormat });
    const run = { state: "succeeded", exitCode: 0, startedAt: AT, endedAt: AT, error: null };
    await using _screen = await render(
      <ScriptState run={run as never} nowMs={Date.parse(AT) + 60_000} />,
    );
    await userEvent.hover(page.getByText(/ · /));
    await expect.element(page.getByText(/1\/2026/)).toBeVisible();
    expect(page.getByText(/1\/2026/).element().textContent).toMatch(time);
  },
);
