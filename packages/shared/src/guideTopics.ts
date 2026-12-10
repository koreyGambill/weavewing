/**
 * The topics the `guide` MCP tool serves, with the one line Settings and the topic list show.
 * The server holds each topic's text; a topic can be turned off in Settings.
 */
export const GUIDE_TOPICS = [
  {
    name: "pages",
    title: "Inline pages",
    summary:
      "Build an inline page with html_preview and html_render, and let the user answer on it.",
  },
  {
    name: "design-choices",
    title: "Design choices",
    summary:
      "Ask the user to choose between designs or approaches with design_ask, one mock per option.",
  },
] as const;

export type GuideTopicName = (typeof GUIDE_TOPICS)[number]["name"];
