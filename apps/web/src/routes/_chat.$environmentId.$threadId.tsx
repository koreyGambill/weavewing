import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns ChatView so draft promotion keeps it mounted.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  validateSearch: (search: Record<string, unknown>): { focusGoal?: string } =>
    typeof search.focusGoal === "string" ? { focusGoal: search.focusGoal } : {},
  component: () => null,
});
