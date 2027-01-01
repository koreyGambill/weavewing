import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { getClientSettingsPath } from "./clientSettings.ts";

it.effect("says where the app's own settings are stored", () =>
  Effect.gen(function* () {
    assert.equal(yield* getClientSettingsPath.handler(undefined), "/home/me/client-settings.json");
  }).pipe(
    Effect.provide(
      Layer.mock(DesktopEnvironment.DesktopEnvironment, {
        clientSettingsPath: "/home/me/client-settings.json",
      }),
    ),
  ),
);
