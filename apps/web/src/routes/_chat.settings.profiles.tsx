import { createFileRoute, redirect } from "@tanstack/react-router";

import { isProfilesPageEnabled } from "../env";
import { ProfilesSettings } from "../profiles/ProfilesSettings";

export const Route = createFileRoute("/_chat/settings/profiles")({
  beforeLoad: () => {
    if (!isProfilesPageEnabled) throw redirect({ to: "/settings/general", replace: true });
  },
  component: ProfilesSettings,
});
