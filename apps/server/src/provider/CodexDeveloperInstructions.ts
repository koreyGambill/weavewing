import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@weave/provider-core/server/runtimeInstructions";

import {
  type PromptSections,
  SUGGESTED_PROMPT_SECTIONS,
  WEAVE_BROWSER_TOOL_INSTRUCTIONS,
  WEAVE_DEVICE_TOOL_INSTRUCTIONS,
  WEAVE_ORCHESTRATION_SECTIONS,
  WEAVE_REACTION_RULE,
} from "@weave/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

/** CodexAdapterV2 keeps these tools out of Code Mode, where Codex looks for every other Weave tool. */
const WEAVE_DIRECT_TOOL_INSTRUCTIONS =
  "Weave tools in your `mcp__weave_direct` namespace, such as `delegate_task`, are never in `ALL_TOOLS` or on `tools`. Call them directly, outside `exec`.";

export interface WeaveToolAvailability {
  readonly browser: boolean;
  readonly device: boolean;
  readonly questions?: boolean;
}

const normalizeAvailability = (
  availability: boolean | WeaveToolAvailability,
): WeaveToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

/** Instructions for unavailable tools would steer the model away from its remaining automation. */
const toolInstructions = (tools: WeaveToolAvailability): string =>
  [
    tools.browser ? WEAVE_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? WEAVE_DEVICE_TOOL_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");

export interface CodexRuntimeInfo {
  readonly model: string;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | WeaveToolAvailability = true,
  /** The turn opens a helper's task. Small models copy the rule's example instead of starting. */
  opensTask = false,
  promptSections: PromptSections = SUGGESTED_PROMPT_SECTIONS,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  const availability = normalizeAvailability(toolsAvailable);
  const tools = toolInstructions(availability);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...Object.fromEntries(
      WEAVE_ORCHESTRATION_SECTIONS.map((section, index) => [
        `weave_orchestration_${String(index + 1).padStart(2, "0")}`,
        {
          kind: "application" as const,
          value: opensTask ? section.replace(`${WEAVE_REACTION_RULE}\n`, "") : section,
        },
      ]),
    ),
    weave_direct_tools: { kind: "application", value: WEAVE_DIRECT_TOOL_INSTRUCTIONS },
    weave_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({ harness: "Codex", ...runtime }),
    },
    ...(tools ? { weave_tools: { kind: "application", value: tools } } : {}),
    // Its own entry: beside the browser and device blocks it outgrows the per-entry cap.
    ...(availability.questions && promptSections.questions !== null
      ? { weave_tools_questions: { kind: "application", value: promptSections.questions } }
      : {}),
    ...(availability.questions && promptSections.trackedAnswers !== null
      ? {
          weave_tools_tracked_answers: {
            kind: "application",
            value: promptSections.trackedAnswers,
          },
        }
      : {}),
  };
}
