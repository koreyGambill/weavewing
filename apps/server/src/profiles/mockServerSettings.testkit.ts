import type { ServerSettings, ServerSettingsError } from "@weave/contracts";
import type * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerSettingsService } from "../serverSettings.ts";
import { oneProfileSettings } from "./ProfileSettings.ts";

/** Stands in for the settings service with what a test gives. There is one profile. */
export const mockServerSettings = (
  settings: Partial<ServerSettingsService["Service"]> & {
    readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
  },
) =>
  Layer.mock(ServerSettingsService)({
    ...oneProfileSettings(settings.getSettings, settings.updateSettings),
    ...settings,
  });
