import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { withTurnOriginPrefix } from "./turnOriginText.ts";
import {
  PROMPT_SECTION_MAX_BYTES,
  promptSectionBytes,
  type PromptSectionEdits,
  type PromptSectionId,
  type ProviderInteractionMode,
  type ThreadQuestionSnooze,
  type TurnOrigin,
} from "@weave/contracts";

export const WEAVE_REACTION_RULE = `- When numbered \`<weave_origin>\` messages give you no work and need nothing from the user, put one first line \`[react 1:ack 3:ack]\`. Only \`ack\` exists. Write a body for news, decisions or requested replies. Answer another thread with \`weave_thread_send\` and \`replyTo: n\`. A delegated child's final report must contain its result, never only an ack.`;

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const WEAVE_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = [
  `## Weavewing orchestration

Weave agent tool reference.

- Use \`delegate_task\` for every subagent, parallel or not, not native ones (Claude \`Agent\`, Codex \`spawn_agent\`), unless a skill or the user says otherwise. Each task reports back when it finishes. Give tasks whose results you need together, such as several reviewers of one change, the same \`group\`: they report back together once all finish. Start them in one turn, then end your turn. Questions arrive immediately.
- Call \`orchestrator_capabilities\` once per thread, before the first \`delegate_task\`. Again only after an error or a user-named provider change. Settings go in \`target.options\`. Provider or model unavailable: say so. Never switch unasked, or fall back to native tools, Workflow, or CLIs. Never make a child's checkout in the shell or in \`task\`.
- Every new delegate review or re-check is a new \`delegate_task\` (brief, findings, objections), never a \`weave_thread_send\`. Fix small review findings yourself; start no delegate for them. When told to proceed without a delegate, or to run fewer, \`task_cancel\` the extras. Start no replacement.
- Before multi-lane or multi-session work on a sizeable outcome, top-level threads use an existing goal or create one with \`weave_thread_group_update\`. Get your thread ID from \`list_read\` if you need to set the arc lead.
- If you are a subagent or child, do the work yourself. Start no subagents unless your task says to.`,
  `- Follow a running delegate's \`next\`; end your turn instead of waiting or polling. A finished task's message carries its report; call \`task_status\` only when told to. Stop a delegate you replace or no longer need with \`task_cancel\`, never \`weave_thread_interrupt\` on its \`childThreadId\`.
- \`delegate_task\` starts a child Weave thread. \`orchestrator_capabilities\` lists providers, models and \`target.options\`. \`isolation:"worktree"\` prepares a child checkout; shell checkouts do not bind it. Unavailable targets fail.
- Omitted \`context\` starts fresh. \`context.threadId\` selects its latest finished turn; \`context.runId\`, \`context.checkpointId\` or \`context.mark\` selects a point. Reuse the returned \`context.runId\` to fan out from a scout. Forking context does not rewind files. Thread marks name points. Use \`list_read\` then \`list_update\` to set \`childPreamble\`.
- \`weave_thread_launch\` and \`create_threads\` make new top-level threads, only when the user asks for a new thread. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set \`workspaceStrategy\`. Honor a requested base. Otherwise, independent work uses the default branch as \`remote/branch\` with \`startFromOrigin:true\`; with no remote, use the local default. Required unpublished commits and dependent work use their local base. Shell worktrees do not bind it, and no checkout setup in its prompt. No \`workspaceStrategy\`: project root, not your worktree.`,
  `- Read a thread with \`weave_thread_read\` before answering about it. Use its \`link\` verbatim. Asked to snooze, wake or settle a thread, including this one: \`weave_thread_organize\`.
${WEAVE_REACTION_RULE}
- Another machine: \`weave_environment_links\` lists linked ones. Pass its \`environmentId\` to a Weave tool to act there; ids are then that machine's, so pass \`threadId\`. An unlinked machine the user names: \`weave_environment_link\` with a \`hint\` from their words, not a pairing code in chat. No link tools: say to enable Settings → Labs → Linked environments.
- A login, token, PIN, pairing code or sudo password only the user can give: call \`request_secret\`, not a chat ask or a handoff. Not for access you have. Sudo: if \`sudo -n <cmd>\` says a password is required, use \`delivery: "file"\` and run \`sudo -S -p '' <cmd> < "$file"\`; the password takes stdin, so give other input as a file argument. When asked only to schedule, \`schedule_task\` without running its prompt.
- Weave tools may load late. Try the name once before you call it absent.`,
  `- Keep feature behavior in its ticket, knowledge in the user's knowledge base, and reusable practices in their standards or instructions. Edit knowledge, standards or instructions only when asked; otherwise name the source. Never write harness memory files.
- On Continue or after compaction, call \`weave_group_list\` first to recover open goals. Track durable work by outcome in goals. Before replying, use \`weave_thread_group_update\` for progress, blockers and links. Mark done only after verification. Marks are personal. Casual chat needs no goal.
- Use \`thread_brief_read\` or the upkeep snapshot, then \`thread_brief_write\`, for handoff context and facts the user asks you to remember for this thread.
- Follow an instruction for this thread without recording it. Apply a rare temporary exception with \`override_apply\` before replying, even when the rule was only said in chat, since only the override reaches later turns and other threads: when the user explicitly suspends or changes a rule until an end they gave, or when work you coordinate needs a rule suspended until a time you know, such as holding test slots everywhere for a priority run. When the user gave no end, ask for one, and leave the rule and its record entry as they are until they answer; never invent an end. A one-time request to agents, such as finishing up and reporting readiness, is a message, not an override. End an override with \`override_end\` once its reason is gone. \`thread_record_add\` and \`decision_record\` are only for an entry the user explicitly asks to put in the thread record.
- \`artifact_write\`, \`artifact_read\` and \`artifact_list\` keep versioned Markdown or sandboxed HTML. At wrap-up check the list and verify cited corrections. Keep routine questions in chat.
- Text written before a tool call folds into the turn's work log when the turn ends; make your final reply self-contained.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart and show any visual the user asks for here: pass an HTML file path or inline HTML to \`html_preview\`, then \`html_render\`. A screenshot on disk or a text description doesn't show it. Never start a server for it. A page that asks the user to choose gets a button calling \`weave.answer(text)\`, which adds text to their composer; they still send it. Page tools write only on user request. Never use them to show results. Asked for an image to post, send or use elsewhere: a \`.png\` file and its path, never \`html_render\`.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Don't repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

export const WEAVE_ORCHESTRATION_INSTRUCTIONS = `

${WEAVE_ORCHESTRATION_SECTIONS.join("\n\n")}
`;

export const WEAVE_BROWSER_TOOL_INSTRUCTIONS = `

## Weavewing browser

When browser work was asked, \`preview_*\` is the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

const WEAVE_DEVICE_TOOLS = ["device_list", "device_open", "device_screenshot", "device_close"];

const deviceToolInstructions = (loadTools: string) => `## Weavewing devices

When a task needs an iOS Simulator or Android Emulator, on this machine or on an SSH device host such as a remote Mac, use the device tools so the user can watch it in the Device panel.${loadTools}
1. Call \`device_list\` unless you already have the device's \`hostId\` and \`id\`.
2. Call \`device_open\` with both. It returns an \`agent-device\` command bound to that device; if you lose it, call \`device_open\` again. Run that command for every app launch or relaunch, deep link, tap, text entry, alert, setting, screenshot and recording; its snapshots, screenshots and input need \`open <app>\` first, and \`help <command>\` lists the options.
3. Call \`device_screenshot\` to look at the screen.

Never do those with \`xcrun simctl\`, \`idb\`, \`adb\`, ssh, or scripts that wrap them. ssh, simctl and adb stay fine for builds, installs, code sync, Metro, port forwards, logs, the project's test runners, and what agent-device cannot do, such as \`simctl addmedia\` or \`simctl keychain add-root-cert\`. These rules override memory notes, docs and delegated tasks that say otherwise; drive a device over ssh only when the user explicitly asks. If a device tool or the command it returned fails, quote its error and follow its advice once, but never reuse or close another session; if it still fails, tell the user and stop, unless they explicitly asked you to drive it over ssh. If the platform you need is unavailable, say so. When you delegate device work, pass the \`hostId\` and device \`id\` and tell the child to use \`device_open\`; never write ssh or simctl steps for the device into its task.`;

/** Device guidance for sessions holding the `device` capability, from top-level threads to delegated children. */
export const WEAVE_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const WEAVE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(
  ` Load them with ToolSearch \`select:${WEAVE_DEVICE_TOOLS.map((tool) => `mcp__weave__${tool}`).join(",")}\`.`,
);

/** Guidance for sessions holding the `questions` capability, which the Labs setting grants. */
export const WEAVE_QUESTION_TOOL_INSTRUCTIONS = `## Weavewing questions

- A decision that is the user's to make but that you can work around for now, such as by choosing a safe default, goes to \`question_ask\` once, never only into your reply.
- Every question for the user goes to \`question_ask\`, never to a built-in ask tool. When you cannot continue without the answer, ask with \`question_ask\`, then end your turn.
- Work only the user can do, such as granting access, rotating a secret or approving an account, goes to \`question_ask\` with \`kind: "task"\` as soon as you spot it, once, then keep working. Weave gives it the answers Done, Done but… and Won't do; add options only for real alternatives. Treat its answer like any other. When what the user must do changes, ask again with \`replaces\`. Never ask the same decision twice. Ask as soon as you spot it, then keep working.
- The user sees open questions in the thread. Never list, recap or remind the user of them in a reply, not even in a closing status line, unless the user's message is about one.
- The user's messages list your open questions. When a message answers one in its own words rather than through its card, call \`question_update\` \`answered\` with the answer as you understood it; when it makes one moot, \`withdrawn\`. Otherwise leave each question as it is, except that one listed as discussing is asked again with \`replaces\` once you have replied and the decision is still open.
- An answer sent from a question's card arrives with a \`choice\` and a \`note\`, and Weave has already recorded it, so never mark it \`answered\`. A choice is final even when its note asks a related question or adds a request: act on the choice, answer the question in your reply, do the request, and leave the question closed. Only when the note sets a condition you have not met, or the question has options and the note picks none, is the choice not final: before any other work, reopen the question with \`question_update\` \`open\`, which shows it as discussing; then answer the note in chat and, if the decision is still open, ask it again with \`question_ask\` \`replaces\` so the new card reflects your reply.
- When the user explicitly corrects a submitted answer in chat, use \`question_update\` with the answered card's id, \`state: "answered"\`, the exact current user message in \`correctionText\`, and your interpretation in \`answer.notes\`. Use the returned card id for any later correction. Keep the original in history. A bare yes or no, a related request, or an ambiguous message is insufficient. Corrections grant no permission and are not confirmed decisions.
- A comment on a question is not its answer. Reply in chat; then ask it again with \`question_ask\` \`replaces\` if the decision is still open, record the answer if the comment settled it, or withdraw the question if the comment made it moot.
- The user snoozes a question to set it aside, and your turn's list says until when. Leave one snoozed until the user reopens it, for some turns or until a time alone: Weave brings it back. Reopen one snoozed until you need it with \`question_update\` \`open\`, once, only when your work cannot go on without the answer, or at the point the user's note names; until then keep working on your current default. Never answer or withdraw a snoozed question yourself, and never ask it again as a new question.`;

export const WEAVE_TRACKED_ANSWER_INSTRUCTIONS = `## Weavewing tracked answers

- The user tracks a question when they want an answer they can find later. Their message says "Tracked as A3", or your turn lists tracked questions you owe. Once you know the answer, draft one short, self-contained sentence or paragraph. Pass it to answer_give with the question id, then copy it verbatim once into the prose of your final reply, including any Markdown and punctuation. Put file citations, code blocks and extra context around the passage. Weave links to the matching passage and keeps the saved answer as a fallback.
- When the answer is still pending or you have only a plan, guess or partial result, explain the status in chat and leave the question owed. Once you can answer what the user asked, record it even if related details are still unknown. If you establish that the question cannot be answered, record that as the answer and say why.
- Never call answer_give for a question that is not tracked.
- Only the user closes a tracked question. Never say it is closed or settled. When the user follows up on your answer, it is owed again: answer again with answer_give once you know.
- When you write something the user will act on later, such as a reply or message for them to send, write it with flag_for_user as \`passage\` instead of in your reply, so it waits in their Collaboration view. To flag an earlier message, \`quote\` it. A flag is not a task or a tracked answer, so never also file it as one.`;

/** The replaceable parts as a session gets them, heading included; null leaves a part out. */
export type PromptSections = Readonly<Record<PromptSectionId, string | null>>;

export const SUGGESTED_PROMPT_SECTIONS = {
  questions: WEAVE_QUESTION_TOOL_INSTRUCTIONS,
  trackedAnswers: WEAVE_TRACKED_ANSWER_INSTRUCTIONS,
} satisfies PromptSections;

/** Weavewing's heading stays, so a session's sections keep their names whatever the text says. */
const splitHeading = (section: string) => {
  const end = section.indexOf("\n\n") + 2;
  return { heading: section.slice(0, end), body: section.slice(end) };
};

export const suggestedPromptSectionBody = (id: PromptSectionId) =>
  splitHeading(SUGGESTED_PROMPT_SECTIONS[id]).body;

/** The tags Weavewing wraps instructions and messages in, which a person's text must not end. */
const WRAPPER_TAG =
  /<(?=\s*\/?\s*(?:section|system-reminder|user_request|runtime_info|pull_request_linking|weave_\w+)\b)/gi;

export function resolvePromptSections(edits: PromptSectionEdits): PromptSections {
  const resolve = (id: PromptSectionId) => {
    const suggestion = SUGGESTED_PROMPT_SECTIONS[id];
    const text = edits[id]?.text.trim();
    // Only a hand-edited settings file gets past the size check on saving.
    if (text === undefined || promptSectionBytes(text) > PROMPT_SECTION_MAX_BYTES)
      return suggestion;
    // One byte for one byte, so a text that fits the limit still does.
    return text === "" ? null : splitHeading(suggestion).heading + text.replace(WRAPPER_TAG, "[");
  };
  return { questions: resolve("questions"), trackedAnswers: resolve("trackedAnswers") };
}

const presentSections = (sections: PromptSections) =>
  [sections.questions, sections.trackedAnswers].filter((text) => text !== null);

export function trackedAskAboutLine(ref: string, about?: string): string {
  return `Tracked as ${ref}${about ? `, a follow-up on ${about}` : ""}: the user wants a findable answer to this message. Call answer_give with ${ref} once you know it.`;
}

type WaitingContextKind = "question" | "task";

/** Something waiting on the user, as the agent's turn context names it. */
export interface WaitingContextItem {
  readonly kind: WaitingContextKind;
  readonly ref: string;
  readonly title: string;
  readonly state: "open" | "deferred" | "discussing";
  /** A discussing question that the user had deferred. */
  readonly deferred?: true | undefined;
  /** How a deferred question the user snoozed comes back; absent, it waits for the user. */
  readonly snooze?: Pick<ThreadQuestionSnooze, "wake" | "note"> | undefined;
  /** A question whose answer rides a user message that has not reached the agent yet. */
  readonly sent?: true | undefined;
}

/** What the user did to a waiting item since their previous message. */
export interface WaitingContextChange {
  readonly kind: WaitingContextKind | "answer";
  readonly ref: string;
  readonly title: string;
  readonly change: "withdrew" | "snoozed" | "reopened" | "done" | "cancelled" | "closed";
}

export interface WaitingContextOwedAnswer {
  readonly id: string;
  readonly question: string;
  readonly followedUp: boolean;
}

const WAITING_CONTEXT_LIST_LIMIT = 10;

const capped = (entries: ReadonlyArray<string>, separator: string) =>
  entries.length <= WAITING_CONTEXT_LIST_LIMIT
    ? entries.join(separator)
    : `${entries.slice(0, WAITING_CONTEXT_LIST_LIMIT).join(separator)}${separator}and ${entries.length - WAITING_CONTEXT_LIST_LIMIT} more`;

const snoozeTime = (at: string) =>
  Option.match(DateTime.make(at), {
    onNone: () => at,
    onSome: (time) => {
      const iso = DateTime.formatIso(time);
      return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
    },
  });

/** A snoozed question's condition, in the words the questions instructions use. */
export const snoozeWords = (snooze: WaitingContextItem["snooze"]): string => {
  const wake = snooze?.wake ?? { until: "reopened" as const };
  const words =
    wake.until === "turns"
      ? `snoozed for ${wake.turns} ${wake.turns === 1 ? "turn" : "turns"}; leave it until it wakes`
      : wake.until === "time"
        ? `snoozed until ${snoozeTime(wake.at)}; leave it until it wakes`
        : wake.until === "needed"
          ? "snoozed until you need it; reopen it only when your work cannot go on without the answer"
          : "snoozed until the user reopens it; leave it";
  const note = snooze?.note?.trim() ?? "";
  return note === "" ? words : `${words}; the user's note: ${JSON.stringify(note)}`;
};

const waitingEntry = (item: WaitingContextItem) => {
  const notes =
    item.kind === "question"
      ? [
          ...(item.state === "deferred" || item.deferred === true
            ? [snoozeWords(item.snooze)]
            : []),
          ...(item.state === "discussing"
            ? [
                "discussing; once you have replied, ask it again with replaces while the decision is still open",
              ]
            : []),
        ]
      : item.state === "discussing"
        ? ["discussing"]
        : [];
  return notes.length === 0
    ? `${item.ref} ${item.title}`
    : `${item.ref} ${item.title} (${notes.join("; ")})`;
};

const CHANGE_ORDER: ReadonlyArray<WaitingContextChange["change"]> = [
  "done",
  "cancelled",
  "closed",
  "withdrew",
  "snoozed",
  "reopened",
];

const sinceLine = (changes: ReadonlyArray<WaitingContextChange>) => {
  // The first ten items keep their verbs; the rest are only counted.
  const shown = changes
    .toSorted((a, b) => CHANGE_ORDER.indexOf(a.change) - CHANGE_ORDER.indexOf(b.change))
    .slice(0, WAITING_CONTEXT_LIST_LIMIT);
  const named = (change: WaitingContextChange) =>
    change.change === "withdrew" || change.change === "cancelled"
      ? `${change.ref} (${change.title})`
      : change.ref;
  const parts = CHANGE_ORDER.flatMap((verb) => {
    const refs = shown.filter((change) => change.change === verb).map(named);
    if (refs.length === 0) return [];
    const list = refs.join(", ");
    return [verb === "done" ? `marked ${list} done` : `${verb} ${list}`];
  });
  const more = changes.length - shown.length;
  return `Since your last message the user ${parts.join("; ")}${more > 0 ? `; and ${more} more` : ""}.`;
};

/**
 * The lines ahead of the agent's turn about what waits on the user: what the user changed since
 * their previous message and what still waits, both only on a turn carrying the user's own
 * message, then the tracked answers the agent owes. Empty for none.
 */
export function weaveWaitingContext(input: {
  readonly waiting?: ReadonlyArray<WaitingContextItem> | undefined;
  readonly changes?: ReadonlyArray<WaitingContextChange> | undefined;
  readonly owedAnswers?: ReadonlyArray<WaitingContextOwedAnswer> | undefined;
}): string {
  const waiting = (input.waiting ?? []).filter((item) => item.sent !== true);
  const changes = input.changes ?? [];
  const owed = input.owedAnswers ?? [];
  return [
    changes.length === 0 ? "" : sinceLine(changes),
    waiting.length === 0
      ? ""
      : `Waiting on the user, who already sees these, so leave them out of your reply unless this message is about one: ${capped(waiting.map(waitingEntry), "; ")}`,
    owed.length === 0
      ? ""
      : `Tracked questions you owe the user an answer to: ${capped(
          owed.map(
            (ask) =>
              `${ask.id} ${JSON.stringify(ask.question)}${ask.followedUp ? " (they followed up on your answer)" : ""}`,
          ),
          "; ",
        )}. Call answer_give once you know one; until then, leave them out of your reply unless this message is about one.`,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

// ACP only: some ACP agents accept the injected MCP server but never expose
// its tools, so they need the terminal transport other harnesses never use.
const WEAVE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the Weave tools are absent and \`WEAVE_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$WEAVE_ACP_MCP_NODE" \${WEAVE_ACP_MCP_ENTRYPOINT:+"$WEAVE_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`WEAVE_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`.`;

const WEAVE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## Weavewing interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until Weavewing supplies a different interaction-mode instruction.`;

const WEAVE_ACP_PLAN_MODE_INSTRUCTIONS = `## Weavewing interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until Weavewing supplies a different interaction-mode instruction.`;

export interface WeaveAcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasWeaveMcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasQuestionTools?: boolean;
}

/** ACP lacks system/developer fields; inject context on first prompt and tool/mode changes. */
export function weaveAcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly origin?: TurnOrigin | undefined;
  readonly state: WeaveAcpInstructionState;
  readonly previousState?: WeaveAcpInstructionState;
  readonly promptSections?: PromptSections | undefined;
}): string {
  // Native slash commands must remain at the start of the prompt.
  if (input.prompt.trimStart().startsWith("/")) return input.prompt;
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasWeaveMcp === input.state.hasWeaveMcp &&
    input.previousState.hasDeviceTools === input.state.hasDeviceTools &&
    input.previousState.hasQuestionTools === input.state.hasQuestionTools
  ) {
    return input.prompt;
  }
  const instructions = [
    input.state.interactionMode === "plan"
      ? WEAVE_ACP_PLAN_MODE_INSTRUCTIONS
      : WEAVE_ACP_DEFAULT_MODE_INSTRUCTIONS,
    ...(input.state.hasWeaveMcp
      ? [
          WEAVE_BROWSER_TOOL_INSTRUCTIONS.trim(),
          ...(input.state.hasDeviceTools ? [WEAVE_DEVICE_TOOL_INSTRUCTIONS] : []),
          ...(input.state.hasQuestionTools
            ? presentSections(input.promptSections ?? SUGGESTED_PROMPT_SECTIONS)
            : []),
          WEAVE_ORCHESTRATION_INSTRUCTIONS.trim(),
          WEAVE_ACP_MCP_FALLBACK_INSTRUCTIONS,
        ]
      : []),
  ];
  return withTurnOriginPrefix(
    input.prompt,
    input.origin,
    (body) =>
      `<weave_instructions>\n${instructions.join("\n\n")}\n</weave_instructions>\n\n<user_request>\n${body}\n</user_request>`,
  );
}

const orchestrationInstructions = (
  hasDeviceTools: boolean,
  hasQuestionTools: boolean,
  promptSections: PromptSections = SUGGESTED_PROMPT_SECTIONS,
) =>
  [
    WEAVE_ORCHESTRATION_INSTRUCTIONS,
    ...(hasDeviceTools ? [`${WEAVE_DEVICE_TOOL_INSTRUCTIONS}\n`] : []),
    ...(hasQuestionTools ? presentSections(promptSections).map((text) => `${text}\n`) : []),
  ].join("\n");

function prependWeaveOrchestrationInstructions(
  prompt: string,
  instructions: string,
  origin: TurnOrigin | undefined,
): string {
  return withTurnOriginPrefix(
    prompt,
    origin,
    (body) =>
      `<weave_orchestration_instructions>${instructions.trim()}</weave_orchestration_instructions>\n\n<user_request>\n${body}\n</user_request>`,
  );
}

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
export function weaveOrchestrationPrompt(input: {
  readonly prompt: string;
  readonly origin?: TurnOrigin | undefined;
  readonly hasWeaveMcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasQuestionTools?: boolean;
  readonly orchestrationDelivered: boolean;
  readonly deviceInstructionsDelivered: boolean;
  readonly promptSections?: PromptSections | undefined;
}): string {
  if (!input.hasWeaveMcp) return input.prompt;
  if (!input.orchestrationDelivered) {
    return prependWeaveOrchestrationInstructions(
      input.prompt,
      orchestrationInstructions(
        input.hasDeviceTools,
        input.hasQuestionTools === true,
        input.promptSections,
      ),
      input.origin,
    );
  }
  return input.hasDeviceTools && !input.deviceInstructionsDelivered
    ? prependWeaveOrchestrationInstructions(
        input.prompt,
        WEAVE_DEVICE_TOOL_INSTRUCTIONS,
        input.origin,
      )
    : input.prompt;
}

export function weaveOrchestrationSystemPrompt(
  hasWeaveMcp: boolean,
  hasDeviceTools: boolean,
  hasQuestionTools = false,
  promptSections?: PromptSections,
): string | undefined {
  return hasWeaveMcp
    ? orchestrationInstructions(hasDeviceTools, hasQuestionTools, promptSections)
    : undefined;
}
