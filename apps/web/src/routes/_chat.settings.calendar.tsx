import { createFileRoute } from "@tanstack/react-router";

import { CalendarSettings } from "../components/settings/CalendarSettings";

function SettingsCalendarRoute() {
  const { add } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <CalendarSettings
      adding={add === true}
      onAddingChange={(adding) =>
        void navigate({
          search: (previous) => {
            const { add: _add, ...rest } = previous;
            return adding ? { ...rest, add: true } : rest;
          },
          replace: true,
        })
      }
    />
  );
}

export const Route = createFileRoute("/_chat/settings/calendar")({
  // `add` opens the Add calendar dialog, so the command palette can link straight to it.
  validateSearch: (raw: Record<string, unknown>): { add?: true } =>
    raw.add === true || raw.add === "true" ? { add: true } : {},
  component: SettingsCalendarRoute,
});
