import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { WEAVE_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./weave.ts";

const SettingsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeSettings = Schema.decodeEffect(SettingsJson);
const encodeSettings = Schema.encodeEffect(SettingsJson);

const superviseThreads = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settingsPath = (yield* Path.Path).join(WEAVE_HOME, "userdata/settings.json");
  const original = yield* fs.readFileString(settingsPath);
  const settings = yield* decodeSettings(original);
  yield* fs.writeFileString(
    settingsPath,
    yield* encodeSettings({ ...settings, defaultRuntimeMode: "approval-required" }),
  );
  return fs.writeFileString(settingsPath, original);
});

test(
  "Sending over a waiting approval asks before it declines the tool call",
  WEB,
  async ({ weave, app, screen, browser }) => {
    const restore = await runPromise(superviseThreads);
    try {
      const project = await weave.project("demo");
      const waiting = (title: string) =>
        weave.thread({ project, title, messages: ["Change the file"], model: "approval" });
      const thread = await waiting("Waiting work");
      const declined = await waiting("Declined work");
      await weave.open(thread);
      const approve = screen.getByRole("button", "Approve", { exact: true });
      await expect(approve).toBeVisible({ timeout: 90_000 });
      const composer = screen.getByRole("textbox");
      const question = screen.getByRole("alertdialog", "Decline this tool call and send?");
      const answerFirst = screen.getByRole("button", "Answer tool call");

      await composer.fill("Use another file");
      await composer.press("Enter");
      await app.screenshot("sent");
      await expect(question).toBeVisible();
      await expect(question).toContainText("let it run a command");
      // Enter on the open question takes the choice that loses nothing.
      await browser.keyboard.press("Enter");
      await expect(question).not.toBeVisible();
      await expect(composer).toContainText("Use another file");
      await expect(approve).toBeVisible();

      await browser.setViewport({ width: 390, height: 780 });
      await browser.emulateMedia({ colorScheme: "light" });
      await screen.getByRole("button", "Steer message").tap();
      await expect(answerFirst).toBeVisible();
      await app.screenshot("narrow-light");
      await browser.emulateMedia({ colorScheme: "dark" });
      await app.screenshot("narrow-dark");
      await browser.setViewport({ width: 1280, height: 800 });
      await app.screenshot("wide-dark");

      await screen.getByRole("button", "Queue message").tap();
      await expect(screen.getByRole("button", "Edit queued message")).toBeVisible();
      await expect(approve).toBeVisible();

      const [, environmentId] = new URL(await browser.evaluate("location.href")).pathname.split(
        "/",
      );
      await app.open(`/${environmentId}/${declined.threadId}`);
      await expect(screen.getByRole("heading", "Declined work")).toBeVisible({ timeout: 90_000 });
      await expect(approve).toBeVisible();
      await composer.fill("Stop and use this one");
      await composer.press("Enter");
      await screen.getByRole("button", "Send and decline").tap();
      await expect(composer).not.toContainText("Stop and use this one");
      await expect(screen.getByText("Stop and use this one")).toBeVisible();
      await app.screenshot("declined");
    } finally {
      await runPromise(restore);
    }
  },
);
