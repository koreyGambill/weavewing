import type { AnswerPassage } from "@weave/shared/answerPassages";
import { renderAssistantCitationsAsText } from "@weave/shared/assistantCitations";
import { splitCodexArtifactTemplateMarkdown } from "@weave/shared/codexMarkdownDirectives";
import { parseMarkdownWithMath } from "@weave/shared/markdownMath";

import { splitMarkdownDetails } from "./markdownDetails";

/** The root blocks the mobile assistant renderer can display without opening a fold. */
export function splitAssistantMarkdown(markdown: string) {
  return splitMarkdownDetails(markdown).map((block) =>
    block.kind === "details"
      ? block
      : { ...block, segments: splitCodexArtifactTemplateMarkdown(block.markdown) },
  );
}

/** Resolve raw match offsets to paragraph ends where mobile can insert a separate control. */
export function answerPassageParagraphEnds(
  markdown: string,
  passages: ReadonlyArray<AnswerPassage>,
) {
  const ends = new Map<AnswerPassage, number>();
  if (renderAssistantCitationsAsText(markdown) !== markdown) return ends;
  const visible = splitAssistantMarkdown(markdown).flatMap((block) =>
    block.kind === "details"
      ? []
      : block.segments.flatMap((segment) => {
          if (segment.kind !== "markdown") return [];
          const start = block.sourceOffset + segment.sourceOffset;
          return [{ start, end: start + segment.markdown.length }];
        }),
  );
  const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
  for (const node of parseMarkdownWithMath(markdown).children) {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (node.type !== "paragraph" || from === undefined || to === undefined) continue;
    const start = from + bom;
    const end = to + bom;
    if (!visible.some((segment) => start >= segment.start && end <= segment.end)) continue;
    for (const passage of passages) {
      if (passage.start >= start && passage.end <= end) ends.set(passage, end);
    }
  }
  return ends;
}
