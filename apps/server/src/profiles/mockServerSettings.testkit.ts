import * as Layer from "effect/Layer";

import { ServerSettingsService } from "../serverSettings.ts";
import { oneProfileSettings } from "./ProfileSettings.ts";

/** Stands in for the settings service with what a test gives. There is one profile. */
export const mockServerSettings = (
  settings: Partial<ServerSettingsService["Service"]> &
    Pick<ServerSettingsService["Service"], "getSettings">,
) =>
  Layer.mock(ServerSettingsService)({
    ...oneProfileSettings(settings.getSettings, settings.updateSettings),
    ...settings,
  });
