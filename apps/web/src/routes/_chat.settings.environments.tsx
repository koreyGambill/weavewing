import { createFileRoute } from "@tanstack/react-router";

// The Environments page lives at /settings/connections; the settings route redirects here.
export const Route = createFileRoute("/_chat/settings/environments")({});
