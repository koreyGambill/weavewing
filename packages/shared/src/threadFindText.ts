import { parseAssistantReactions } from "@weave/shared/messageReactions";
import {
  matchInlineSkills,
  formatProviderSkillDisplayName,
  type InlineSkill,
} from "./inlineSkills.ts";
import {
  artifactTemplateFromHastProperties,
  renderCodexInlineDirectivesAsMarkdown,
} from "./codexMarkdownDirectives.ts";
import { codexArtifactTemplatePresentationLabel } from "./codexArtifactTemplates.ts";
import {
  buildFileLinkParentSuffixByPath,
  splitFilePathPosition,
  fileLinkLabel,
} from "./fileLinks.ts";
import {
  isMarkdownFileLinkLabel,
  extractMarkdownLinkHrefs,
  extractInlineCodeSpans,
  inlineCodeFilePathCandidate,
  resolveMarkdownFileLinkTarget,
} from "./markdownLinks.ts";
import { upgradeLegacyContextMessage } from "./composerContextLegacy.ts";
import {
  isAttachmentOnlyBootstrapPrompt,
  parseComposerContextHref,
} from "./composerContextReferences.ts";
import { parseAssistantCitationHref } from "./assistantCitations.ts";
import type { OrchestrationV2ConversationMessage } from "@weave/contracts";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "./proposedPlanText.ts";
import { foldThreadSearchCase } from "./threadSearch.ts";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import {
  shouldPreserveAssistantLineBreaks,
  remarkAssistantInsights,
  CHAT_MARKDOWN_REHYPE_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS,
  CHAT_USER_MARKDOWN_REMARK_PLUGINS,
  decodeMarkdownLinkEscapes,
} from "./markdownPipeline.ts";

// Inline wrappers (including Shiki token spans) must not split a search phrase.
export const THREAD_FIND_BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

function assistantTextProcessor(lineBreaks = false, renderInsights = false) {
  return unified()
    .use(remarkParse)
    .use(renderInsights ? [remarkAssistantInsights] : [])
    .use(lineBreaks ? CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS : CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
}
const assistantProcessor = assistantTextProcessor();
const assistantBreaksProcessor = assistantTextProcessor(true);
const insightProcessor = assistantTextProcessor(false, true);
const insightBreaksProcessor = assistantTextProcessor(true, true);
const userProcessor = unified()
  .use(remarkParse)
  .use(CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS)
  .use(CHAT_USER_MARKDOWN_REMARK_PLUGINS)
  .use(remarkRehype, { allowDangerousHtml: true });

interface TextTree {
  readonly type: string;
  readonly tagName?: string;
  readonly value?: string;
  readonly properties?: {
    readonly href?: unknown;
    readonly src?: unknown;
    readonly dataInlineCode?: unknown;
  };
  readonly children?: ReadonlyArray<TextTree>;
}

function markdownThreadFindText(
  markdown: string,
  userMessage = false,
  cwd?: string,
  skills: readonly InlineSkill[] = [],
  lineBreaks = false,
  renderInsights = false,
): string[] {
  const processor = userMessage
    ? userProcessor
    : lineBreaks
      ? assistantBreaksProcessor
      : assistantProcessor;
  const renderer = renderInsights
    ? lineBreaks
      ? insightBreaksProcessor
      : insightProcessor
    : processor;
  const tree = renderer.runSync(renderer.parse(markdown), markdown);
  const paths = [
    ...extractMarkdownLinkHrefs(renderCodexInlineDirectivesAsMarkdown(markdown)).map(
      decodeMarkdownLinkEscapes,
    ),
    ...extractInlineCodeSpans(markdown).flatMap((span) => inlineCodeFilePathCandidate(span) ?? []),
  ].flatMap((href) => {
    const target = resolveMarkdownFileLinkTarget(href, cwd);
    return target ? [splitFilePathPosition(target).path] : [];
  });
  const parentSuffixes = buildFileLinkParentSuffixByPath(paths);
  const segments: string[] = [];
  let text = "";
  const flush = () => {
    if (text.trim()) segments.push(text);
    text = "";
  };
  const visit = (node: TextTree, inPre = false, inlineSkills = false) => {
    const href = node.properties?.href ?? node.properties?.src;
    if (userMessage && typeof href === "string" && parseComposerContextHref(href)) {
      flush();
      return;
    }
    const citation =
      node.tagName === "a" && typeof href === "string" ? parseAssistantCitationHref(href) : null;
    if (citation) {
      // The quote card is not searched, and it splits the text before it from its comment.
      flush();
      text += (citation.comment ?? "").replace(/\r?\n/g, " ");
      return;
    }
    {
      let candidate: string | null = null;
      if (node.tagName === "a" && typeof href === "string") {
        candidate = href;
      } else if (
        node.tagName === "code" &&
        !inPre &&
        node.properties?.dataInlineCode !== undefined
      ) {
        candidate = inlineCodeFilePathCandidate(
          (node.children ?? []).map((child) => child.value ?? "").join(""),
        );
      }
      const target = candidate ? resolveMarkdownFileLinkTarget(candidate, cwd) : null;
      if (target) {
        const labelText = (node: TextTree): string =>
          node.value ?? (node.children ?? []).map(labelText).join("");
        const label = labelText(node);
        if (node.tagName === "a" && candidate && !isMarkdownFileLinkLabel(label, candidate))
          text += `${label} `;
        text += fileLinkLabel(splitFilePathPosition(target), parentSuffixes);
        return;
      }
    }
    const template = artifactTemplateFromHastProperties(node.properties);
    if (template) {
      flush();
      segments.push(
        template.displayName,
        codexArtifactTemplatePresentationLabel(template.artifactKind),
      );
      return;
    }
    const block = THREAD_FIND_BLOCK_TAGS.has(node.tagName ?? "");
    if (block) flush();
    if (node.type === "text" || (userMessage && node.type === "raw")) {
      let value = node.value ?? "";
      if (inlineSkills) {
        let cursor = 0;
        let rendered = "";
        for (const { start, end, skill } of matchInlineSkills(value, skills)) {
          rendered += value.slice(cursor, start) + formatProviderSkillDisplayName(skill);
          cursor = end;
        }
        value = rendered + value.slice(cursor);
      }
      text += inPre ? value : value.replace(/\r?\n/g, " ");
    }
    const renderSkills =
      node.tagName === "code" || node.tagName === "a"
        ? false
        : inlineSkills || node.tagName === "p" || node.tagName === "li";
    for (const child of node.children ?? [])
      visit(child, inPre || node.tagName === "pre", renderSkills);
    if (block) flush();
  };
  visit(tree);
  flush();
  return segments;
}

/** Plans render `$skill` tokens literally (no skill chips), so they are indexed as written. */
export function searchablePlanSegments(markdown: string, cwd?: string): readonly string[] {
  return [
    proposedPlanTitle(markdown) ?? "Proposed plan",
    ...markdownThreadFindText(stripDisplayedPlanMarkdown(markdown), false, cwd, []),
  ];
}

export function searchableMessageSegments(
  message: Pick<OrchestrationV2ConversationMessage, "role" | "text" | "streaming" | "context">,
  cwd?: string,
  skills: readonly InlineSkill[] = [],
): readonly string[] | null {
  if (message.role === "user") {
    // Clients hide this prompt, so find must not match text nobody can see.
    if (isAttachmentOnlyBootstrapPrompt(message.text)) return [];
    const text = message.context ? message.text : upgradeLegacyContextMessage(message.text).text;
    return markdownThreadFindText(text, true, cwd, skills);
  }
  if (message.role !== "assistant") return null;
  const { body } = parseAssistantReactions(message.text);
  if (!body && message.text.trim()) return [];
  return markdownThreadFindText(
    body || (message.streaming ? "" : "(empty response)"),
    false,
    cwd,
    skills,
    shouldPreserveAssistantLineBreaks(body),
    true,
  );
}

/**
 * What can show words a message does not hold as written, or join two of its words into one in a way
 * that INSIDE_WORD does not cover: links and images inside a word, encoded addresses, footnotes and
 * alerts with their headings, directives, references with a scheme of their own, comments, and old
 * context markers.
 */
const SHOWS_OTHER_WORDS =
  /%[\da-f]{2}|<[!?]|<(?:terminal_context|element_context|preview_annotation|review_comment)|[\p{L}\p{N}]!?\[|[\])][\p{L}\p{N}]|\[[!^]|:[a-z][\w-]*[[{]|\]\((?!https?:)[a-z][\w+.-]*:|\]:|\uFFFC/iu;
/** Letters by their name or number; those that stand for a mark between words change none. */
const LETTER_ENTITY = /&(?!(?:amp|lt|gt|quot|apos|nbsp);)(?:#\w+|\w+);/iu;
/** An HTML parser also reads an entity without its semicolon. */
const LOOSE_ENTITY = /&(?!(?:amp|lt|gt|quot|apos|nbsp);)[#\p{L}]/iu;
/** More marks in a row than INSIDE_WORD looks through. */
const LONG_RUN = /(?:[*_~`\\<>()[\]][^\p{L}\p{N}\s*_~`\\<>()[\]]*){40}/u;
const TAG = /<\/?\p{L}[^<>]*>/u;
/** An attribute whose value holds the end of a tag. */
const BRACKET_IN_QUOTES = /(?:"[^"<>]*[<>][^"]*"|'[^'<>]*[<>][^']*')/u.source;
/**
 * Taken out of the middle of a word: marks, brackets, tags, and the folder of a file in code. The
 * bound keeps a long run of marks from being read again from each of them, and no text fits two of
 * the choices, which would double the ways to read it with each repetition.
 */
const INSIDE_WORD = `(?:${[
  /[*_~`\\<>()[\]]/u.source,
  /<\/?\p{L}[^<>]*>/u.source,
  `${/<\/?\p{L}[^<>]*/u.source}(?:${BRACKET_IN_QUOTES}[^<>]*)+>`,
  /`[^`\n]*[/\\]/u.source,
].join("|")}){0,40}`;

/** Whether `folded` can show `word` with marks, a tag or a folder in the middle of it. */
function interruptedWord(word: string) {
  let pattern: RegExp | undefined;
  return (folded: string) =>
    (pattern ??= new RegExp([...word].join(INSIDE_WORD), "u")).test(folded);
}

/**
 * Links to two files of one name show the folder of each, and what follows a link without a space
 * runs into it: "docs" and "word" of `docs/a.ts`word. Tries every way to cut the word in two.
 */
function wordAfterFolder(word: string, folder: string) {
  const letters = [...word];
  const patterns = new Map<number, RegExp>();
  return (folded: string) =>
    letters.some((_, cut) => {
      const name = letters.slice(0, cut).join("");
      if (
        cut === 0 ||
        !(folder.includes(name) || folded.includes(`${name}/`) || folded.includes(`${name}\\`))
      )
        return false;
      let rest = patterns.get(cut);
      if (!rest) {
        rest = new RegExp(`[\`)]${INSIDE_WORD}${letters.slice(cut).join(INSIDE_WORD)}`, "u");
        patterns.set(cut, rest);
      }
      return rest.test(folded);
    });
}

/**
 * Tells for a user or assistant message, from its text alone, that nothing it shows can hold
 * `query`. Rendering costs far more than this look. In doubt the answer is false, as a match that
 * is never found is worse than a message rendered for nothing.
 */
export function threadFindRuleOut(
  query: string,
  cwd: string | undefined,
  skills: readonly InlineSkill[],
): (text: string) => boolean {
  // Between words, rendering changes a lot: line breaks, list marks, the dots in a file's label.
  // "L12" and "C3" name a place in a file, which its link writes in other ways, and a word can
  // follow them without a space.
  const folder = foldThreadSearchCase(cwd ?? "");
  const words = foldThreadSearchCase(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "" && !/^[lc](\d|$)/.test(word))
    .map((word) => ({
      word,
      isInterruptedIn: interruptedWord(word),
      isAfterFolderIn: wordAfterFolder(word, folder),
    }));
  if (words.length === 0) return () => false;
  const skillNames = foldThreadSearchCase(
    skills.map((skill) => ` ${formatProviderSkillDisplayName(skill)}`).join(""),
  );
  return (text) => {
    // An empty reply shows a text of its own.
    if (text.trim() === "") return false;
    const folded = foldThreadSearchCase(text);
    const missing = words.filter(({ word }) => !folded.includes(word));
    if (missing.length === 0 || LONG_RUN.test(text) || SHOWS_OTHER_WORDS.test(text)) return false;
    if (LETTER_ENTITY.test(text) || (LOOSE_ENTITY.test(text) && TAG.test(text))) return false;
    return missing.some(
      ({ word, isInterruptedIn, isAfterFolderIn }) =>
        !(skillNames.includes(word) && /\p{Sc}/u.test(text)) &&
        !(folder.includes(word) && /[/\\]/.test(text)) &&
        !isInterruptedIn(folded) &&
        !isAfterFolderIn(folded),
    );
  };
}
