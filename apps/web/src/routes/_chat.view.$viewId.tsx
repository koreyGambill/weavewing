import { createFileRoute } from "@tanstack/react-router";

import { redirectLegacyViewLink } from "../legacyToolLinks";

export const Route = createFileRoute("/_chat/view/$viewId")({
  beforeLoad: ({ params, search, preload }) =>
    redirectLegacyViewLink(params.viewId, search, preload),
});
