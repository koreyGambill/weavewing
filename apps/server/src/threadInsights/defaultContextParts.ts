import type { DefaultContextItem, ProviderInteractionMode } from "@weave/contracts";
import {
  type PromptSections,
  SUGGESTED_PROMPT_SECTIONS,
  WEAVE_ORCHESTRATION_INSTRUCTIONS,
  weaveAcpPromptWithInstructions,
  weaveOrchestrationPrompt,
  weaveOrchestrationSystemPrompt,
} from "@weave/provider-core/server/orchestrationInstructions";
import { buildRuntimeInstructions } from "@weave/provider-core/server/runtimeInstructions";

import {
  claudePreparedContextEntries,
  claudeSystemPromptAppend,
} from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { buildCodexAdditionalContext } from "../provider/CodexDeveloperInstructions.ts";
import type { PreparedContext } from "./InstructionFootprints.ts";

export interface WeavePartInputs {
  readonly driver: string;
  readonly model: string;
  readonly reasoningEffort?: string | undefined;
  readonly interactionMode: ProviderInteractionMode;
  readonly hasWeaveMcp: boolean;
  readonly browserTools: boolean;
  readonly deviceTools: boolean;
  readonly questionTools?: boolean;
  readonly promptSections?: PromptSections | undefined;
}

export interface WeavePartGroup {
  readonly delivery: DefaultContextItem["delivery"];
  readonly source: string;
  readonly entries: PreparedContext["entries"];
}

export interface WeaveParts {
  readonly support: "exact" | "estimate" | "unsupported";
  readonly groups: ReadonlyArray<WeavePartGroup>;
}

const ACP_HARNESS: Readonly<Record<string, string>> = {
  grok: "Grok",
  fx: "fx",
  kiro: "Kiro",
  antigravity: "Antigravity",
  acpRegistry: "acpRegistry",
};

/**
 * What Weave adds before the user's message, built by the same functions each adapter calls.
 * Claude and Codex compose them in one exported function, so they are exact; the others
 * compose inside the adapter and are rebuilt here from the same pieces.
 */
export function weaveContextParts(input: WeavePartInputs): WeaveParts {
  const group = (
    delivery: WeavePartGroup["delivery"],
    source: string,
    ...entries: ReadonlyArray<readonly [string, string]>
  ): WeavePartGroup => ({
    delivery,
    source,
    entries: entries.map(([key, text]) => ({ key, text })),
  });
  const runtime = (harness: string, reasoningEffort?: string) =>
    buildRuntimeInstructions({ harness, model: input.model, reasoningEffort });
  switch (input.driver) {
    case "claudeAgent": {
      const append = claudeSystemPromptAppend({
        hasWeaveMcp: input.hasWeaveMcp,
        deviceTools: input.hasWeaveMcp && input.deviceTools,
        questionTools: input.hasWeaveMcp && input.questionTools === true,
        promptSections: input.promptSections,
      });
      const entries = claudePreparedContextEntries(append, input.promptSections);
      return {
        support: "exact",
        groups: [{ delivery: "every-turn", source: "Claude SDK systemPrompt.append", entries }],
      };
    }
    case "codex": {
      const context = buildCodexAdditionalContext(
        { model: input.model, reasoningEffort: input.reasoningEffort },
        {
          browser: input.browserTools,
          device: input.deviceTools,
          questions: input.questionTools === true,
        },
        false,
        input.promptSections,
      );
      const entries = Object.entries(context).map(([key, entry]) => ({ key, text: entry.value }));
      return {
        support: "exact",
        groups: input.hasWeaveMcp
          ? [{ delivery: "every-turn", source: "Codex turn/start.additionalContext", entries }]
          : [],
      };
    }
    case "opencode": {
      const orchestration = weaveOrchestrationSystemPrompt(
        input.hasWeaveMcp,
        input.deviceTools,
        input.questionTools,
        input.promptSections,
      );
      const text = [runtime("OpenCode"), ...(orchestration ? [orchestration] : [])].join("\n\n");
      return {
        support: "estimate",
        groups: [group("every-turn", "OpenCode session instructions", ["weave_session", text])],
      };
    }
    case "cursor": {
      const prompt = weaveOrchestrationPrompt({
        prompt: "",
        hasWeaveMcp: input.hasWeaveMcp,
        hasDeviceTools: input.deviceTools,
        hasQuestionTools: input.questionTools === true,
        promptSections: input.promptSections,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
      return {
        support: "estimate",
        groups: [
          group("first-prompt", "Prepended to the first prompt", ["weave_prompt", prompt]),
          group("every-turn", "Appended to each prompt", ["weave_runtime", runtime("Cursor")]),
        ],
      };
    }
    case "pi": {
      const { questions } = input.promptSections ?? SUGGESTED_PROMPT_SECTIONS;
      const text = [
        WEAVE_ORCHESTRATION_INSTRUCTIONS.trim(),
        ...(input.questionTools === true && questions !== null ? [questions] : []),
      ].join("\n\n");
      return {
        support: "estimate",
        groups: [group("every-turn", "Weave Pi extension", ["weave_orchestration", text])],
      };
    }
    case "muse":
      return {
        support: "estimate",
        groups: [
          group("every-turn", "Each turn's first input", [
            "weave_runtime",
            runtime("Muse Code", input.reasoningEffort),
          ]),
        ],
      };
  }
  const harness = ACP_HARNESS[input.driver];
  if (harness === undefined) return { support: "unsupported", groups: [] };
  const prompt = weaveAcpPromptWithInstructions({
    prompt: "",
    promptSections: input.promptSections,
    state: {
      interactionMode: input.interactionMode,
      hasWeaveMcp: input.hasWeaveMcp,
      hasDeviceTools: input.deviceTools,
      hasQuestionTools: input.questionTools === true,
    },
  });
  return {
    support: "estimate",
    groups: [
      group(
        "first-prompt",
        "First prompt, resent after compaction or a mode change",
        ["weave_prompt", prompt],
        ["weave_runtime", runtime(harness)],
      ),
    ],
  };
}

export type ToolExposure = "all" | "names" | "direct";

/** How much of Weave's MCP tool list a driver's model sees before it searches. */
export const toolExposure = (driver: string): ToolExposure =>
  driver === "claudeAgent"
    ? "names"
    : driver === "acpRegistry" || driver === "pi"
      ? "direct"
      : "all";

const NOT_VISIBLE_CLAUDE_CODEX: Readonly<
  Record<string, ReadonlyArray<{ readonly label: string; readonly why: string }>>
> = {
  claudeAgent: [
    {
      label: "Claude Code system prompt and built-in tools",
      why: "Set by the CLI preset; Weave only appends.",
    },
    {
      label: "Plugin agents, slash commands and hooks",
      why: "Claude Code lists them from its config folders.",
    },
    {
      label: "Auto memory, output style, hook context and your own MCP servers",
      why: "Loaded inside Claude Code, not reported to Weave.",
    },
  ],
  codex: [
    {
      label: "Codex base instructions and built-in tools",
      why: "Part of the model's Codex prompt, not sent through Weave.",
    },
    {
      label: "Config developer_instructions and your own MCP servers",
      why: "Codex reads them from its home and config.",
    },
  ],
};

export const notVisibleFor = (driver: string, skillsListed: boolean) =>
  NOT_VISIBLE_CLAUDE_CODEX[driver] ?? [
    {
      label: skillsListed
        ? "The provider's own prompt, tools and instruction files"
        : "The provider's own prompt, tools, skills and instruction files",
      why: "The provider loads them itself; Weave does not resolve them.",
    },
  ];
